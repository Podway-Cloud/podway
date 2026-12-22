import { describe, it, expect, afterEach } from "vitest";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import http, { type Server } from "node:http";

const run = promisify(execFile);
const DOCTOR = new URL("../pod-base/podway-doctor", import.meta.url).pathname;

// doctor-gaps (2026-11-05): cases where doctor said "no problems found" on a broken pod.
let servers: Server[] = [];
afterEach(async () => {
  await Promise.all(servers.map((s) => new Promise((r) => s.close(r))));
  servers = [];
});

async function healthz(body: unknown): Promise<string> {
  const server = http.createServer((req, res) => {
    if (req.url === "/healthz") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(body));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const a = server.address();
  return `http://127.0.0.1:${typeof a === "object" && a ? a.port : 0}`;
}

async function doctor(agentUrl: string, env: Record<string, string> = {}): Promise<{ issues: any[] }> {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "podway-gaps-"));
  const spec = path.join(home, "pod-spec.json");
  await fs.writeFile(spec, JSON.stringify({ agents: [] }));
  const { stdout } = await run("bash", [DOCTOR, "--json"], {
    env: { ...process.env, PODWAY_HOME: home, PODWAY_SPEC: spec, PODWAY_AGENT_URL: agentUrl, PODWAY_SESSION: `gaps-${Date.now()}`, ...env },
    timeout: 30_000,
  });
  return JSON.parse(stdout);
}

describe("podway doctor: gaps", () => {
  it("an agent nobody connected (healthz connected:false) is no finding; the same missing window otherwise is", async () => {
    const session = `gaps-win-${Date.now()}`;
    await run("tmux", ["new-session", "-d", "-s", session, "echo PODWAY-AGENT-EXITED; sleep 60"]);
    try {
      const spec = path.join(await fs.mkdtemp(path.join(os.tmpdir(), "podway-spec-")), "spec.json");
      await fs.writeFile(spec, JSON.stringify({ agents: ["claude-code", "codex"] }));
      const ids = async (connected?: boolean) =>
        (await doctor(await healthz({ agents: ["claude-code", "codex"].map((id) => ({ id, connected })) }), { PODWAY_SPEC: spec, PODWAY_SESSION: session })).issues
          .map((i) => i.id)
          .filter((i) => /^agent-/.test(i));
      expect(await ids(false)).toEqual([]);
      expect(await ids(true)).toEqual(["agent-dead:claude-code", "agent-not-running:codex"]);
      expect(await ids(undefined)).toEqual(["agent-dead:claude-code", "agent-not-running:codex"]); // an older pod-agent
    } finally {
      await run("tmux", ["kill-session", "-t", session]).catch(() => undefined);
    }
  });

  it("a pod-agent that does not answer is a CRITICAL finding, not 'no problems found'", async () => {
    const r = await doctor("http://127.0.0.1:9"); // nothing listens on the discard port
    const i = r.issues.find((x) => x.id === "pod-agent-unreachable");
    expect(i?.severity).toBe("critical");
  });

  it("a healthy pod-agent is not reported", async () => {
    const r = await doctor(await healthz({ agents: [], issues: [] }));
    expect(r.issues.some((x) => x.id === "pod-agent-unreachable")).toBe(false);
  });

  it("a crash-loop finding shows the exit code and last log lines in the CLI detail, not the cockpit text", async () => {
    const r = await doctor(
      await healthz({
        agents: [],
        issues: [{ id: "repair-gave-up:startup:afisha-ops", severity: "critical", title: "'afisha-ops' keeps failing to start", detail: "It kept failing.", evidence: "exit code: 1\nError: boom" }],
      }),
    );
    const i = r.issues.find((x) => x.id === "repair-gave-up:startup:afisha-ops");
    expect(i?.detail).toContain("Evidence: exit code: 1 ⏎ Error: boom");
    expect(i?.ownerDetail).toBe("It kept failing.");
  });

  it("--fix does NOT restart an agent's backed-off startup job, so it can't report a fake 'fixed'", async () => {
    // crypto sail club, 2026-11-15: t01-shadow exits at once. doctor --fix restarted it, saw it up for a
    // moment, and said "'t01-shadow' was recovered" — seconds before it died again. Now an agent job is
    // the agent's to fix (it gets one pod message); doctor only reports it.
    let posted = 0;
    let gaveUp = ["startup:t01-shadow"];
    const server = http.createServer((req, res) => {
      if (req.url === "/startup" && req.method === "POST") {
        posted++;
        gaveUp = []; // the restart "works" for a moment — exactly what produced the fake fix
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end("{}");
        return;
      }
      if (req.url === "/healthz") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            agents: [],
            repairGaveUp: gaveUp,
            issues: gaveUp.map((t) => ({ id: `repair-gave-up:${t}`, severity: "critical", title: "'t01-shadow' keeps failing to start", detail: "x" })),
          }),
        );
        return;
      }
      res.writeHead(404);
      res.end();
    });
    servers.push(server);
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const a = server.address();
    const url = `http://127.0.0.1:${typeof a === "object" && a ? a.port : 0}`;
    const home = await fs.mkdtemp(path.join(os.tmpdir(), "podway-gaps-"));
    const spec = path.join(home, "pod-spec.json");
    await fs.writeFile(spec, JSON.stringify({ agents: [] }));
    const { stdout } = await run("bash", [DOCTOR, "--fix", "--json"], {
      env: { ...process.env, PODWAY_HOME: home, PODWAY_SPEC: spec, PODWAY_AGENT_URL: url, PODWAY_SESSION: `gaps-${Date.now()}` },
      timeout: 60_000,
    });
    const r = JSON.parse(stdout) as { issues: { id: string; fixed: boolean }[] };
    expect(posted).toBe(0);
    expect(r.issues.some((x) => x.id.endsWith("-recovered"))).toBe(false);
    expect(r.issues.find((x) => x.id === "repair-gave-up:startup:t01-shadow")?.fixed).toBe(false);
  });

  it("checks the system disk `/` too, not only /home/dev", async () => {
    // DISK_WARN_PCT=101 makes any disk "low", so this needs no full disk.
    const r = await doctor(await healthz({ agents: [], issues: [] }), { DISK_WARN_PCT: "101" });
    expect(r.issues.some((x) => x.id === "root-disk-low")).toBe(true);
  });
});

describe("podway doctor: ~/.podway ownership (emailprices.com, 2026-11-23)", () => {
  // We cannot make a root-owned file in a test, so PODWAY_UID names a uid nothing here has: every entry under
  // ~/.podway then reads as "not the pod user's", exactly like a root-owned ~/.podway/jobs on a real pod.
  async function setup() {
    const home = await fs.mkdtemp(path.join(os.tmpdir(), "podway-own-"));
    const spec = path.join(home, "pod-spec.json");
    await fs.writeFile(spec, JSON.stringify({ agents: [] }));
    await fs.mkdir(path.join(home, ".podway", "jobs", "runs"), { recursive: true });
    let posted = 0;
    const server = http.createServer((req, res) => {
      if (req.url === "/podway-ownership" && req.method === "POST") {
        posted++;
        // Stand-in for the root chown: the offending entries are gone, so doctor's re-probe comes back clean.
        void fs.rm(path.join(home, ".podway"), { recursive: true, force: true }).then(() => res.end("{}"));
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ agents: [], issues: [] }));
    });
    servers.push(server);
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const a = server.address();
    const env = { ...process.env, PODWAY_HOME: home, PODWAY_SPEC: spec, PODWAY_AGENT_URL: `http://127.0.0.1:${typeof a === "object" && a ? a.port : 0}`, PODWAY_SESSION: `own-${Date.now()}`, PODWAY_UID: "4242", PODWAY_GID: "4242" };
    const doc = async (...args: string[]) => JSON.parse((await run("bash", [DOCTOR, "--json", ...args], { env, timeout: 30_000 })).stdout);
    return { doc, posted: () => posted };
  }

  it("reports files under ~/.podway that the pod user does not own", async () => {
    const { doc, posted } = await setup();
    const i = (await doc()).issues.find((x: any) => x.id === "podway-dir-not-owned");
    expect(i?.fixed).toBe(false);
    expect(posted()).toBe(0); // no --fix, no repair
  });

  it("--fix asks the pod-agent to hand them back, and re-probes before saying fixed", async () => {
    const { doc, posted } = await setup();
    const i = (await doc("--fix")).issues.find((x: any) => x.id === "podway-dir-not-owned");
    expect(posted()).toBe(1);
    expect(i?.fixed).toBe(true);
  });
});

describe("podway doctor: Codex standalone", () => {
  // podway ops, 2026-11-24: Codex added to a live pod has no ~/.codex/packages/standalone until a restart.
  async function codexPod() {
    const home = await fs.mkdtemp(path.join(os.tmpdir(), "podway-codex-sa-"));
    const staging = path.join(home, "opt/standalone");
    await fs.mkdir(path.join(staging, "releases/0.1.0"), { recursive: true });
    await fs.writeFile(path.join(staging, "releases/0.1.0/codex"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    await fs.symlink(path.join(staging, "releases/0.1.0"), path.join(staging, "current")); // absolute, like the installer
    await fs.mkdir(path.join(home, ".codex/packages/standalone"), { recursive: true }); // exists, empty
    await fs.writeFile(path.join(home, ".codex/auth.json"), "{}");
    const spec = path.join(home, "pod-spec.json");
    await fs.writeFile(spec, JSON.stringify({ agents: ["codex"] }));
    const doc = async (...flags: string[]) =>
      JSON.parse(
        (
          await run("bash", [DOCTOR, "--json", ...flags], {
            env: { ...process.env, PODWAY_HOME: home, PODWAY_SPEC: spec, PODWAY_AGENT_URL: await healthz({ agents: [], issues: [] }), PODWAY_SESSION: `sa-${Date.now()}`, CODEX_SA_STAGING: staging, CODEX_SA_DEST: path.join(home, ".codex/packages/standalone") },
            timeout: 30_000,
          })
        ).stdout,
      ) as { issues: any[] };
    return { home, doc };
  }

  it("--fix seeds the copy INTO the existing dir with a relative current, never nested", async () => {
    const { home, doc } = await codexPod();
    await doc("--fix");
    const dest = path.join(home, ".codex/packages/standalone");
    expect(await fs.readlink(path.join(dest, "current"))).toBe("releases/0.1.0");
    await fs.access(path.join(dest, "current/codex"), fs.constants.X_OK);
    await expect(fs.access(path.join(dest, "standalone"))).rejects.toThrow();
  }, 30_000); // runs the real doctor script with copies; slow on a loaded CI box (timed out at 5 s, #771)
});
