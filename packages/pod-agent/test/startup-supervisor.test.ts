import { describe, expect, it } from "vitest";
import {
  FailingEpisodes,
  reportsStartupFailure,
  STAYED_UP_MS,
  collectDescendants,
  declaredStartupProcesses,
  devServerProcess,
  devServerDisabledPath,
  isNativeMobileWorkspace,
  parseListeningPids,
  isSupervisionPaused,
  nextCacheDir,
  pausePath,
  pidfileState,
  respawnStartupProcess,
  devShell,
  withSecretsWait,
  shouldCleanNextCache,
  finishedCleanly,
  type StartupProcess,
  leadingCdPath,
} from "../src/startup-supervisor.js";

const HOME = "/home/dev";
const WORK = "/home/dev/work";

function files(map: Record<string, string>) {
  return (p: string): string => {
    if (p in map) return map[p]!;
    throw Object.assign(new Error(`ENOENT: ${p}`), { code: "ENOENT" });
  };
}

describe("declaredStartupProcesses", () => {
  it("parses enabled entries and derives pidfile/logfile from the slug", () => {
    const read = files({
      [`${HOME}/.podway/startup.json`]: JSON.stringify({
        commands: [
          { slug: "preview-3000", command: "node ~/preview-proxy.js" },
          { slug: "worker", command: "node worker.js", enabled: true },
        ],
      }),
    });
    const procs = declaredStartupProcesses(HOME, WORK, read);
    expect(procs.map((p) => p.slug)).toEqual(["preview-3000", "worker"]);
    expect(procs[0]).toMatchObject({
      command: "node ~/preview-proxy.js",
      cwd: WORK,
      pidfile: `${HOME}/.podway/startup/preview-3000.pid`,
      logfile: `${HOME}/.podway/startup/preview-3000.log`,
    });
    expect(procs[0]!.probePort).toBeUndefined();
  });

  it("skips disabled, empty, malformed, and path-hostile entries — removed entries are never resurrected", () => {
    const read = files({
      [`${HOME}/.podway/startup.json`]: JSON.stringify({
        commands: [
          { slug: "off", command: "sleep 1", enabled: false },
          { slug: "empty", command: "" },
          { slug: "../escape", command: "evil" },
          { command: "no-slug" },
          "not-an-object",
          { slug: "ok", command: "sleep 1" },
        ],
      }),
    });
    expect(declaredStartupProcesses(HOME, WORK, read).map((p) => p.slug)).toEqual(["ok"]);
  });

  it("returns [] when the file is absent or invalid JSON", () => {
    expect(declaredStartupProcesses(HOME, WORK, files({}))).toEqual([]);
    expect(
      declaredStartupProcesses(HOME, WORK, files({ [`${HOME}/.podway/startup.json`]: "not json" })),
    ).toEqual([]);
  });

  it("carries a valid declared port as probePort, ignores an invalid one", () => {
    const read = files({
      [`${HOME}/.podway/startup.json`]: JSON.stringify({
        commands: [
          { slug: "ops", command: "ops.sh run", port: 3000 },
          { slug: "bad", command: "x.sh", port: 70000 }, // out of range → ignored
          { slug: "str", command: "y.sh", port: "3000" }, // wrong type → ignored
        ],
      }),
    });
    const procs = declaredStartupProcesses(HOME, WORK, read);
    expect(procs.find((p) => p.slug === "ops")!.probePort).toBe(3000);
    expect(procs.find((p) => p.slug === "bad")!.probePort).toBeUndefined();
    expect(procs.find((p) => p.slug === "str")!.probePort).toBeUndefined();
  });
});

describe("collectDescendants — the process-tree reaper for a race-free restart", () => {
  // A tree where the port-binding LEAF (400) is a grandchild that escaped the tracked pid's group —
  // the exact shape a group-kill misses (afisha-crawler: wrapper 100 → node 200 → next-server 400).
  const tree: Record<number, number[]> = { 100: [200, 300], 200: [400], 300: [], 400: [] };
  const children = (pid: number) => tree[pid] ?? [];

  it("returns every descendant, excluding the root", () => {
    expect(collectDescendants(100, children).sort((a, b) => a - b)).toEqual([200, 300, 400]);
  });

  it("reaches the deep grandchild that binds the port", () => {
    expect(collectDescendants(100, children)).toContain(400);
  });

  it("returns [] for a leaf with no children", () => {
    expect(collectDescendants(400, children)).toEqual([]);
  });

  it("is cycle-safe — a malformed ppid loop can't hang it", () => {
    const loop: Record<number, number[]> = { 1: [2], 2: [3], 3: [1] };
    expect(collectDescendants(1, (p) => loop[p] ?? []).sort((a, b) => a - b)).toEqual([2, 3]);
  });

  it("ignores pid 0/1 and non-finite children", () => {
    expect(collectDescendants(10, (p) => (p === 10 ? [0, 1, NaN, 42] : []))).toEqual([42]);
  });
});

describe("parseListeningPids — the port-anchored reaper's ss parser", () => {
  it("extracts every listening pid, deduped, skipping pid<=1", () => {
    const ss = [
      'LISTEN 0 511 *:3000 *:* users:(("node",pid=2251,fd=20),("node",pid=2275,fd=21))',
      'LISTEN 0 511 [::]:3000 [::]:* users:(("node",pid=2251,fd=22))',
    ].join("\n");
    expect(parseListeningPids(ss).sort((a, b) => a - b)).toEqual([2251, 2275]);
  });

  it("returns [] for empty / pid-less output", () => {
    expect(parseListeningPids("")).toEqual([]);
    expect(parseListeningPids("LISTEN 0 511 *:3000 *:*")).toEqual([]);
  });
});

describe("devServerProcess", () => {
  it("supervises the dev server only when the workspace declares a dev script (init.sh's own guard)", () => {
    const withDev = files({ [`${WORK}/package.json`]: JSON.stringify({ scripts: { dev: "next dev" } }) });
    const p = devServerProcess(HOME, WORK, withDev);
    expect(p).toMatchObject({
      slug: "dev-server",
      pidfile: `${HOME}/.podway-dev.pid`,
      probePort: 3000,
    });
    const noDev = files({ [`${WORK}/package.json`]: JSON.stringify({ scripts: {} }) });
    expect(devServerProcess(HOME, WORK, noDev, () => false)).toBeNull();
    expect(devServerProcess(HOME, WORK, files({}), () => false)).toBeNull();
  });

  it("is NOT supervised when the durable disable flag is present, even with a dev script", () => {
    const withDev = files({ [`${WORK}/package.json`]: JSON.stringify({ scripts: { dev: "next dev" } }) });
    const disabled = (p: string): boolean => p === devServerDisabledPath(HOME);
    // Flag present → null (the pod serves its own :3000; no auto pnpm dev, no .next clobber).
    expect(devServerProcess(HOME, WORK, withDev, disabled)).toBeNull();
    // Flag absent → supervised as normal.
    expect(devServerProcess(HOME, WORK, withDev, () => false)).toMatchObject({ slug: "dev-server" });
  });

  it("keys the disable flag under the persistent ~/.podway dir", () => {
    expect(devServerDisabledPath(HOME)).toBe(`${HOME}/.podway/dev-server-disabled`);
  });

  it("is NOT supervised for a mobile (Expo/React Native) project — Metro on :8081, no :3000 web server", () => {
    // Expo: dev script runs the native bundler; a :3000 probe would crash-loop the retry (owner, 2026-09-01).
    const expo = files({ [`${WORK}/package.json`]: JSON.stringify({ scripts: { dev: "expo start --clear" }, dependencies: { expo: "^51.0.0" } }) });
    expect(devServerProcess(HOME, WORK, expo, () => false)).toBeNull();
    // Bare React Native (metro) too.
    const rn = files({ [`${WORK}/package.json`]: JSON.stringify({ scripts: { dev: "react-native start" } }) });
    expect(devServerProcess(HOME, WORK, rn, () => false)).toBeNull();
    // A real web dev script (next/vite) is still supervised.
    const web = files({ [`${WORK}/package.json`]: JSON.stringify({ scripts: { dev: "next dev" } }) });
    expect(devServerProcess(HOME, WORK, web, () => false)).toMatchObject({ slug: "dev-server", probePort: 3000 });
  });

  it("isNativeMobileWorkspace detects expo/react-native/metro, not web bundlers", () => {
    expect(isNativeMobileWorkspace({ scripts: { dev: "expo start --clear" } })).toBe(true);
    expect(isNativeMobileWorkspace({ scripts: { dev: "react-native start" } })).toBe(true);
    expect(isNativeMobileWorkspace({ scripts: { dev: "metro serve" } })).toBe(true);
    expect(isNativeMobileWorkspace({ dependencies: { expo: "^51.0.0" }, scripts: { dev: "node ./start.js" } })).toBe(true);
    expect(isNativeMobileWorkspace({ scripts: { dev: "next dev" } })).toBe(false);
    expect(isNativeMobileWorkspace({ scripts: { dev: "vite" } })).toBe(false);
    // A package whose name merely CONTAINS "expo" in a web dev script must not false-positive.
    expect(isNativeMobileWorkspace({ scripts: { dev: "vite --config exposition.ts" } })).toBe(false);
  });
});

describe("isSupervisionPaused — the intentional-stop truce", () => {
  const NOW = 1_800_000_000_000;
  const pf = pausePath("dev-server");

  it("pauses while the sentinel's expiry is in the future, and stops pausing once it passes", () => {
    const read = files({ [pf]: String(NOW + 30_000) });
    expect(isSupervisionPaused(pf, NOW, read)).toBe(true);
    expect(isSupervisionPaused(pf, NOW + 30_001, read)).toBe(false); // expired → recovery resumes
  });

  it("is NOT paused when the sentinel is absent or garbled (fail safe — never disable recovery forever)", () => {
    expect(isSupervisionPaused(pf, NOW, files({}))).toBe(false);
    expect(isSupervisionPaused(pf, NOW, files({ [pf]: "not-a-number" }))).toBe(false);
  });

  it("pausePath is under the persistent .podway dir, keyed by slug", () => {
    expect(pausePath("dev-server")).toBe("/home/dev/.podway/supervise-pause/dev-server");
  });
});

describe("shouldCleanNextCache — corrupted-.next recovery", () => {
  const dev = devServerProcess(HOME, WORK, files({ [`${WORK}/package.json`]: JSON.stringify({ scripts: { dev: "next dev" } }) }))!;
  const worker: StartupProcess = { slug: "worker", command: "node w.js", cwd: WORK, pidfile: "/p/w.pid", logfile: "/p/w.log" };

  it("wipes .next only for the dev server, and only after a respawn came up but never served", () => {
    expect(shouldCleanNextCache(dev, 0)).toBe(false); // first failure: likely a code error, not the cache
    expect(shouldCleanNextCache(dev, 1)).toBe(true); // a failed-to-serve respawn → suspect corruption
    expect(shouldCleanNextCache(worker, 5)).toBe(false); // non-dev process has no build cache to wipe
    expect(shouldCleanNextCache(dev, 0, true)).toBe(true); // a recovery of the dev server cleans at once
    expect(shouldCleanNextCache(worker, 0, true)).toBe(false); // a recovery of another entry never wipes ~/work/.next
  });

  it("points at the workspace's .next", () => {
    expect(nextCacheDir(WORK)).toBe(`${WORK}/.next`);
  });
});

describe("pidfileState", () => {
  const alive = (pid: number) => {
    if (pid !== 4242) throw new Error("ESRCH");
  };

  it("distinguishes alive / dead / never-ran — never-ran means boot owns the first launch", () => {
    const read = files({ "/p/alive.pid": "4242\n", "/p/dead.pid": "31337\n" });
    expect(pidfileState("/p/alive.pid", read, alive)).toBe("alive");
    expect(pidfileState("/p/dead.pid", read, alive)).toBe("dead");
    expect(pidfileState("/p/none.pid", read, alive)).toBe("never-ran");
  });

  it("a pidfile from a PREVIOUS boot is never 'alive' — its pid was reused (makore.app prod, 2026-09-25)", () => {
    // prod-tunnel's pidfile said 3160; after the restart pid 3160 was some OTHER process, so the
    // tunnel read 'alive', was never launched, and the site served 530s until a human restarted it.
    const read = files({ "/p/tunnel.pid": "4242\n" });
    const fromOldBoot = () => true;
    expect(pidfileState("/p/tunnel.pid", read, alive, fromOldBoot)).toBe("never-ran"); // boot owns the launch
    expect(pidfileState("/p/tunnel.pid", read, alive, () => false)).toBe("alive");
  });

  it("treats a corrupt pidfile as dead (it ran; we lost the pid)", () => {
    const read = files({ "/p/garbage.pid": "not-a-pid", "/p/one.pid": "1" });
    expect(pidfileState("/p/garbage.pid", read, alive)).toBe("dead");
    // pid 1 is init — a pidfile can never legitimately point there.
    expect(pidfileState("/p/one.pid", read, alive)).toBe("dead");
  });
});

describe("respawnStartupProcess", () => {
  const proc: StartupProcess = {
    slug: "worker",
    command: "node worker.js",
    cwd: WORK,
    pidfile: "/p/worker.pid",
    logfile: "/p/worker.log",
  };

  it("relaunches init.sh-style — bash -lc as dev, detached, log appended, new pid recorded", () => {
    const calls: { cmd?: unknown; args?: unknown; opts?: Record<string, unknown> } = {};
    const written: Record<string, number> = {};
    let unrefd = false;
    const pid = respawnStartupProcess(proc, {
      uid: 1000,
      gid: 1000,
      home: HOME,
      spawnFn: ((cmd: unknown, args: unknown, opts: Record<string, unknown>) => {
        Object.assign(calls, { cmd, args, opts });
        return { pid: 555, unref: () => (unrefd = true) };
      }) as never,
      openLog: () => 7,
      writePidfile: (f, p) => (written[f] = p),
    });
    expect(pid).toBe(555);
    // setpriv --init-groups, not spawn(uid): libuv's uid drop clears supplementary groups,
    // so a startup command lost dev's `docker` group.
    expect(calls.cmd).toBe("setpriv");
    expect(calls.args).toEqual(["--reuid=1000", "--regid=1000", "--init-groups", "bash", "-lc", withSecretsWait("node worker.js")]);
    expect(calls.opts).toMatchObject({ cwd: WORK, detached: true });
    expect(calls.opts).not.toHaveProperty("uid");
    expect(calls.opts).not.toHaveProperty("gid");
    expect((calls.opts!.env as Record<string, string>).HOME).toBe(HOME);
    expect(calls.opts!.stdio).toEqual(["ignore", 7, 7]);
    expect(written["/p/worker.pid"]).toBe(555);
    expect(unrefd).toBe(true);
  });

  it("devShell: setpriv with dev's groups as root, plain bash -lc otherwise", () => {
    expect(devShell("docker ps", 1000, 1000)).toEqual([
      "setpriv",
      ["--reuid=1000", "--regid=1000", "--init-groups", "bash", "-lc", "docker ps"],
    ]);
    expect(devShell("docker ps")).toEqual(["bash", ["-lc", "docker ps"]]);
  });

  it("does not write a pidfile when spawn yields no pid", () => {
    const written: Record<string, number> = {};
    const pid = respawnStartupProcess(proc, {
      home: HOME,
      spawnFn: (() => ({ pid: undefined, unref: () => undefined })) as never,
      openLog: () => 7,
      writePidfile: (f, p) => (written[f] = p),
    });
    expect(pid).toBe(0);
    expect(Object.keys(written)).toEqual([]);
  });
});

describe("leadingCdPath", () => {
  // Startup commands are shell strings; the common shape is `cd <dir> && <run>`. If that directory
  // has been deleted the command can never succeed, and saying so turns an unactionable "keeps
  // failing" into a one-line fix. Wrong answers are worse than none, hence the refusals below.
  it("finds the directory a command cds into", () => {
    expect(
      leadingCdPath("cd /home/dev/worktrees/dashboard-concepts && pnpm -F @podway/web exec next dev"),
    ).toBe("/home/dev/worktrees/dashboard-concepts");
  });

  it("handles quoting and a semicolon separator", () => {
    expect(leadingCdPath('cd "/home/dev/my dir" && ls')).toBe("/home/dev/my dir");
    expect(leadingCdPath("cd '/home/dev/other' ; ls")).toBe("/home/dev/other");
  });

  it("returns null when the command does not start with cd", () => {
    expect(leadingCdPath("pnpm dev")).toBeNull();
    expect(leadingCdPath("npx serve && cd /tmp")).toBeNull();
  });

  it("REFUSES to guess an unexpanded path — a wrong 'folder is missing' is worse than silence", () => {
    expect(leadingCdPath("cd $HOME/work && pnpm dev")).toBeNull();
    expect(leadingCdPath("cd ~/work && pnpm dev")).toBeNull();
    expect(leadingCdPath("cd /home/dev/*/build && ls")).toBeNull();
  });

  it("refuses a relative path, which is meaningless without knowing the cwd", () => {
    expect(leadingCdPath("cd work && pnpm dev")).toBeNull();
    expect(leadingCdPath("cd ../sibling && pnpm dev")).toBeNull();
  });

  it("requires a separator, so a bare cd is not treated as a prefix", () => {
    expect(leadingCdPath("cd /home/dev/work")).toBeNull();
  });
});

// crypto sail club, 2026-11-15: timed jobs that end on purpose were restarted, flagged and bug-reported.
describe("finishedCleanly", () => {
  it("a startup job that exited 0 is finished; a failure, a kill or the dev server is not", () => {
    const job = { slug: "t01-shadow" } as Parameters<typeof finishedCleanly>[0];
    const dev = { slug: "dev-server" } as Parameters<typeof finishedCleanly>[0];
    expect(finishedCleanly(job, 0)).toBe(true);
    expect(finishedCleanly(job, 1)).toBe(false);
    expect(finishedCleanly(job, null)).toBe(false);
    expect(finishedCleanly(job, undefined)).toBe(false);
    expect(finishedCleanly(dev, 0)).toBe(false);
  });
});

describe("agent-job failures (alerts option B)", () => {
  it("files a platform bug report only for the dev server, never for an agent's own job", () => {
    expect(reportsStartupFailure("dev-server")).toBe(true);
    expect(reportsStartupFailure("t01-shadow")).toBe(false);
  });

  it("keeps one episode while a job flaps, and ends it only after 10 minutes up", () => {
    const e = new FailingEpisodes();
    const t = "startup:t01-shadow";
    expect(e.failed(t, 1000)).toBe(true);
    // A recovery respawn reads alive for a tick, then it exits again: SAME problem, same `since`.
    e.alive(t, 2000);
    e.dead(t);
    expect(e.failed(t, 700_000)).toBe(false);
    expect(e.snapshot()[t]).toBe(1000);
    // Up for 9 minutes is not fixed…
    e.alive(t, 800_000);
    e.alive(t, 800_000 + 9 * 60_000);
    expect(e.snapshot()[t]).toBe(1000);
    // …10 minutes is. A later failure is a NEW problem.
    e.alive(t, 800_000 + STAYED_UP_MS);
    expect(e.snapshot()[t]).toBeUndefined();
    expect(e.failed(t, 2_000_000)).toBe(true);
  });
});
