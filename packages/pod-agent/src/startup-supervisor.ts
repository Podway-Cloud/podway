import { spawn } from "node:child_process";
import { closeSync, existsSync, openSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { chownFile, mkdirOwned, writeFileOwned } from "./owned-fs.js";

/**
 * Supervision for the pod's long-running NON-agent processes: the dev server and the
 * agent-declared `podway startup` commands. init.sh launches them at boot with a bare
 * `nohup` — which means an OOM kill (or any crash) mid-run left them dead until the next
 * reboot: the preview went dark, workers silently vanished, and the only "recovery" was
 * the owner noticing. The agent itself is already watchdog-supervised; this extends the
 * same repair-policy loop (capped, backed off, attributed to OOM when one was just seen)
 * to everything else the pod is supposed to keep running.
 *
 * Semantics: STRICTLY "restart what died", never "start what never started". A process is
 * only respawned when its pidfile EXISTS and the pid is dead — a missing pidfile means
 * boot hasn't launched it yet (or the entry is new and unstarted), and racing init.sh at
 * boot would double-start it. Entries removed or disabled in startup.json are never
 * resurrected: the supervisor re-reads the declaration each pass.
 *
 * Pure parsing/assessment here; the spawn glue takes injected deps so it's testable.
 */

export interface StartupProcess {
  /** The user-chosen slug (repair target becomes `startup:<slug>`). */
  slug: string;
  command: string;
  cwd: string;
  pidfile: string;
  logfile: string;
  /** When set, skip respawn while this local TCP port answers — the dev server may be
   * running by hand (a tmux `pnpm dev`) without our pidfile, and binding twice breaks
   * the working copy. */
  probePort?: number;
}

/** Durable opt-out for the auto dev server. A pod that serves its OWN `:3000` (a production
 * `next start` via `podway startup`, say) must be able to stop podway from also launching `pnpm dev`
 * on the same port — otherwise the two race and `next dev` clobbers the prod `.next` in place (the
 * makore.app outage, 2026-08-18). `podway dev disable` writes this file; `enable` removes it. Under
 * `~/.podway` so it survives every restart (home persists). */
export function devServerDisabledPath(home: string): string {
  return `${home}/.podway/dev-server-disabled`;
}

/** A workspace whose `dev` script runs a NATIVE MOBILE bundler (Expo / React Native → Metro),
 * which serves on :8081 for a device/simulator and NEVER a web server on :3000. Detected from an
 * `expo` dependency or a dev script that invokes expo/react-native/metro. Exported + pure for tests
 * and for the honest cockpit note (there is no :3000 web preview for a mobile app). */
export function isNativeMobileWorkspace(pkg: {
  scripts?: Record<string, unknown>;
  dependencies?: Record<string, unknown>;
  devDependencies?: Record<string, unknown>;
}): boolean {
  const dev = typeof pkg?.scripts?.dev === "string" ? pkg.scripts.dev : "";
  const deps = { ...(pkg?.dependencies ?? {}), ...(pkg?.devDependencies ?? {}) };
  // A native bundler as a command token in the dev script, or an Expo project (Expo always runs
  // Metro on :8081 — even `expo start --web` serves through Metro, never :3000).
  return /(^|[\s&|;(])(expo|react-native|metro)\b/.test(dev) || "expo" in deps;
}

/** The dev-server special case (same file layout init.sh uses). Present only when the
 * workspace declares a `dev` script AND the durable disable flag is absent — mirroring init.sh's
 * own guards, so the supervisor and boot agree on exactly one owner of `:3000`. */
export function devServerProcess(
  home: string,
  work: string,
  readFile: (p: string) => string = (p) => readFileSync(p, "utf8"),
  exists: (p: string) => boolean = existsSync,
): StartupProcess | null {
  // Durably disabled (the pod serves its own :3000) → not ours to run or supervise.
  if (exists(devServerDisabledPath(home))) return null;
  try {
    const pkg = JSON.parse(readFile(`${work}/package.json`)) as {
      scripts?: Record<string, unknown>;
      dependencies?: Record<string, unknown>;
      devDependencies?: Record<string, unknown>;
    };
    if (typeof pkg.scripts?.dev !== "string") return null;
    // Mobile (Expo/React Native) projects run Metro on :8081, not a web server on :3000. Supervising
    // them against a :3000 probe reads "never served" forever and crash-loops the retry — reported as
    // a bogus "dev server keeps failing to start" on a pod that is actually fine (owner, 2026-09-01).
    // There is no :3000 web preview to run for a device/simulator app, so leave it alone.
    if (isNativeMobileWorkspace(pkg)) return null;
  } catch {
    return null;
  }
  return {
    slug: "dev-server",
    command: "pnpm dev",
    cwd: work,
    pidfile: `${home}/.podway-dev.pid`,
    logfile: `${home}/.podway-dev.log`,
    probePort: 3000,
  };
}

/** Parse ~/.podway/startup.json into supervised processes (enabled, non-empty only). */
export function declaredStartupProcesses(
  home: string,
  work: string,
  readFile: (p: string) => string = (p) => readFileSync(p, "utf8"),
): StartupProcess[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFile(`${home}/.podway/startup.json`));
  } catch {
    return [];
  }
  const commands = (parsed as { commands?: unknown })?.commands;
  if (!Array.isArray(commands)) return [];
  const out: StartupProcess[] = [];
  for (const c of commands) {
    const slug = typeof (c as { slug?: unknown })?.slug === "string" ? (c as { slug: string }).slug : "";
    const command =
      typeof (c as { command?: unknown })?.command === "string" ? (c as { command: string }).command : "";
    const enabled = (c as { enabled?: unknown })?.enabled !== false;
    if (!slug || !command || !enabled) continue;
    // Slug doubles as a filename + repair target; init.sh created it, but be defensive.
    if (!/^[A-Za-z0-9._-]{1,64}$/.test(slug)) continue;
    // Optional declared port (`podway startup add --port`). When set, stop/restart/supervision can
    // reason about the ACTUAL port-holder — the fix for a process whose real server is a grandchild
    // the pidfile/command-match never reached, leaving an EADDRINUSE orphan on the port (afisha-ops).
    const rawPort = (c as { port?: unknown })?.port;
    const port = typeof rawPort === "number" && Number.isInteger(rawPort) && rawPort > 0 && rawPort < 65536
      ? rawPort
      : undefined;
    out.push({
      slug,
      command,
      cwd: work,
      pidfile: `${home}/.podway/startup/${slug}.pid`,
      logfile: `${home}/.podway/startup/${slug}.log`,
      ...(port ? { probePort: port } : {}),
    });
  }
  return out;
}

/** Parse `ss -H -ltnp` output into the pids LISTENING (the `pid=NNN` fields). Testable in isolation
 * so the port-reaper's parsing is verified without a live socket. Deduped. */
export function parseListeningPids(ssOutput: string): number[] {
  const pids = new Set<number>();
  for (const m of ssOutput.matchAll(/pid=(\d+)/g)) {
    const pid = Number.parseInt(m[1]!, 10);
    if (Number.isFinite(pid) && pid > 1) pids.add(pid);
  }
  return [...pids];
}

/**
 * Every descendant of `root` (children, grandchildren, …) via a `children(pid)` lookup — so a stop can
 * reap a whole process TREE, not just the tracked pid. The leaf that actually binds the port is often a
 * grandchild that escaped the tracked pid's process group, which a group-kill alone misses. Excludes
 * `root`; cycle-safe (a malformed ppid loop can't hang it). Extracted (with an injectable lookup) so
 * the tree-reaping restart is unit-testable without spawning real processes.
 */
/**
 * Whether a pid belongs to the pod's user — the only processes the port reaper may kill. A published
 * Docker port is held by `docker-proxy` (root); reaping it to "free :3000" left the containers running
 * but localhost:3000 dead, so the supervisor kept restarting a healthy app (ogo.co.il growth, Twenty,
 * 2026-11-02). Reads the real uid from /proc/<pid>/status; unreadable → not ours (never kill blind).
 */
export function isPodUserPid(
  pid: number,
  uid = 1000,
  readStatus: (pid: number) => string = (p) => readFileSync(`/proc/${p}/status`, "utf8"),
): boolean {
  try {
    const m = /^Uid:\s+(\d+)/m.exec(readStatus(pid));
    return !!m && Number(m[1]) === uid;
  } catch {
    return false;
  }
}

export function collectDescendants(root: number, children: (pid: number) => number[]): number[] {
  const found: number[] = [];
  const seen = new Set<number>([root]);
  const queue = [root];
  while (queue.length) {
    const parent = queue.shift()!;
    for (const child of children(parent)) {
      if (Number.isFinite(child) && child > 1 && !seen.has(child)) {
        seen.add(child);
        found.push(child);
        queue.push(child);
      }
    }
  }
  return found;
}

/**
 * Intentional-stop truce. When the agent deliberately restarts the dev server (e.g.
 * `podway dev restart`, to reload a secret), the supervisor must NOT race to respawn the
 * process it just killed — that fight is what confused the first10 pod into hard-kills that
 * corrupted `.next` (2026-08-11). A pause sentinel per target carries an epoch-ms EXPIRY, so
 * a crashed restart can never wedge supervision off forever: once the expiry passes, normal
 * crash-recovery resumes on its own.
 */
export const SUPERVISE_PAUSE_DIR = "/home/dev/.podway/supervise-pause";
export function pausePath(slug: string): string {
  return `${SUPERVISE_PAUSE_DIR}/${slug}`;
}

/** True while an intentional op holds this target paused — the sentinel exists and its
 * epoch-ms expiry is still in the future. Absent/expired/garbled → not paused (fail safe:
 * an unreadable sentinel must never disable recovery permanently). */
export function isSupervisionPaused(
  pausefile: string,
  now: number,
  readFile: (p: string) => string = (p) => readFileSync(p, "utf8"),
): boolean {
  let raw: string;
  try {
    raw = readFile(pausefile);
  } catch {
    return false;
  }
  const expiry = Number.parseInt(raw.trim(), 10);
  return Number.isFinite(expiry) && now < expiry;
}

/** The build cache a `pnpm dev` (Next.js) leaves in the workspace. Hard-killing a dev server
 * mid-build corrupts it, turning a benign restart into a crash-loop; recovery deletes it. */
export function nextCacheDir(work: string): string {
  return `${work}/.next`;
}

/**
 * Whether to wipe the build cache before the next respawn of a process that keeps failing to
 * serve. Only for the dev server (the one with a build cache), and only after at least one
 * respawn that came up but never served — the corrupted-`.next` signature. A first failure
 * doesn't trigger it (the cause is usually a code error, not the cache).
 */
/**
 * A startup command that exited 0 is FINISHED, not failing: a timed job ending at its deadline. Restarting it
 * raised "restarted" banners, a "keeps failing" card and a bug report per job on crypto sail club (2026-11-15).
 * The dev server is a server: it is always kept up.
 */
export function finishedCleanly(p: StartupProcess, exitCode: number | null | undefined): boolean {
  return p.slug !== "dev-server" && exitCode === 0;
}

export function shouldCleanNextCache(p: StartupProcess, consecutiveFailedServes: number, recovery = false): boolean {
  // A recovery attempt cleans at once — but still only for the dev server. It used to wipe ~/work/.next on a
  // recovery of ANY entry: a time-boxed trading probe on crypto sail club wiped the site's cache twice (2026-11-13).
  return p.slug === "dev-server" && (recovery || consecutiveFailedServes >= 1);
}

/**
 * Whether the process a pidfile points at is alive. Three-valued on purpose:
 *  - "alive"       → leave it alone
 *  - "dead"        → it ran and died → respawn candidate
 *  - "never-ran"   → no pidfile → NOT ours to start (boot owns first launch)
 */
export function pidfileState(
  pidfile: string,
  readFile: (p: string) => string = (p) => readFileSync(p, "utf8"),
  signal0: (pid: number) => void = (pid) => process.kill(pid, 0),
  fromPreviousBoot: (p: string) => boolean = pidfileFromPreviousBoot,
): "alive" | "dead" | "never-ran" {
  let raw: string;
  try {
    raw = readFile(pidfile);
  } catch {
    return "never-ran";
  }
  // A pidfile written before this boot names a pid the kernel has since REUSED — `kill -0` on it
  // answers for some other process (makore.app prod's tunnel read "alive" and never launched,
  // 2026-09-25). This boot has not started it yet: boot owns that launch.
  if (fromPreviousBoot(pidfile)) return "never-ran";
  const pid = Number.parseInt(raw.trim(), 10);
  if (!Number.isFinite(pid) || pid <= 1) return "dead"; // corrupt pidfile = not running
  try {
    signal0(pid);
    return "alive";
  } catch {
    return "dead";
  }
}

export interface RespawnDeps {
  uid?: number;
  gid?: number;
  home: string;
  spawnFn?: typeof spawn;
  openLog?: (logfile: string) => number;
  writePidfile?: (pidfile: string, pid: number) => void;
  /** Told the respawned process's exit code (null + signal when killed) — the evidence a crash-loop
   * finding carries. Only for processes this pod-agent spawned; init.sh's boot launch has none. */
  onExit?: (code: number | null, signal: string | null) => void;
}

/**
 * `bash -lc <cmd>` as dev. As root, drop via `setpriv --init-groups` rather than spawn's
 * uid/gid: libuv clears supplementary groups on a uid drop, so a user command lost dev's
 * `docker` group (init.sh's `su - dev` keeps them).
 */
/**
 * Wrap a supervised command so it waits for the app secrets after a restart. A restart wipes
 * /etc/podway/secrets.env and the control plane re-pushes it seconds later; init.sh's boot launch waits,
 * but a respawn, `podway dev restart` or `podway startup restart` in that gap started the app without its
 * keys — on test:1 the pod's own agent saw "NOT serving" and ran `podway dev restart` 43 s after boot
 * (2026-11-01). Waits only when secrets are EXPECTED (key names kept on the home volume), at most
 * `maxS` seconds, then loads the file into the command's environment.
 */
export function withSecretsWait(
  cmd: string,
  paths: { env?: string; keys?: string; maxS?: number } = {},
): string {
  const env = paths.env ?? "/etc/podway/secrets.env";
  const keys = paths.keys ?? "$HOME/.podway/secrets-keys";
  const max = paths.maxS ?? 120;
  return (
    `if [ ! -s "${env}" ] && [ -s "${keys}" ]; then _w=0; ` +
    `while [ ! -s "${env}" ] && [ "$_w" -lt ${max} ]; do sleep 1; _w=$((_w + 1)); done; ` +
    `echo "[podway] waited \${_w}s for app secrets"; set -a; . "${env}" 2>/dev/null; set +a; fi; ${cmd}`
  );
}

export function devShell(cmd: string, uid?: number, gid?: number): [string, string[]] {
  if (uid == null) return ["bash", ["-lc", cmd]];
  return ["setpriv", [`--reuid=${uid}`, `--regid=${gid ?? uid}`, "--init-groups", "bash", "-lc", cmd]];
}

/**
 * Relaunch a dead process the way init.sh started it: `bash -lc <command>` as the dev
 * user, cwd the workspace, output appended to its logfile, new pid recorded so the next
 * pass sees it alive. Detached — it must outlive a pod-agent restart, exactly like nohup.
 */
export function respawnStartupProcess(p: StartupProcess, deps: RespawnDeps): number {
  // Ensure the log's dir exists first. A custom `podway startup add` slug logs under
  // ~/.podway/startup/<slug>.log, a subdir NOTHING creates (the dev server uses a flat
  // ~/.podway-dev.log, so it never hit this) — so openSync threw ENOENT and the pod-agent's
  // /startup start handler 500'd EVERY time, which is exactly what silently broke T3 enable:
  // t3 never launched, :3000 never came up, the wizard hung on "downloading" for 300s. (2026-08-24)
  const openLog =
    deps.openLog ??
    ((f: string) => {
      mkdirOwned(dirname(f), deps.uid, deps.gid);
      const log = openSync(f, "a");
      chownFile(f, deps.uid, deps.gid);
      return log;
    });
  const writePid = deps.writePidfile ?? ((f: string, pid: number) => writeFileOwned(f, `${pid}\n`, deps.uid, deps.gid));
  const doSpawn = deps.spawnFn ?? spawn;
  const fd = openLog(p.logfile);
  try {
    const [bin, args] = devShell(withSecretsWait(p.command), deps.uid, deps.gid);
    const child = doSpawn(bin, args, {
      cwd: p.cwd,
      detached: true,
      stdio: ["ignore", fd, fd],
      // `bash -l` re-derives the login environment (profile, /etc/profile.d — where the
      // pod's secrets and PATH live); HOME/USER must be seeded since setpriv doesn't.
      env: { HOME: deps.home, USER: "dev", LOGNAME: "dev", PATH: process.env.PATH ?? "" },
    });
    if (deps.onExit) child.on?.("exit", (code, signal) => deps.onExit?.(code, signal));
    child.unref();
    if (child.pid) writePid(p.pidfile, child.pid);
    return child.pid ?? 0;
  } finally {
    try {
      closeSync(fd);
    } catch {
      /* fd already inherited by the child */
    }
  }
}

/**
 * The directory a startup command `cd`s into before doing anything, or null if it doesn't.
 *
 * Startup commands are shell strings, and the overwhelmingly common shape is
 * `cd <dir> && <run something>` (that is what `podway startup add` produces for a worktree or a
 * subproject). If that directory has since been deleted, the command can NEVER succeed — every
 * retry dies on `cd: No such file or directory` — yet the owner is told "it keeps failing" and
 * offered `startup restart` / `doctor --fix`, neither of which can conjure the directory back.
 * Naming the real blocker turns an unactionable error into a one-line fix. (podway `dev`,
 * `dashboard-concepts` → a deleted worktree, 2026-08-29.)
 *
 * Deliberately conservative: only a LEADING `cd`, only when followed by `&&`/`;`, and quotes are
 * stripped but no shell expansion is attempted — a path containing `$VAR` or a subshell returns
 * null rather than a guess, because a wrong "this directory is missing" is worse than silence.
 */
export function leadingCdPath(command: string): string | null {
  const m = command.trim().match(/^cd\s+("([^"]+)"|'([^']+)'|[^\s;&]+)\s*(?:&&|;)/);
  if (!m) return null;
  const path = m[2] ?? m[3] ?? m[1];
  if (!path || /[$`*?~]|\\\$/.test(path)) return null; // unexpanded — don't guess
  return path.startsWith("/") ? path : null; // relative to an unknown cwd — can't check it
}

/** Boot time (ms) from /proc/stat `btime`; null when unreadable (non-Linux, tests). */
function bootTimeMs(): number | null {
  try {
    const m = /^btime (\d+)$/m.exec(readFileSync("/proc/stat", "utf8"));
    return m ? Number(m[1]) * 1000 : null;
  } catch {
    return null;
  }
}

/** Was this pidfile last written before the current boot? Unknown → false (keep the old behaviour). */
export function pidfileFromPreviousBoot(p: string): boolean {
  const boot = bootTimeMs();
  if (boot == null) return false;
  try {
    return statSync(p).mtimeMs < boot;
  } catch {
    return false;
  }
}

/** The last `n` non-empty lines of a log, each capped — what a crash-loop finding shows. */
export function tailLines(text: string, n = 10): string[] {
  return text
    .split("\n")
    .map((l) => l.trimEnd())
    .filter(Boolean)
    .slice(-n)
    .map((l) => (l.length > 300 ? `${l.slice(0, 300)}…` : l));
}

/**
 * Restart the dev server for a secrets.env change? `prev`/`next` are content fingerprints (undefined =
 * not looked yet, null = no file/empty). Not on the first look, not when unchanged or wiped (a restart
 * wipes it; the re-push follows), and not on the first push after boot when the app was WAITING for it
 * (secrets-keys present: withSecretsWait loads the file itself).
 */
export function restartForSecrets(
  prev: string | null | undefined,
  next: string | null,
  o: { keysFileExists: boolean; devRunning: boolean },
): boolean {
  if (prev === undefined || prev === next || next === null) return false;
  if (prev === null && o.keysFileExists) return false;
  return o.devRunning;
}

/** A failing job counts as fixed only once it has stayed up this long (alerts option B, rule 3). */
export const STAYED_UP_MS = 10 * 60_000;

/**
 * Which backed-off startup jobs file an automatic platform bug report. Only the dev server: every
 * other `startup:*` job is one the AGENT added, so its crash loop is the agent's bug, not podway's —
 * those reports were inbox noise (crypto sail club's t01-shadow, 2026-11-15). The agent is told
 * instead, by one pod message (control-plane agent-job-notice).
 */
export function reportsStartupFailure(slug: string): boolean {
  return slug === "dev-server";
}

/**
 * Failing EPISODES of startup jobs: when each problem began, held through flapping. A job that exits
 * at once is respawned every ~10 min and may read "alive" for one tick, which clears the backed-off
 * flag — the episode must not restart then, or the agent would be re-told on every retry. It ends only
 * after the job has stayed up {@link STAYED_UP_MS}, or when its entry is gone.
 */
export class FailingEpisodes {
  private readonly since = new Map<string, number>();
  private readonly upSince = new Map<string, number>();

  /** The job was backed off. True when this starts a NEW episode. */
  failed(target: string, now: number): boolean {
    this.upSince.delete(target);
    if (this.since.has(target)) return false;
    this.since.set(target, now);
    return true;
  }

  /** The job was seen dead (not yet backed off): the up-streak is broken. */
  dead(target: string): void {
    this.upSince.delete(target);
  }

  /** The job was seen alive. Ends its episode once it has stayed up long enough. */
  alive(target: string, now: number): void {
    if (!this.since.has(target)) return;
    const up = this.upSince.get(target) ?? now;
    this.upSince.set(target, up);
    if (now - up >= STAYED_UP_MS) this.forget(target);
  }

  forget(target: string): void {
    this.since.delete(target);
    this.upSince.delete(target);
  }

  snapshot(): Record<string, number> {
    return Object.fromEntries(this.since);
  }
}
