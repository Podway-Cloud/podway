import net from "node:net";
import os from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { claudeBinPath } from "../src/boot.js";
import { describe, it, expect, afterEach } from "vitest";
import { WebSocketServer, WebSocket } from "ws";
import {
  RemoteSignin,
  REMOTE_SIGNIN_GRACE_MS,
  REMOTE_SIGNIN_KILL_GRACE_MS,
  REMOTE_SIGNIN_TIMEOUT_MS,
  prepareProfile,
  bridgeWsToTcp,
  browserWrapper,
  chromeArgs,
  clampScreen,
  type Proc,
  type RemoteSigninDeps,
} from "../src/remote-signin.js";

/** A fake world: spawned processes, kills, tmp dirs and timers are all recorded/driven by the test. */
function world(cred = { authed: false, expiresAt: null as number | null }) {
  let nextPid = 100;
  const spawned: { cmd: string; args: string[]; env?: Record<string, string>; proc: Proc & EventEmitter }[] = [];
  const killed: number[] = [];
  const signals: string[] = [];
  const profiles: string[] = [];
  const removed: string[] = [];
  const written = new Map<string, string>();
  const timers: { fn: () => void; ms: number; every: boolean; live: boolean }[] = [];
  const logs: { event: string; detail?: Record<string, unknown> }[] = [];
  const state = { cred };
  const deps: RemoteSigninDeps = {
    spawn: (cmd, args, env) => {
      const proc = Object.assign(new EventEmitter(), { pid: nextPid++ });
      spawned.push({ cmd, args, env, proc });
      return proc;
    },
    killGroup: (pid, sig) => {
      if (sig === "SIGKILL") killed.push(pid);
      signals.push(`${pid}:${sig}`);
    },
    makeTmp: () => "/tmp/podway-signin-x",
    profileDir: () => (profiles.push("/home/dev/.podway/remote-signin/chrome-profile"), profiles.at(-1)!),
    writeExec: (p, c) => written.set(p, c),
    rmrf: (p) => removed.push(p),
    freeDisplay: () => 91,
    waitForDisplay: async () => true,
    freePort: async () => 5999,
    waitForPort: async () => true,
    credential: () => state.cred,
    log: (event, detail) => logs.push({ event, detail }),
    setTimeout: (fn, ms) => {
      const t = { fn, ms, every: false, live: true };
      timers.push(t);
      return t;
    },
    clearTimeout: (t) => ((t as { live: boolean }).live = false),
    setInterval: (fn, ms) => {
      const t = { fn, ms, every: true, live: true };
      timers.push(t);
      return t;
    },
    clearInterval: (t) => ((t as { live: boolean }).live = false),
  };
  const fire = (pred: (t: (typeof timers)[number]) => boolean) => {
    for (const t of timers.filter((x) => x.live && pred(x))) {
      if (!t.every) t.live = false;
      t.fn();
    }
  };
  return { deps, spawned, killed, signals, profiles, removed, written, timers, logs, state, fire };
}

describe("remote sign-in session", () => {
  it("starts Xvfb, a loopback-only x11vnc and `claude auth login` with BROWSER = a Chrome with no automation flags", async () => {
    const w = world();
    const rs = new RemoteSignin(w.deps);
    expect(await rs.start(780, 1400, 2)).toBe(5999);
    expect(w.spawned.map((s) => s.cmd)).toEqual(["Xvfb", "x11vnc", claudeBinPath()]); // the image's claude, not PATH
    expect(w.spawned[0].args).toEqual([":91", "-screen", "0", "780x1400x24", "-dpi", "192", "-nolisten", "tcp"]);
    expect(w.spawned[1].args).toContain("-localhost");
    expect(w.spawned[1].args.join(" ")).toContain("-display :91 -localhost -rfbport 5999");
    expect(w.spawned[2].args).toEqual(["auth", "login"]);
    expect(w.spawned[2].env).toEqual({ DISPLAY: ":91", BROWSER: "/tmp/podway-signin-x/browser" });
    const wrapper = w.written.get("/tmp/podway-signin-x/browser")!;
    expect(wrapper).toContain("exec google-chrome '--kiosk' '--no-first-run' '--no-default-browser-check'");
    expect(wrapper).toContain("'--user-data-dir=/home/dev/.podway/remote-signin/chrome-profile'");
    expect(wrapper).toContain("'--force-device-scale-factor=2'");
    expect(wrapper).not.toMatch(/remote-debugging|enable-automation|headless|--no-sandbox/);
    expect(rs.running).toBe(true);
  });

  it("sizes Chrome's window in CSS pixels: the Xvfb screen divided by the scale (the phone's own viewport)", () => {
    const args = chromeArgs("/p", clampScreen(1280, 1738, 2.98));
    expect(args).toContain("--window-size=430,583");
    expect(args).toContain("--window-position=0,0");
    expect(args).toContain("--force-device-scale-factor=2.98");
    expect(chromeArgs("/p", clampScreen(800, 600, 1))).toContain("--window-size=800,600");
  });

  it("renders like a normal desktop: software WebGL via ANGLE/SwiftShader, no crash-restore bubble from the last kill", () => {
    const args = chromeArgs("/p", clampScreen(800, 600, 1));
    expect(args).toContain("--use-angle=swiftshader");
    expect(args).toContain("--enable-unsafe-swiftshader");
    expect(args).toContain("--hide-crash-restore-bubble");
    expect(args.some((a) => a.startsWith("--lang"))).toBe(false); // no language asked → Chrome's default
    expect(chromeArgs("/p", clampScreen(800, 600, 1), "de-DE")).toContain("--lang=de-DE");
  });

  it("starts in the viewer's time zone and language (validated — anything else is dropped)", async () => {
    const w = world();
    await new RemoteSignin(w.deps).start(800, 600, 1, { tz: "Europe/Berlin", lang: "de-DE" });
    expect(w.spawned[2].env).toEqual({ DISPLAY: ":91", BROWSER: "/tmp/podway-signin-x/browser", TZ: "Europe/Berlin" });
    expect(w.written.get("/tmp/podway-signin-x/browser")).toContain("'--lang=de-DE'");
    const bad = world();
    await new RemoteSignin(bad.deps).start(800, 600, 1, { tz: "../../etc/shadow", lang: "en';rm -rf ~" });
    expect(bad.spawned[2].env).toEqual({ DISPLAY: ":91", BROWSER: "/tmp/podway-signin-x/browser" });
    expect(bad.written.get("/tmp/podway-signin-x/browser")).not.toContain("--lang");
  });

  it("a phone app switch does not end the session: the no-viewer grace is 2 minutes, the cap stays 10", () => {
    expect(REMOTE_SIGNIN_GRACE_MS).toBe(120_000);
    expect(REMOTE_SIGNIN_TIMEOUT_MS).toBe(600_000);
  });

  it("a second viewer joins the running session instead of starting another", async () => {
    const w = world();
    const rs = new RemoteSignin(w.deps);
    await rs.start(800, 600, 1);
    await rs.start(400, 400, 1);
    expect(w.spawned).toHaveLength(3);
  });

  it("stop() asks the login + Chrome to quit first (cookies saved, X still up), then kills every group, keeps the profile", async () => {
    const w = world();
    const rs = new RemoteSignin(w.deps);
    await rs.start(800, 600, 1);
    rs.stop("test");
    expect(w.signals).toEqual(["102:SIGTERM"]); // the login's group only — Xvfb (100) must outlive Chrome
    w.fire((t) => t.ms === REMOTE_SIGNIN_KILL_GRACE_MS);
    expect(w.killed.sort()).toEqual([100, 101, 102]);
    // Only the wrapper's tmp dir goes; the persistent profile (cookies, device trust) stays.
    expect(w.removed).toEqual(["/tmp/podway-signin-x"]);
    expect(rs.running).toBe(false);
    expect(w.timers.every((t) => !t.live)).toBe(true);
  });

  it("a new session waits for the last one's Chrome to be gone (one profile, one Chrome)", async () => {
    const w = world();
    const rs = new RemoteSignin(w.deps);
    await rs.start(800, 600, 1);
    rs.stop("closed-by-owner");
    const next = rs.start(800, 600, 1);
    await new Promise((r) => setTimeout(r, 10));
    expect(w.spawned).toHaveLength(3); // still waiting on the old Chrome
    w.fire((t) => t.ms === REMOTE_SIGNIN_KILL_GRACE_MS);
    expect(await next).toBe(5999);
    expect(w.spawned).toHaveLength(6);
    expect(w.profiles).toHaveLength(2); // prepared afresh for each start
  });

  it("stops itself after 10 minutes", async () => {
    const w = world();
    const rs = new RemoteSignin(w.deps);
    await rs.start(800, 600, 1);
    w.fire((t) => !t.every && t.ms === REMOTE_SIGNIN_TIMEOUT_MS);
    expect(rs.running).toBe(false);
    expect(w.logs.at(-1)).toEqual({ event: "remote_signin_stopped", detail: { reason: "timeout" } });
  });

  it("stops itself as soon as the Claude login lands", async () => {
    const w = world();
    const rs = new RemoteSignin(w.deps);
    await rs.start(800, 600, 1);
    w.fire((t) => t.every);
    expect(rs.running).toBe(true); // not signed in yet
    w.state.cred = { authed: true, expiresAt: Date.now() + 30 * 86_400_000 };
    w.fire((t) => t.every);
    expect(rs.running).toBe(false);
    expect(w.logs.at(-1)?.detail?.reason).toBe("signed-in");
  });

  it("an already-valid login only counts once its expiry moves forward (a reconnect)", async () => {
    const exp = Date.now() + 86_400_000;
    const w = world({ authed: true, expiresAt: exp });
    const rs = new RemoteSignin(w.deps);
    await rs.start(800, 600, 1);
    w.fire((t) => t.every);
    expect(rs.running).toBe(true);
    w.state.cred = { authed: true, expiresAt: exp + 29 * 86_400_000 };
    w.fire((t) => t.every);
    expect(rs.running).toBe(false);
  });

  it("stops when the login process exits", async () => {
    const w = world();
    const rs = new RemoteSignin(w.deps);
    await rs.start(800, 600, 1);
    w.spawned[2].proc.emit("exit", 0);
    expect(rs.running).toBe(false);
    expect(w.logs.at(-1)?.detail?.reason).toBe("login-exited");
  });

  it("stops after the grace period once the last viewer leaves, but not if one comes back", async () => {
    const w = world();
    const rs = new RemoteSignin(w.deps);
    rs.attach();
    await rs.start(800, 600, 1);
    rs.detach();
    rs.attach(); // reconnected within the grace window
    w.fire((t) => t.ms === REMOTE_SIGNIN_GRACE_MS);
    expect(rs.running).toBe(true);
    rs.detach();
    w.fire((t) => t.ms === REMOTE_SIGNIN_GRACE_MS);
    expect(rs.running).toBe(false);
    expect(w.logs.at(-1)?.detail?.reason).toBe("closed");
  });

  it("a failed start cleans up and rejects", async () => {
    const w = world();
    w.deps.waitForDisplay = async () => false;
    const rs = new RemoteSignin(w.deps);
    await expect(rs.start(800, 600, 1)).rejects.toThrow(/virtual screen/);
    expect(rs.running).toBe(false);
    expect(w.signals).toEqual([]);
    w.fire((t) => t.ms === REMOTE_SIGNIN_KILL_GRACE_MS);
    expect(w.killed).toEqual([100]);
  });

  it("clamps the screen to sane bounds", () => {
    expect(clampScreen(10, 99999, 9)).toEqual({ width: 320, height: 1920, scale: 3 });
    expect(clampScreen(NaN, NaN, NaN)).toEqual({ width: 1280, height: 800, scale: 1 });
    expect(browserWrapper("/p", { width: 1, height: 1, scale: 1 })).toMatch(/"\$1"\n$/);
  });
});

describe("persistent Chrome profile", () => {
  it("lives under ~/.podway/remote-signin, mode 700, and a killed Chrome's Singleton* locks are cleared — nothing else", () => {
    const home = mkdtempSync(path.join(os.tmpdir(), "rs-home-"));
    try {
      const dir = prepareProfile(home);
      expect(dir).toBe(path.join(home, ".podway/remote-signin/chrome-profile"));
      expect(statSync(dir).mode & 0o777).toBe(0o700);
      // What a SIGKILLed Chrome leaves: dangling symlinks naming a dead host-pid.
      symlinkSync("podhost-4242", path.join(dir, "SingletonLock"));
      symlinkSync("/tmp/gone/SingletonSocket", path.join(dir, "SingletonSocket"));
      symlinkSync("/tmp/gone/SingletonCookie", path.join(dir, "SingletonCookie"));
      mkdirSync(path.join(dir, "Default"));
      writeFileSync(path.join(dir, "Default", "Cookies"), "keep");
      expect(prepareProfile(home)).toBe(dir);
      expect(readdirSync(dir)).toEqual(["Default"]);
      expect(existsSync(path.join(dir, "Default", "Cookies"))).toBe(true);
      expect(() => lstatSync(path.join(dir, "SingletonLock"))).toThrow();
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe("ws ↔ tcp bridge", () => {
  const closers: (() => void)[] = [];
  afterEach(() => closers.splice(0).forEach((c) => c()));

  it("carries binary frames both ways and closes the socket when the TCP side ends", async () => {
    // Fake x11vnc: replies "RFB " + whatever it received, then hangs up.
    const tcp = net.createServer((s) => s.on("data", (d) => s.end(Buffer.concat([Buffer.from("RFB "), d]))));
    await new Promise<void>((r) => tcp.listen(0, "127.0.0.1", r));
    const port = (tcp.address() as net.AddressInfo).port;
    const wss = new WebSocketServer({ port: 0 });
    closers.push(() => tcp.close(), () => wss.close());
    wss.on("connection", (ws) => bridgeWsToTcp(ws, port));
    await new Promise((r) => wss.once("listening", r));
    const client = new WebSocket(`ws://127.0.0.1:${(wss.address() as net.AddressInfo).port}`);
    await new Promise((r) => client.once("open", r));
    const got = new Promise<{ data: Buffer; binary: boolean }>((r) => client.once("message", (data, binary) => r({ data: data as Buffer, binary })));
    const closed = new Promise((r) => client.once("close", r));
    client.send(Buffer.from([1, 2, 3]));
    const m = await got;
    expect(m.binary).toBe(true);
    expect([...m.data]).toEqual([...Buffer.from("RFB "), 1, 2, 3]);
    await closed;
    expect(client.readyState).toBe(WebSocket.CLOSED);
  });
});

describe("pod-agent /remote-signin route", () => {
  it("?stop=1 (the viewer's Close) ends a running session at once", async () => {
    const { AgentServer } = await import("../src/server.js");
    const server = new AgentServer({
      sessionName: `rs_stop_${Date.now()}`,
      bootCommand: "bash --norc",
      host: "127.0.0.1",
      port: 0,
      tickMs: 60_000,
      credential: { agent: "claude-code", path: "/nonexistent/.credentials.json" },
      declaredAgents: ["claude-code"],
    });
    const rs = (server as unknown as { remoteSignin: { stop: (r: string) => void } }).remoteSignin;
    const stops: string[] = [];
    rs.stop = (r) => void stops.push(r);
    const { port } = await server.listen();
    try {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/remote-signin?stop=1`);
      const code = await new Promise<number>((r) => ws.once("close", (c) => r(c)));
      expect(code).toBe(1000);
      expect(stops).toEqual(["closed-by-owner"]);
    } finally {
      await server.close();
    }
  });

  it("hands the viewer's time zone and language to the session", async () => {
    const { AgentServer } = await import("../src/server.js");
    const server = new AgentServer({
      sessionName: `rs_locale_${Date.now()}`,
      bootCommand: "bash --norc",
      host: "127.0.0.1",
      port: 0,
      tickMs: 60_000,
      credential: { agent: "claude-code", path: "/nonexistent/.credentials.json" },
      declaredAgents: ["claude-code"],
    });
    const rs = (server as unknown as { remoteSignin: { start: (...a: unknown[]) => Promise<number> } }).remoteSignin;
    const calls: unknown[][] = [];
    rs.start = async (...a) => (calls.push(a), Promise.reject(new Error("not here")));
    const { port } = await server.listen();
    try {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/remote-signin?w=800&h=600&s=2&tz=Europe%2FBerlin&lang=de-DE`);
      await new Promise((r) => ws.once("close", r));
      expect(calls).toEqual([[800, 600, 2, { tz: "Europe/Berlin", lang: "de-DE" }]]);
    } finally {
      await server.close();
    }
  });

  it("is Claude-only: a Codex-only pod refuses the viewer (1008) without starting anything", async () => {
    const { AgentServer } = await import("../src/server.js");
    const server = new AgentServer({
      sessionName: `rs_${Date.now()}`,
      bootCommand: "bash --norc",
      host: "127.0.0.1",
      port: 0,
      tickMs: 60_000,
      credential: { agent: "codex", path: "/nonexistent/auth.json" },
      declaredAgents: ["codex"],
    });
    const { port } = await server.listen();
    try {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/remote-signin?w=800&h=600`);
      const code = await new Promise<number>((r) => ws.once("close", (c) => r(c)));
      expect(code).toBe(1008);
    } finally {
      await server.close();
    }
  });
});
