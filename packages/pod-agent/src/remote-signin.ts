/**
 * "Sign in through your pod" (agent-credentials: remote sign-in) — for owners whose NETWORK blocks
 * claude.ai. On demand, the pod runs a real Chrome on a virtual screen (Xvfb), shares that screen over
 * VNC on loopback only (x11vnc), and runs `claude auth login` with BROWSER pointed at that Chrome. The
 * CLI opens the OAuth page itself with a localhost callback, so the sign-in completes INSIDE the pod —
 * there is no code to paste. The owner drives the Chrome through the cockpit's viewer (RFB over the
 * gateway's owner-authenticated WebSocket, bridged to x11vnc by bridgeWsToTcp below).
 *
 * Costs ~0.5–0.9 GB while running, so it lives only while needed: it stops itself when the login
 * lands (same credential check the reconnect flow uses), when the login process exits, when the last
 * viewer has been gone for a grace period, and after 10 minutes regardless.
 *
 * Chrome runs with NO automation flags and NO remote-debugging port: Google's sign-in refuses an
 * automated browser ("This browser or app may not be secure"). Keep it that way. The goal is an
 * HONEST, complete desktop Chrome — a profile that remembers the device between sessions, working
 * (software) WebGL, real fonts, the owner's own time zone and language — never a disguise: no
 * fingerprint spoofing, no user-agent faking, no automation-hiding.
 *
 * The profile is PERSISTENT (~/.podway/remote-signin/chrome-profile, on the pod's home volume): the
 * cookies and device trust Google/Claude grant survive between sessions, so the owner is not
 * re-challenged every time. Wipe it with `rm -rf ~/.podway/remote-signin/chrome-profile`.
 */
import net from "node:net";
import { claudeBinPath } from "./boot.js";
import { chmodSync, chownSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { safeLang, safeTimeZone } from "@podway/shared";
import { spawn as nodeSpawn } from "node:child_process";
import type { WebSocket } from "ws";
import { credentialState, reconnectLanded } from "./signals.js";

export const REMOTE_SIGNIN_TIMEOUT_MS = 10 * 60 * 1000;
/** How long a session outlives its last viewer — a phone switching apps (to a password manager, the
 * mail app for a code) or networks comes back and reconnects in this window. */
export const REMOTE_SIGNIN_GRACE_MS = 120_000;
/** Between asking the session to quit (SIGTERM: Chrome writes its cookies out) and killing it. */
export const REMOTE_SIGNIN_KILL_GRACE_MS = 3_000;
const POLL_MS = 2_000;

export interface Screen {
  width: number;
  height: number;
  scale: number;
}

/** Clamp a requested screen to something Xvfb and Chrome handle well (and that can't eat the pod). */
export function clampScreen(w: number, h: number, s: number): Screen {
  const c = (v: number, lo: number, hi: number, d: number) => (Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.round(v))) : d);
  const scale = Number.isFinite(s) ? Math.min(3, Math.max(1, Math.round(s * 100) / 100)) : 1;
  return { width: c(w, 320, 1920, 1280), height: c(h, 320, 1920, 800), scale };
}

/** The BROWSER wrapper the CLI runs with the OAuth URL as $1. Deliberately NO automation flags.
 * Chrome's --window-size is in CSS pixels (DIPs), so it is the Xvfb screen DIVIDED by the scale: the
 * page then sees the phone's own viewport (claude.ai / Google render their mobile layout, full width).
 * Passing the device pixels made the window `scale`x the screen — only its top-left (white) showed. */
export function chromeArgs(profileDir: string, screen: Screen, lang?: string | null): string[] {
  const css = (px: number) => Math.round(px / screen.scale);
  return [
    "--kiosk",
    "--no-first-run",
    "--no-default-browser-check",
    `--user-data-dir=${profileDir}`,
    `--window-size=${css(screen.width)},${css(screen.height)}`,
    "--window-position=0,0",
    `--force-device-scale-factor=${screen.scale}`,
    // WebGL like any machine without a GPU: ANGLE on SwiftShader (Chrome otherwise blocklists WebGL on Xvfb).
    "--use-angle=swiftshader",
    "--enable-unsafe-swiftshader",
    // A session can end in a kill, and the next start would then offer "Restore pages?" over the sign-in.
    "--hide-crash-restore-bubble",
    ...(lang ? [`--lang=${lang}`] : []),
  ];
}

export function browserWrapper(profileDir: string, screen: Screen, lang?: string | null): string {
  return `#!/bin/sh\nexec google-chrome ${chromeArgs(profileDir, screen, lang).map((a) => `'${a}'`).join(" ")} "$1"\n`;
}

/** The persistent Chrome profile under `home`: created 700 (owned by the pod user when uid is given),
 * with a killed Chrome's Singleton* lock files removed — otherwise the next Chrome sees the profile
 * "in use by another computer" or hands its URL to a process that no longer exists. */
export function prepareProfile(home: string, uid?: number, gid?: number): string {
  const h = path.resolve(home);
  const dir = path.join(h, ".podway", "remote-signin", "chrome-profile");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  if (uid != null) for (let d = dir; d.length > h.length; d = path.dirname(d)) chownSync(d, uid, gid ?? uid);
  for (const f of readdirSync(dir)) if (f.startsWith("Singleton")) rmSync(path.join(dir, f), { force: true });
  return dir;
}

export interface Locale {
  tz?: string | null;
  lang?: string | null;
}

export interface Proc {
  pid?: number;
  once(ev: "exit", cb: (code: number | null) => void): unknown;
}

export interface RemoteSigninDeps {
  /** Spawn as the pod user, in its OWN process group (so killGroup takes its children — Chrome is
   * a child of the CLI's BROWSER wrapper). */
  spawn: (cmd: string, args: string[], env?: Record<string, string>) => Proc;
  killGroup: (pid: number, signal: "SIGTERM" | "SIGKILL") => void;
  makeTmp: () => string;
  /** The persistent Chrome profile, ready for a new Chrome (prepareProfile). */
  profileDir: () => string;
  writeExec: (path: string, content: string) => void;
  rmrf: (path: string) => void;
  freeDisplay: () => number;
  waitForDisplay: (display: number) => Promise<boolean>;
  freePort: () => Promise<number>;
  waitForPort: (port: number) => Promise<boolean>;
  /** The Claude credential right now — success = it LANDED since start (reconnectLanded). */
  credential: () => { authed: boolean; expiresAt: number | null };
  log: (event: string, detail?: Record<string, unknown>) => void;
  setTimeout?: (fn: () => void, ms: number) => unknown;
  clearTimeout?: (t: unknown) => void;
  setInterval?: (fn: () => void, ms: number) => unknown;
  clearInterval?: (t: unknown) => void;
}

interface Running {
  port: number;
  pids: number[];
  /** The login's process group (Chrome is in it): asked to quit first, while its X screen still exists. */
  term: number[];
  tmp: string;
  timers: unknown[];
  ready: Promise<number>;
}

export class RemoteSignin {
  private cur: Running | null = null;
  private viewers = 0;
  private grace: unknown = null;
  /** Resolves once the previous session's processes are surely gone (its SIGKILL fired). */
  private settled: Promise<void> = Promise.resolve();
  private readonly st: (fn: () => void, ms: number) => unknown;
  private readonly ct: (t: unknown) => void;
  private readonly si: (fn: () => void, ms: number) => unknown;
  private readonly ci: (t: unknown) => void;

  constructor(private readonly d: RemoteSigninDeps) {
    this.st = d.setTimeout ?? ((fn, ms) => setTimeout(fn, ms));
    this.ct = d.clearTimeout ?? ((t) => clearTimeout(t as NodeJS.Timeout));
    this.si = d.setInterval ?? ((fn, ms) => setInterval(fn, ms));
    this.ci = d.clearInterval ?? ((t) => clearInterval(t as NodeJS.Timeout));
  }

  get running(): boolean {
    return this.cur != null;
  }

  /** Start (or join) the session; resolves with the loopback VNC port once it accepts connections. */
  start(w: number, h: number, s: number, locale: Locale = {}): Promise<number> {
    if (this.cur) return this.cur.ready;
    const screen = clampScreen(w, h, s);
    const tz = safeTimeZone(locale.tz);
    const lang = safeLang(locale.lang);
    const base = this.d.credential();
    const tmp = this.d.makeTmp();
    const run: Running = { port: 0, pids: [], term: [], tmp, timers: [], ready: Promise.resolve(0) };
    this.cur = run;
    const prev = this.settled;
    run.ready = (async () => {
      await prev; // one profile, one Chrome: the last session's must be gone first
      if (this.cur !== run) throw new Error("stopped");
      const display = this.d.freeDisplay();
      run.port = await this.d.freePort();
      const browser = `${tmp}/browser`;
      this.d.writeExec(browser, browserWrapper(this.d.profileDir(), screen, lang));
      const own = (p: Proc, what: string) => {
        if (p.pid) run.pids.push(p.pid);
        if (p.pid && what === "login") run.term.push(p.pid);
        p.once("exit", (code) => this.cur === run && this.stop(`${what}-exited`, code));
      };
      own(this.d.spawn("Xvfb", [`:${display}`, "-screen", "0", `${screen.width}x${screen.height}x24`, "-dpi", String(Math.round(96 * screen.scale)), "-nolisten", "tcp"]), "xvfb");
      if (!(await this.d.waitForDisplay(display))) throw new Error("virtual screen did not start");
      if (this.cur !== run) throw new Error("stopped");
      own(
        this.d.spawn("x11vnc", ["-display", `:${display}`, "-localhost", "-rfbport", String(run.port), "-forever", "-shared", "-nopw", "-quiet"]),
        "x11vnc",
      );
      own(this.d.spawn(claudeBinPath(), ["auth", "login"], { DISPLAY: `:${display}`, BROWSER: browser, ...(tz ? { TZ: tz } : {}) }), "login");
      run.timers.push(this.st(() => this.stop("timeout"), REMOTE_SIGNIN_TIMEOUT_MS));
      run.timers.push(
        this.si(() => {
          const c = this.d.credential();
          if (c.authed && (!base.authed || reconnectLanded(base.expiresAt, c.expiresAt))) this.stop("signed-in");
        }, POLL_MS),
      );
      if (!(await this.d.waitForPort(run.port)) || this.cur !== run) throw new Error("screen sharing did not start");
      this.d.log("remote_signin_started", { display, ...screen });
      return run.port;
    })();
    run.ready.catch((e: unknown) => {
      if (this.cur === run) this.stop("start-failed", e instanceof Error ? e.message : null);
    });
    return run.ready;
  }

  /** A viewer connected. */
  attach(): void {
    this.viewers++;
    if (this.grace != null) this.ct(this.grace);
    this.grace = null;
  }

  /** A viewer left; with none left, stop after the grace period. */
  detach(): void {
    this.viewers = Math.max(0, this.viewers - 1);
    if (this.viewers > 0 || !this.cur) return;
    if (this.grace != null) this.ct(this.grace);
    this.grace = this.st(() => {
      this.grace = null;
      if (this.viewers === 0) this.stop("closed");
    }, REMOTE_SIGNIN_GRACE_MS);
  }

  /** End the whole tree: SIGTERM the login (→ Chrome with it) first, so Chrome saves its cookies to the
   * persistent profile while its X screen is still up; SIGKILL everything (x11vnc, Xvfb, leftovers)
   * after a short grace. Removes only the wrapper's tmp dir — the profile stays. */
  stop(reason: string, detail?: unknown): void {
    const run = this.cur;
    if (!run) return;
    this.cur = null;
    for (const t of run.timers) {
      this.ct(t);
      this.ci(t);
    }
    const pids = [...run.pids].reverse();
    const kill = (sig: "SIGTERM" | "SIGKILL", which = pids) => {
      for (const pid of which) {
        try {
          this.d.killGroup(pid, sig);
        } catch {
          /* already gone */
        }
      }
    };
    kill("SIGTERM", run.term);
    this.settled = new Promise((r) => this.st(() => (kill("SIGKILL"), r()), REMOTE_SIGNIN_KILL_GRACE_MS));
    try {
      this.d.rmrf(run.tmp);
    } catch {
      /* best-effort */
    }
    this.d.log("remote_signin_stopped", { reason, ...(detail != null ? { detail } : {}) });
  }
}

/** Pipe a WebSocket (binary RFB frames) to a loopback TCP port. Either side closing closes both. */
export function bridgeWsToTcp(ws: WebSocket, port: number, connect: typeof net.connect = net.connect): net.Socket {
  const sock = connect({ host: "127.0.0.1", port });
  ws.on("message", (d: Buffer | ArrayBuffer | Buffer[]) => {
    sock.write(Array.isArray(d) ? Buffer.concat(d) : Buffer.from(d as ArrayBuffer));
  });
  sock.on("data", (b) => {
    if (ws.readyState === ws.OPEN) ws.send(b, { binary: true });
  });
  const end = () => {
    sock.destroy();
    if (ws.readyState === ws.OPEN || ws.readyState === ws.CONNECTING) ws.close();
  };
  sock.on("close", end);
  sock.on("error", end);
  ws.on("close", end);
  ws.on("error", end);
  return sock;
}

/** The real deps on a pod: processes run as the pod user (uid/gid), credential = Claude's file. */
export function systemRemoteSigninDeps(o: {
  uid?: number;
  gid?: number;
  env?: Record<string, string | undefined>;
  credPath: string;
  log: (event: string, detail?: Record<string, unknown>) => void;
}): RemoteSigninDeps {
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const poll = async (ok: () => boolean | Promise<boolean>, ms = 8_000) => {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(150)) if (await ok()) return true;
    return false;
  };
  return {
    spawn: (cmd, args, extra) => {
      // The CLI must sign in on the SUBSCRIPTION login, never an API key that happens to be in env.
      const env: Record<string, string | undefined> = { ...process.env, ...o.env, ...extra };
      delete env.ANTHROPIC_API_KEY;
      delete env.ANTHROPIC_AUTH_TOKEN;
      const p = nodeSpawn(cmd, args, { uid: o.uid, gid: o.gid, env, detached: true, stdio: "ignore", cwd: o.env?.HOME });
      p.on("error", () => p.emit("exit", null)); // a missing binary ends the session, never crashes
      return p;
    },
    killGroup: (pid, sig) => process.kill(-pid, sig),
    makeTmp: () => {
      // Xvfb (as the pod user) needs the shared X socket dir; root creates it if the image didn't.
      try {
        mkdirSync("/tmp/.X11-unix", { recursive: true });
        chmodSync("/tmp/.X11-unix", 0o1777);
      } catch {
        /* not root (tests/dev) — Xvfb reports it */
      }
      const dir = mkdtempSync("/tmp/podway-signin-");
      if (o.uid != null) chownSync(dir, o.uid, o.gid ?? o.uid);
      return dir;
    },
    writeExec: (path, content) => {
      writeFileSync(path, content, { mode: 0o755 });
      if (o.uid != null) chownSync(path, o.uid, o.gid ?? o.uid);
    },
    profileDir: () => prepareProfile(o.env?.HOME ?? process.env.HOME ?? "/home/dev", o.uid, o.gid),
    rmrf: (p) => rmSync(p, { recursive: true, force: true }),
    freeDisplay: () => {
      for (let n = 90; n < 200; n++) if (!existsSync(`/tmp/.X${n}-lock`) && !existsSync(`/tmp/.X11-unix/X${n}`)) return n;
      throw new Error("no free display");
    },
    waitForDisplay: (n) => poll(() => existsSync(`/tmp/.X11-unix/X${n}`)),
    freePort: () =>
      new Promise((resolve, reject) => {
        const s = net.createServer();
        s.once("error", reject);
        s.listen(0, "127.0.0.1", () => {
          const port = (s.address() as net.AddressInfo).port;
          s.close(() => resolve(port));
        });
      }),
    waitForPort: (port) =>
      poll(
        () =>
          new Promise<boolean>((r) => {
            const c = net.connect({ host: "127.0.0.1", port });
            c.once("connect", () => (c.destroy(), r(true)));
            c.once("error", () => r(false));
          }),
      ),
    credential: () => credentialState("claude-code", o.credPath),
    log: o.log,
  };
}
