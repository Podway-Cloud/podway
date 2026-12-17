import { describe, it, expect, afterEach, vi } from "vitest";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";

// podway kill / rm / undo / trash (owner, 2026-11-12) and the bash-guard hook that steers habits to them.
const cli = new URL("../pod-base/podway", import.meta.url).pathname;
const guard = new URL("../pod-base/hooks/bash-guard.py", import.meta.url).pathname;

function home(): string {
  const h = fs.mkdtempSync(path.join(os.tmpdir(), "pkr-"));
  fs.mkdirSync(path.join(h, "work"), { recursive: true });
  return h;
}
function run(h: string, args: string[], extra: NodeJS.ProcessEnv = {}): { out: string; code: number } {
  try {
    return { out: execFileSync("bash", [cli, ...args], { env: { ...process.env, HOME: h, PODWAY_TRASH: path.join(h, ".podway/trash"), ...extra }, encoding: "utf8", cwd: path.join(h, "work"), stdio: ["ignore", "pipe", "pipe"] }), code: 0 };
  } catch (e) {
    const err = e as { stdout?: string; stderr?: string; status?: number };
    return { out: `${err.stdout ?? ""}${err.stderr ?? ""}`, code: err.status ?? 1 };
  }
}
const kids: ChildProcess[] = [];
afterEach(() => kids.splice(0).forEach((k) => { try { k.kill("SIGKILL"); } catch { /* gone */ } }));
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const sleeper = (tag: string, ignoreTerm = false) => {
  const k = spawn("bash", ["-c", `${ignoreTerm ? "trap '' TERM; " : ""}exec -a ${tag} sleep 300`], { stdio: "ignore" });
  kids.push(k);
  return k;
};
// Conditions, not sleeps (a loaded CI box missed every fixed 300-400 ms wait here, 2026-11-12..16):
/** The sleeper has exec'd under its tag, so a by-name kill can see it. */
const execd = (k: ChildProcess, tag: string) =>
  vi.waitFor(() => expect(fs.readFileSync(`/proc/${k.pid}/cmdline`, "utf8")).toContain(tag), { timeout: 10_000, interval: 20 });
/** The child has EXITED and been reaped (until node reaps it, a killed child is a zombie that kill -0 still sees). */
const exited = (k: ChildProcess) =>
  new Promise<void>((r) => (k.exitCode !== null || k.signalCode !== null ? r() : k.once("exit", () => r())));

describe("podway kill", { timeout: 30_000 }, () => { // spawns real processes + the bash CLI; 5 s flaked under CI load
  it("stops a listener by :PORT and confirms the port is free", async () => {
    // The child picks a free port itself and prints it once it is LISTENING. The old test guessed `port + 1`
    // (could be taken) and slept 400 ms for the listen (not enough under load: "nothing to stop", code 2).
    const child = spawn(process.execPath, ["-e", `const s=require("net").createServer().listen(0,"127.0.0.1",()=>console.log(s.address().port))`], { stdio: ["ignore", "pipe", "ignore"] });
    kids.push(child);
    const port = await new Promise<number>((r) => child.stdout!.once("data", (d) => r(Number(String(d).trim()))));
    const r = run(home(), ["kill", `:${port}`]);
    expect(r.code).toBe(0);
    expect(r.out).toContain(`port ${port} is free`);
  });

  it("a PID that is not running gets a clear message, not a shell crash", () => {
    const r = run(home(), ["kill", "999999"]);
    expect(r.code).toBe(2);
    expect(r.out).toContain("no running process with pid 999999");
    expect(r.out).not.toMatch(/unbound variable/);
  });

  it("stops by PID, escalates TERM → KILL, and lists several name matches instead of guessing", async () => {
    const tag = `pkrsleep${Date.now()}`;
    const a = sleeper(tag, true);
    const killedBy = new Promise((r) => a.once("exit", (_c, sig) => r(sig)));
    await execd(a, tag);
    const r = run(home(), ["kill", String(a.pid), "--wait", "1"]);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/sending KILL/);
    expect(await killedBy).toBe("SIGKILL");
    const b1 = sleeper(tag), b2 = sleeper(tag);
    await execd(b1, tag);
    await execd(b2, tag);
    const many = run(home(), ["kill", tag]);
    expect(many.code).toBe(3);
    expect(many.out).toMatch(/matches 2 processes/);
    expect(run(home(), ["kill", tag, "--all"]).code).toBe(0);
  }, 30_000); // TERM→KILL waits up to 1 s per process; a busy CI box needs more than the 5 s default

  it("never matches its own caller, and reports nothing for an unknown name", () => {
    const r = run(home(), ["kill", "no-such-process-zz"]);
    expect(r.code).toBe(2);
    expect(r.out).toMatch(/nothing to stop/);
  });

  it("sends a supervised startup process to the supervisor instead of killing it", async () => {
    const h = home();
    const tag = `pkrsup${Date.now()}`;
    const s = sleeper(tag);
    await execd(s, tag);
    fs.mkdirSync(path.join(h, ".podway/startup"), { recursive: true });
    fs.writeFileSync(path.join(h, ".podway/startup/web.pid"), String(s.pid));
    fs.writeFileSync(path.join(h, ".podway/startup.json"), JSON.stringify({ commands: [{ slug: "web", command: "x" }] }));
    const r = run(h, ["kill", String(s.pid)]);
    expect(r.code).toBe(3);
    expect(r.out).toMatch(/startup entry 'web'.*podway startup restart web/);
    expect(alive(s.pid!)).toBe(true);
  });

  // 2026-12-17: an app (a startup entry) launched a `claude -p` shift; that agent's pytest was refused as the
  // app's. Below an agent CLI the process is the agent's own work, not the supervised app.
  it("kills an agent's process even when a startup entry launched the agent", async () => {
    const h = home();
    const tag = `pkragent${Date.now()}`;
    fs.writeFileSync(path.join(h, "shift.sh"), `bash -c "exec -a ${tag} sleep 300" & wait\n`);
    // startup entry (pidfile) → "claude …" → bash → the agent's process
    const app = spawn("bash", ["-c", `(exec -a claude bash ${path.join(h, "shift.sh")}) & wait`], { stdio: "ignore", detached: true });
    const tree = () => { try { process.kill(-app.pid!, "SIGKILL"); } catch { /* gone */ } };
    try {
      let pid = 0;
      await vi.waitFor(() => {
        pid = Number(execFileSync("pgrep", ["-x", "-f", `${tag} 300`], { encoding: "utf8" }).trim());
        expect(pid).toBeGreaterThan(0);
      }, { timeout: 10_000, interval: 20 });
      fs.mkdirSync(path.join(h, ".podway/startup"), { recursive: true });
      fs.writeFileSync(path.join(h, ".podway/startup/app.pid"), String(app.pid));
      fs.writeFileSync(path.join(h, ".podway/startup.json"), JSON.stringify({ commands: [{ slug: "app", command: "x" }] }));
      const r = run(h, ["kill", String(pid)]);
      expect(r.out).not.toMatch(/startup entry/);
      expect(r.code).toBe(0);
      expect(alive(app.pid!)).toBe(true); // the app itself is untouched
    } finally { tree(); }
  }, 20_000);

  // crypto sail club, 2026-11-14: after `podway startup remove` the pidfile stayed, so kill refused and --stop failed.
  it("kills a process whose startup entry was removed (its pidfile is a leftover)", async () => {
    const h = home();
    const tag = `pkrgone${Date.now()}`;
    const s = sleeper(tag);
    await execd(s, tag);
    fs.mkdirSync(path.join(h, ".podway/startup"), { recursive: true });
    fs.writeFileSync(path.join(h, ".podway/startup/q01c.pid"), String(s.pid));
    fs.writeFileSync(path.join(h, ".podway/startup.json"), JSON.stringify({ commands: [] }));
    const r = run(h, ["kill", String(s.pid)]);
    expect(r.code).toBe(0);
    await exited(s);
    expect(alive(s.pid!)).toBe(false);
  }, 20_000); // the CLI's ps/kill loop takes ~5 s on a busy CI runner (flaked at 5.3 s, 2026-11-16)
});

describe("podway rm / undo / trash", () => {
  it("moves files to the trash and undo puts them back", () => {
    const h = home();
    fs.mkdirSync(path.join(h, "work/a/b"), { recursive: true });
    fs.writeFileSync(path.join(h, "work/a/b/f"), "hi");
    fs.writeFileSync(path.join(h, "work/g"), "x");
    const r = run(h, ["rm", "a", "g"]);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/moved 2 item\(s\).*podway undo/);
    expect(fs.existsSync(path.join(h, "work/a"))).toBe(false);
    expect(run(h, ["trash"]).out).toMatch(/work\/a \(\+1 more\)/);
    expect(run(h, ["undo"]).out).toMatch(/restored 2/);
    expect(fs.readFileSync(path.join(h, "work/a/b/f"), "utf8")).toBe("hi");
  });

  it("refuses home, ~/work, agent state and paths outside $HOME", () => {
    const h = home();
    fs.mkdirSync(path.join(h, ".claude"), { recursive: true });
    for (const p of [h, path.join(h, "work"), path.join(h, ".claude"), "/etc/hosts"]) {
      const r = run(h, ["rm", p]);
      expect(r.code, p).not.toBe(0);
      expect(r.out, p).toMatch(/refusing/);
    }
  });

  it("moves a symlink itself, never what it points to", () => {
    const h = home();
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "pkr-out-"));
    fs.writeFileSync(path.join(outside, "keep"), "k");
    fs.symlinkSync(outside, path.join(h, "work/link"));
    expect(run(h, ["rm", "link"]).code).toBe(0);
    expect(fs.existsSync(path.join(outside, "keep"))).toBe(true);
  });

  it("keeps the trash under its cap (oldest first) and refuses a single delete bigger than the cap", () => {
    const h = home();
    fs.writeFileSync(path.join(h, "work/one"), "a".repeat(40_000));
    expect(run(h, ["rm", "one"], { PODWAY_TRASH_CAP_KB: "100" }).code).toBe(0);
    fs.writeFileSync(path.join(h, "work/two"), "b".repeat(80_000));
    expect(run(h, ["rm", "two"], { PODWAY_TRASH_CAP_KB: "100" }).code).toBe(0);
    const left = fs.readdirSync(path.join(h, ".podway/trash"));
    expect(left).toHaveLength(1); // the older entry went to make room
    fs.writeFileSync(path.join(h, "work/big"), "c".repeat(200_000));
    const r = run(h, ["rm", "big"], { PODWAY_TRASH_CAP_KB: "100" });
    expect(r.code).not.toBe(0);
    expect(r.out).toMatch(/--permanent/);
  });

  it("purges trash entries older than 7 days", () => {
    const h = home();
    const old = path.join(h, ".podway/trash/20200101-000000-1");
    fs.mkdirSync(path.join(old, "files"), { recursive: true });
    fs.writeFileSync(path.join(old, "manifest"), "/x\n");
    const t = new Date(Date.now() - 9 * 86400_000);
    fs.utimesSync(old, t, t);
    fs.writeFileSync(path.join(h, "work/f"), "x");
    run(h, ["rm", "f"]);
    expect(fs.existsSync(old)).toBe(false);
  });
});

describe("bash-guard hook (Claude PreToolUse)", () => {
  const decide = (cmd: string, have = "True") =>
    execFileSync("python3", ["-c", `import importlib.util,sys;s=importlib.util.spec_from_file_location("g",sys.argv[1]);g=importlib.util.module_from_spec(s);s.loader.exec_module(g);print(g.decide(sys.argv[2],"/home/dev",lambda x:${have}) or "ALLOW")`, guard, cmd], { encoding: "utf8" }).trim();
  it("denies recursive rm under $HOME (also in compound commands) and pkill -f / killall", () => {
    expect(decide("cd /home/dev/.cache/s; rm -rf pw2/*; python3 r.py")).toMatch(/podway rm/);
    expect(decide("rm -r -f dist")).toMatch(/podway rm/);
    expect(decide("pkill -f next")).toMatch(/podway kill/);
    expect(decide("killall node")).toMatch(/podway kill/);
  });
  it("allows single-file rm, /tmp scratch, kill <pid>, git rm and look-alikes", () => {
    for (const c of ["rm file.txt", "rm -rf /tmp/x", "kill 1234", "pkill node", "git rm -r --cached x", "echo rm -rf x"]) expect(decide(c), c).toBe("ALLOW");
  });
  it("fails open when this pod's podway lacks the commands", () => {
    expect(decide("rm -rf dist", "False")).toBe("ALLOW");
  });
  it("emits a PreToolUse deny on stdin JSON", () => {
    const out = execFileSync("python3", [guard], { input: JSON.stringify({ tool_name: "Bash", tool_input: { command: "pkill -f x" } }), encoding: "utf8", env: { ...process.env, PATH: `${path.dirname(cli)}:${process.env.PATH}` } });
    expect(JSON.parse(out).hookSpecificOutput.permissionDecision).toBe("deny");
  });
});
