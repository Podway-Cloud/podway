import { normalizeSchedule, normalizeQuestions } from "@podway/shared/wake-schedule";
import { execFile, execFileSync } from "node:child_process";
import { readFileSync, existsSync, mkdirSync, renameSync, chownSync } from "node:fs";
import path from "node:path";
import { createLogger } from "@podway/shared/log";
import { AgentServer } from "./server.js";
import { startScheduler } from "./scheduler.js";
import { autopilotTick, sh } from "./autopilot.js";
import { credentialState, sessionStateFromDisk, lastAgentActivityMs, newestClaudeTranscript, agentWindowTarget, readTail, claudeSessionPids, descendantsCpuMs, noteShellPane } from "./signals.js";
import { startCacheTrim } from "./cache-trim.js";
import {
  agentConnected,
  agentsOnConnect,
  windowCommandForAgent,
  type CodexLogin,
  headlessCommandForAgent,
  credentialsPathForAgent,
  sanitizeSessionName,
  KICKOFF_PATH,
  KICKOFF_TRIGGER,
  RESUME_TRIGGER,
  DEFAULT_PERMISSION_MODE,
  normalizeAgentAuth,
  type AgentAuth,
} from "./boot.js";
import { parseOomKills } from "./oom.js";
import { attributeRestartToOom, composeResumeNudge, openInboxCount, withUnreadMessages } from "./incident-nudge.js";
import { healOwnership } from "./owned-fs.js";

const log = createLogger("pod-agent");

/**
 * The resume nudge, enriched with a Podway system notice when THIS restart was caused
 * by an agent OOM (design.md §3 — the primary owner channel). Best-effort: any failure
 * to read dmesg/uptime/spec falls back to the plain nudge, never blocking boot.
 */
function resumeNudge(): string {
  const unread = openInboxCount(
    process.env.PODWAY_MSG_INBOX ?? "/home/dev/.podway/msg-inbox.jsonl",
    process.env.PODWAY_MSG_DONE ?? "/home/dev/.podway/msg-done",
  );
  return withUnreadMessages(oomResumeNudge(), unread);
}

function oomResumeNudge(): string {
  try {
    const dmesg = execFileSync("dmesg", { encoding: "utf8", maxBuffer: 8_000_000 });
    const uptimeSec = Number(readFileSync("/proc/uptime", "utf8").split(" ")[0]) || 0;
    const attribution = attributeRestartToOom(parseOomKills(dmesg), uptimeSec, (c) =>
      /claude|codex/i.test(c),
    );
    if (attribution) {
      log.info("resume_oom_attributed", { victim: attribution.victim, loop: attribution.loop });
    }
    const cockpitUrl = readSpec().cockpitUrl;
    return composeResumeNudge(RESUME_TRIGGER, attribution, typeof cockpitUrl === "string" ? cockpitUrl : null);
  } catch {
    return RESUME_TRIGGER;
  }
}

/**
 * Pod entrypoint: run first-boot seeding (podway-init), then serve the terminal.
 */
async function main(): Promise<void> {
  // First-boot seeding from sandbox-provider (idempotent via its marker).
  if (existsSync("/usr/local/bin/podway-init")) {
    try {
      // PID 1 inherits no PATH, so pass a known-good one — otherwise init's
      // `python3`/`iptables` steps silently fail to resolve. (init.sh also sets
      // PATH itself; this is belt-and-suspenders for anything it execs.)
      execFileSync("/usr/local/bin/podway-init", {
        stdio: "inherit",
        env: { ...process.env, PATH: process.env.PATH || "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin" },
      });
    } catch (e) {
      log.error("init_failed", { err: e });
    }
  }

  const agent = readAgent();
  const mode = readPermissionMode();
  // The auth mode is read FRESH at every use (agent-auth-state D6): it changes at runtime (Renew,
  // revert-to-subscription) and a value frozen at pod-agent start booted the wrong login command.
  const sessionName = readSessionName();
  // The pod's unprivileged user owns the home volume. pod-agent runs as root
  // only to seed (podway-init above); the shell must run as `dev` so ~/.claude,
  // ~/work, and login state land on the persistent /home/dev volume.
  const home = "/home/dev";
  // Read fresh at every use, like the auth mode: a pod whose agent is not signed in gets a plain shell, and
  // its login starts only when the owner connects it (boot.ts windowCommandForAgent).
  const onConnect = () => agentsOnConnect(readSpec());
  const windowCommand = (a: string, codexLogin?: CodexLogin, login?: boolean) =>
    windowCommandForAgent(a, mode, readAgentAuth(), { onConnect: onConnect(), login, codexLogin });
  const connected = () => !onConnect() || agentConnected(agent, readAgentAuth());
  const isRoot = typeof process.getuid === "function" && process.getuid() === 0;
  const server = new AgentServer({
    sessionName: "main",
    cwd: path.join(home, "work"),
    // Put the dev-writable npm prefix FIRST on PATH so `podway agent update` takes effect:
    // it installs the agent CLIs into ~/.npm-global as dev (the baked ones under /usr are
    // root-owned and un-updatable), and the updated claude/codex must SHADOW them for the
    // agent this pod-agent launches. Persists on the home volume across restarts.
    env: {
      HOME: home,
      USER: "dev",
      PATH: `${home}/.npm-global/bin:${process.env.PATH ?? "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"}`,
      // Claude's scratchpad + task output live on the home volume, not /tmp: a restart or update
      // rebuilds the pod and erases everything outside ~ (the afisha crawler lost its work, 2026-10-19).
      // init.sh creates it (dev, 0700) and prunes old files.
      CLAUDE_CODE_TMPDIR: `${home}/.cache/claude-tmp`,
      // Every other temp file too: /tmp is on the small root disk, which test caches filled (2026-11-13).
      TMPDIR: `${home}/.cache/tmp`,
    },
    uid: isRoot ? 1000 : undefined,
    gid: isRoot ? 1000 : undefined,
    bootCommand: windowCommand(agent),
    onConnect,
    credential: { agent, path: credentialsPathForAgent(agent) },
    // Adding an agent to a LIVE pod (slice 3): main.ts owns the pod-spec, so it
    // builds the command. The ADDED agent joins a worked-in pod, so this is the
    // boot (resume) path — never the first-run kickoff, which would re-greet.
    agentCommandFor: windowCommand,
    // The declared shape the watchdog repairs toward.
    declaredAgents: readAgents(),
    // Same name Claude uses for its RC session title, so the Codex app, the Claude
    // app and the dashboard all call this pod the same thing.
    displayName: readSessionName(),
    // Login→respawn: after the owner re-auths an unauthenticated boot (e.g. the ~30-day login
    // expiry), respawn the window with the FULL boot command — which `--continue`s the prior
    // transcript when one exists (bootCommandForAgent's guard), and the greeter still fires the
    // right kickoff/resume trigger off the greeted-marker. Using the plain kickoff command here
    // was a real bug: it started a BRAND-NEW session on every login renewal, dropping the owner's
    // conversation (reported as "reconnect = empty session", independent of the podbay→podway
    // rename). Only wire it when the env declares a kickoff — otherwise a respawn gains nothing.
    authedRespawn: existsSync(KICKOFF_PATH)
      ? {
          credsPath: credentialsPathForAgent(agent),
          get command() {
            return windowCommand(agent);
          },
        }
      : undefined,
    // Greeter (claude only): enable remote control (titled with the pod's
    // display name) + type the kickoff trigger, verified (greeter.ts).
    greeter:
      agent !== "codex"
        ? {
            rcTitle: sanitizeSessionName(sessionName),
            get agentAuth() {
              return readAgentAuth();
            },
            kickoffTrigger: existsSync(KICKOFF_PATH) ? KICKOFF_TRIGGER : undefined,
            // Cold restart of an already-greeted pod: nudge the resumed agent so it orients instead of
            // sitting silent in a seemingly-empty session (when the restart was an OOM, the nudge leads
            // with an owner-facing notice). ALWAYS provided — NOT gated on a kickoff — so a pod with no
            // kickoff still gets the nudge on restart instead of resuming silently (owner: first10 got
            // the handoff note but never the "Resuming — where are we?" turn, 2026-08-26).
            resumeTrigger: resumeNudge(),
          }
        : undefined,
    agentAuth: () => readAgentAuth(),
    host: process.env.PODWAY_AGENT_HOST ?? "::",
    port: Number(process.env.PODWAY_AGENT_PORT ?? 8080),
  });
  const { host, port } = await server.listen();
  log.info("listening", { host, port, agent, uid: isRoot ? 1000 : "self" });

  // ADDED agents (spec.agents beyond the primary) get their windows respawned on
  // every boot. Without this, an image update / restart silently DROPPED them:
  // the recreate preserved the spec but only the primary's session was rebuilt,
  // leaving the DB claiming an agent the pod didn't run (live find, pod "ttt",
  // 2026-07-29). spawnAgentWindow is idempotent by window name, so this is safe
  // on every start. Boot = the resume path — never the first-run kickoff.
  const extraAgents = readAgents().slice(1);
  if (extraAgents.length > 0) {
    const { spawnAgentWindow } = await import("./signals.js");
    for (const a of extraAgents) {
      spawnAgentWindow("main", a, windowCommand(a), {
        uid: isRoot ? 1000 : undefined,
        gid: isRoot ? 1000 : undefined,
      })
        .then((w) => log.info("added_agent_respawned", { agent: a, window: w }))
        .catch((e) => log.warn("added_agent_respawn_failed", { agent: a, err: String(e) }));
    }
  }

  // Recurring scheduled JOBS (morning-ops-robot / operations bot). Started
  // unconditionally: it no-ops unless a jobs config exists (only that playbook
  // writes one), injecting each due job's run turn into the same "main" session
  // as the greeter, gated on the agent being idle. Config + bookkeeping + run log
  // live in ~/.podway — on the persistent /home/dev volume (a restart keeps them)
  // but OUTSIDE the ~/work git tree, where a reset/checkout/clean (BYO repos don't
  // gitignore .podway) would corrupt live schedule state. Migrated from the old
  // ~/work/.podway location on first boot after this ships.
  const opsDir = path.join(home, ".podway");
  try {
    mkdirSync(opsDir, { recursive: true });
    if (isRoot) {
      chownSync(opsDir, 1000, 1000);
      // Self-heal root-owned leftovers (older pod-agents created ~/.podway/jobs etc. as root, 2026-11-23).
      const healed = healOwnership(opsDir, 1000, 1000);
      if (healed > 0) log.info("podway_dir_ownership_healed", { entries: healed });
    }
    const oldOpsDir = path.join(home, "work", ".podway");
    for (const f of ["ops-jobs.json", "ops-state.json", "ops-runs.jsonl"]) {
      const from = path.join(oldOpsDir, f);
      const to = path.join(opsDir, f);
      if (existsSync(from) && !existsSync(to)) renameSync(from, to); // same volume ⇒ atomic, keeps owner
    }
  } catch {
    /* best-effort: a fresh pod has nothing to migrate */
  }
  if (isRoot) startCacheTrim(log); // guest-memory-return: idle pods hand cache back to the box
  // Codex's built-in self-updater adds a ~350 MB release every few days and never prunes; podway's prune
  // only ran on `podway agent update codex`, so podway dev held 22 dead builds (6.9 GB, 2026-10-01).
  const pruneCodex = () =>
    // HOME: a systemd service has none, and `podway` (set -u) dies on it — the first ship pruned nothing.
    execFile("podway", ["__prune-codex-releases"], { uid: isRoot ? 1000 : undefined, gid: isRoot ? 1000 : undefined, timeout: 60_000, env: { ...process.env, HOME: home } }, () => undefined);
  setTimeout(pruneCodex, 5 * 60_000).unref();
  setInterval(pruneCodex, 6 * 3_600_000).unref();
  // Bundle gc (old releases, CLI parts, the previous release once its rollback window ends) ran only after a
  // successful apply; an apply cut off after its switch never ran it and left ~1.3 GB on a 9.6 GB root disk
  // (4 pods at 92-94%, 2026-12-01). Root: the releases are root's. Absent on images without bundles.
  const bundleGc = "/usr/local/bin/podway-bundle-apply";
  if (isRoot && existsSync(bundleGc)) {
    const runGc = () =>
      execFile(bundleGc, ["gc"], { timeout: 300_000 }, (e, out, err) =>
        e ? log.warn("bundle_gc_failed", { err: String(err || e).slice(0, 300) }) : out.trim() && log.info("bundle_gc", { out: out.trim().slice(0, 300) }),
      );
    setTimeout(runGc, 15 * 60_000).unref();
    setInterval(runGc, 6 * 3_600_000).unref();
  }
  startScheduler({
    sessionName: "main",
    jobsPath: path.join(opsDir, "ops-jobs.json"),
    statePath: path.join(opsDir, "ops-state.json"),
    runsLogPath: path.join(opsDir, "ops-runs.jsonl"),
    uid: isRoot ? 1000 : undefined,
    gid: isRoot ? 1000 : undefined,
    home,
    // Chat jobs park while the main agent is not signed in (a token-mode pod carries its token in the env).
    agentSignedIn: () => readAgentAuth() !== "subscription" || credentialState(agent, credentialsPathForAgent(agent)).authed,
    // No agent connected: nothing is typed into its plain shell and no headless agent run starts.
    agentConnected: connected,
    // Scheduled agent jobs run headless with the pod's own agent + auth (schedule-job-kinds).
    agentCommand: () => headlessCommandForAgent(agent, mode, readAgentAuth()),
  });

  // Autopilot (owner, 2026-10-11): wake-to-work + opt-in "always choose recommended" — both off unless the
  // owner turned them on in the cockpit (pod-spec relentless.wake / relentless.autopick). See autopilot.ts.
  const asDev = { uid: isRoot ? 1000 : undefined, gid: isRoot ? 1000 : undefined };
  const tmuxTarget = () => agentWindowTarget("main", asDev);
  let ticking = false;
  setInterval(() => {
    if (ticking || !connected()) return; // no agent to wake: the window is a plain shell
    ticking = true;
    void autopilotTick({
      now: Date.now,
      spec: () => {
        const r = (readSpec().relentless ?? {}) as { wake?: unknown; autopick?: unknown; schedule?: unknown; questions?: unknown };
        return {
          wake: r.wake === true,
          autopick: r.autopick === true,
          schedule: normalizeSchedule(r.schedule),
          questions: normalizeQuestions(r.questions),
        };
      },
      // The RAW status: autopilot judges a background shell by its CPU itself (autopilot.ts), so it must
      // still see "shell" where everything else sees the refined "idle".
      status: () => {
        const st = sessionStateFromDisk();
        return { ...st, status: st.rawStatus };
      },
      idleMs: () => lastAgentActivityMs(),
      // Only the END of the transcript (the autopilot reads its last 400 lines): the whole file was 475 MB
      // on a long-lived pod and every 30 s read pushed the pod-agent to 2.75 GB (afisha crawler, 2026-10-25).
      bgCpuMs: () => descendantsCpuMs(claudeSessionPids()),
      transcript: () => {
        const f = newestClaudeTranscript(path.join(home, "work"));
        return f ? readTail(f) : "";
      },
      screen: async () => sh("tmux", ["capture-pane", "-p", "-t", await tmuxTarget()], asDev),
      // Did a wake lead to work? git HEAD + dirty files; for a ~/work that is not a git repo (many app
      // pods), the newest file changes instead — otherwise every wake looks empty and waking pauses after 2.
      workMarker: async () => {
        const w = path.join(home, "work");
        const git = (await sh("git", ["-C", w, "rev-parse", "HEAD"], asDev)) + (await sh("git", ["-C", w, "status", "--porcelain"], asDev));
        if (git) return git;
        return sh("bash", ["-c", "find \"$1\" -xdev -maxdepth 4 -type f -not -path '*/node_modules/*' -not -path '*/.git/*' -printf '%T@ %p\\n' 2>/dev/null | sort -n | tail -20", "_", w], asDev);
      },
      inject: async (text) => {
        const t = await tmuxTarget();
        await sh("tmux", ["send-keys", "-t", t, "-l", text], asDev);
        await new Promise((r) => setTimeout(r, 400));
        await sh("tmux", ["send-keys", "-t", t, "Enter"], asDev);
      },
      enter: async () => void (await sh("tmux", ["send-keys", "-t", await tmuxTarget(), "Enter"], asDev)),
      escape: async () => void (await sh("tmux", ["send-keys", "-t", await tmuxTarget(), "Escape"], asDev)),
      sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
      statePath: path.join(home, ".podway", "autopilot.json"),
    })
      .catch((e) => log.warn("autopilot_tick_failed", { err: e instanceof Error ? e.message : String(e) }))
      .finally(() => {
        ticking = false;
      });
  }, 30_000).unref();

  // "shell" = a turn running a command OR an idle Claude with a background task (signals.ts readShellPane).
  // Read the agent pane only while the file says "shell", so the idle case is not treated as busy.
  setInterval(() => {
    if (sessionStateFromDisk().rawStatus !== "shell") return;
    void tmuxTarget()
      .then((t) => sh("tmux", ["capture-pane", "-p", "-t", t], asDev))
      .then((text) => text && noteShellPane(text))
      .catch(() => undefined);
  }, 15_000).unref();

  // Stop FAST. server.close() alone waits for every open connection to end — an open web terminal
  // (WebSocket) or a keep-alive client never does — so systemd waited out its 90 s stop timeout
  // and SIGKILLed us: the bulk of an update's downtime (measured 2026-10-13: 32 s in an update,
  // 90 s for a plain stop). Drop open connections and exit within 3 s whatever happens.
  for (const sig of ["SIGTERM", "SIGINT"] as const) {
    process.on(sig, () => {
      setTimeout(() => process.exit(0), 3_000).unref();
      void server.close().finally(() => process.exit(0));
    });
  }
}

function readSpec(): Record<string, unknown> {
  try {
    return JSON.parse(readFileSync("/etc/podway/pod-spec.json", "utf8"));
  } catch {
    return {};
  }
}

function readPermissionMode(): string {
  const perms = readSpec().permissions as { mode?: string } | undefined;
  return perms?.mode ?? DEFAULT_PERMISSION_MODE;
}

/** How this pod authenticates its agent — from the pod-spec (see normalizeAgentAuth for why
 * every non-subscription mode must be recognized, or a token pod boots into `claude /login`). */
function readAgentAuth(): AgentAuth {
  return normalizeAgentAuth(readSpec().agentAuth);
}

function readAgent(): string {
  return readAgents()[0] ?? "claude-code";
}

/** Every agent the spec declares for THIS pod, primary first. The provider keeps
 * spec.agents current when an agent is added, so a recreate can rebuild all of
 * them — the DB and the pod must never disagree about who runs here. */
function readAgents(): string[] {
  try {
    const spec = readSpec();
    return Array.isArray(spec.agents) && spec.agents.length > 0
      ? (spec.agents as string[])
      : ["claude-code"];
  } catch {
    return ["claude-code"];
  }
}

/** Remote-control session title. Prefer the user's display name (podName) so the
 * app's session list matches the dashboard; fall back to "<envName>: <slug>". */
function readSessionName(): string {
  const spec = readSpec();
  const podName = typeof spec.podName === "string" ? spec.podName.trim() : "";
  if (podName) return podName;
  const envName = typeof spec.envName === "string" ? spec.envName : "";
  const slug = typeof spec.slug === "string" ? spec.slug : "";
  if (envName && slug) return `${envName}: ${slug}`;
  return envName || slug || "podway pod";
}

main().catch((e) => {
  log.error("start_failed", { err: e });
  process.exit(1);
});
