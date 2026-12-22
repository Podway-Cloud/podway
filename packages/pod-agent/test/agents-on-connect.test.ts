import { afterEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { WebSocket } from "ws";
import { agentGone, capturePaneShell } from "@podway/shared/pane";
import { agentConnected, agentsOnConnect, notConnectedCommand, windowCommandForAgent, type CodexLogin } from "../src/boot.js";
import { AgentServer, SIGNIN_IDLE_MS, SIGNIN_INPUT_GRACE_MS } from "../src/server.js";

// Owner, 2026-12-22: "Start Claude only when a user clicks Connect … same with codex". 118 of 120 pods on one
// server had no connected agent, and each ran a signed-out Claude.

const dirs = () => mkdtempSync(path.join(os.tmpdir(), "onconnect-"));
const VALID = JSON.stringify({ claudeAiOauth: { accessToken: "a", refreshToken: "r", refreshTokenExpiresAt: 9_999_999_999_999 } });
const EXPIRED = JSON.stringify({ claudeAiOauth: { accessToken: "a", refreshToken: "r", refreshTokenExpiresAt: 1000 } });

describe("which agents start at boot", () => {
  const cmd = (agent: string, auth: "subscription" | "api-key" | "setup-token", creds: string | null, onConnect = true) => {
    const credsPath = path.join(dirs(), "creds.json");
    if (creds !== null) writeFileSync(credsPath, creds);
    return windowCommandForAgent(agent, "bypassPermissions", auth, { onConnect, credsPath });
  };
  const runsAgent = (c: string) => /\/usr\/(local\/)?bin\/(claude|codex)/.test(c);

  it("signed out → a plain shell with one line, no Claude and no Codex", () => {
    for (const agent of ["claude-code", "codex"]) {
      const c = cmd(agent, "subscription", null);
      expect(runsAgent(c), agent).toBe(false);
      expect(c).toContain("is not connected");
      execFileSync("bash", ["-n", "-c", c]);
    }
    expect(runsAgent(cmd("codex", "setup-token", null))).toBe(false); // a setup-token is Claude's login only
  });

  it("signed in, expired, API key, setup-token → the agent, as before", () => {
    expect(runsAgent(cmd("claude-code", "subscription", VALID))).toBe(true);
    expect(runsAgent(cmd("claude-code", "subscription", EXPIRED))).toBe(true);
    expect(runsAgent(cmd("codex", "subscription", "{}"))).toBe(true);
    expect(runsAgent(cmd("claude-code", "api-key", null))).toBe(true);
    expect(runsAgent(cmd("codex", "api-key", null))).toBe(true);
    expect(runsAgent(cmd("claude-code", "setup-token", null))).toBe(true);
    expect(agentConnected("claude-code", "subscription", "/nonexistent")).toBe(false);
  });

  it("the switch brings back the login at boot", () => {
    expect(runsAgent(cmd("claude-code", "subscription", null, false))).toBe(true);
    expect(agentsOnConnect({}, {})).toBe(true);
    expect(agentsOnConnect({}, { PODWAY_AGENTS_ON_CONNECT: "0" })).toBe(false);
    expect(agentsOnConnect({ agentsOnConnect: false }, {})).toBe(false);
  });
});

const servers: AgentServer[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close();
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(f: () => Promise<T | undefined | false | null> | T | undefined | false | null, what: string, ms = 10_000): Promise<T> {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) {
    const v = await f();
    if (v) return v;
  }
  throw new Error(`timed out: ${what}`);
}

/** A pod whose agent CLI is a script: the login menu, the link, the paste prompt, then the credentials file. */
async function pod(o: { agent?: string; creds?: string; onConnect?: boolean } = {}) {
  const agent = o.agent ?? "claude-code";
  const dir = dirs();
  const credsPath = path.join(dir, "creds.json");
  if (o.creds) writeFileSync(credsPath, o.creds);
  const starts = path.join(dir, "starts");
  const fake = path.join(dir, "fake-cli");
  const url =
    agent === "codex"
      ? "https://auth.openai.com/oauth/authorize?code_challenge=x$N&state=y"
      : "https://claude.ai/oauth/authorize?" + "A".repeat(43) + "$N";
  writeFileSync(
    fake,
    `#!/bin/bash\necho start >> ${starts}; N=$((10 + $(wc -l < ${starts})))\n` +
      (agent === "codex" ? "" : `echo "Select login method:"; echo "❯ 1. Claude account"; read -r _ || exit; clear\n`) +
      `echo "${url}"; echo "Paste code here if prompted >"; read -r code || exit; echo '${VALID}' > ${credsPath}; echo "Login successful"; sleep 600\n`,
  );
  chmodSync(fake, 0o755);
  const sessionName = `onconn_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
  const onConnect = o.onConnect ?? true;
  const command = (a: string, _k?: CodexLogin, login?: boolean) =>
    !onConnect || login || agentConnected(a, "subscription", credsPath) ? `bash --norc -c '${fake}; exec bash --norc'` : notConnectedCommand(a);
  const server = new AgentServer({
    sessionName,
    bootCommand: command(agent),
    host: "127.0.0.1",
    port: 0,
    tickMs: 1_000, // faster, and the menu watchdog answers the login menu beside its driver
    exitForRestart: () => {},
    declaredAgents: [agent],
    credential: { agent, path: credsPath },
    agentCommandFor: command,
    onConnect: () => onConnect,
    ...(agent === "codex" ? {} : { greeter: { rcTitle: "t", agentAuth: "subscription", greetedMarkerPath: path.join(dir, "greeted") } }),
  });
  servers.push(server);
  const { port } = await server.listen();
  const base = `http://127.0.0.1:${port}`;
  return {
    server,
    base,
    credsPath,
    sessionName,
    starts: () => (existsSync(starts) ? readFileSync(starts, "utf8").trim().split("\n").length : 0),
    pane: () => execFileSync("tmux", ["capture-pane", "-p", "-t", `${sessionName}:0`], { encoding: "utf8" }),
    type: (text: string) => execFileSync("tmux", ["send-keys", "-t", `${sessionName}:0`, text, "Enter"]),
    health: async () => (await (await fetch(`${base}/healthz`)).json()) as {
      ready: boolean; repairs: unknown[]; repairGaveUp: unknown[]; issues: { id: string }[];
      agents: { id: string; authUrl: string | null; connected?: boolean; exited: boolean; needsReauth: boolean; authState: { state: string; reason?: string } }[];
    },
    post: async (p: string, body: unknown) => {
      const r = await fetch(base + p, { method: "POST", body: JSON.stringify(body) });
      return { status: r.status, body: (await r.json()) as Record<string, unknown> };
    },
    /** One idle check, as if `ms` had passed. */
    later: (ms: number) => (server as unknown as { tendSignins(now: number): Promise<void> }).tendSignins(Date.now() + ms),
  };
}

for (const agent of ["claude-code", "codex"]) {
  describe(`${agent}: starts only when asked`, () => {
    it("nothing starts it, restarts it, reports it, or types into its shell", async () => {
      const p = await pod({ agent });
      await until(() => p.pane().includes("is not connected"), "the plain shell");
      // Everything a watchdog looks for in an agent's screen, printed by the owner in his own shell.
      p.type("printf '%s\\n' 'PODWAY-AGENT-EXITED' 'Login expired' 'Select login method' 'prompt is too long' 'Press Enter to continue'");
      await until(() => p.pane().includes("\nLogin expired"), "the bait on screen");
      await sleep(300); // the shell prompt is back
      const before = p.pane();
      await sleep(6_000); // every watchdog has judged it several times
      expect(p.pane()).toBe(before); // not one key typed
      expect(p.starts()).toBe(0);
      const h = await p.health();
      expect(h.ready).toBe(true);
      expect(h.repairs).toEqual([]);
      expect(h.repairGaveUp).toEqual([]);
      expect(h.issues.filter((i) => i.id.includes(agent))).toEqual([]);
      expect(h.agents[0]).toMatchObject({ connected: false, authUrl: null, authState: { state: "needs-login", reason: "never" } });
      // The same without a menu on screen, which hides the sign-out check; and the 30 s probe, now.
      p.type("clear; printf '%s\\n' 'PODWAY-AGENT-EXITED' 'Login expired'");
      await sleep(3_500);
      await (p.server as unknown as { healthProbes(): Promise<void> }).healthProbes();
      expect((await p.health()).agents[0]).toMatchObject({ exited: false, needsReauth: false });
      // The control plane reads the same shell as "no agent": pod messages and handoffs are not typed there.
      const seen = execFileSync("bash", ["-c", capturePaneShell("0").replaceAll("main:", `${p.sessionName}:`)], { encoding: "utf8" });
      expect(agentGone(seen.replace(p.pane(), ""))).toBe(true);
    }, 30_000);

    it("`exit` in the plain shell opens a new one: the session survives", async () => {
      const p = await pod({ agent });
      await until(() => p.pane().includes("is not connected"), "the plain shell");
      p.type("exit");
      await until(() => p.pane().split("is not connected").length > 2, "a second shell");
      expect((await p.health()).ready).toBe(true);
    });

    it("Connect starts the login and shows its link; the code signs in", async () => {
      const p = await pod({ agent });
      expect((await p.post("/agent/relogin", { agent })).body).toMatchObject({ ok: true, agent });
      const link = await until(async () => (await p.health()).agents[0].authUrl, "the link");
      expect(link).toMatch(/oauth\/authorize/);
      expect(p.starts()).toBe(1);
      if (agent === "codex") return; // its code goes to 127.0.0.1:1455, not to the window
      expect((await p.post("/agent/input", { agent, text: "a-code" })).status).toBe(200);
      await until(async () => (await p.health()).agents[0].authState.state === "signed-in", "signed in");
      expect((await p.health()).agents[0].connected).toBe(true);
    }, 30_000);

    it("a second ask while it starts joins the first; a new link is a new login", async () => {
      const p = await pod({ agent });
      await Promise.all([p.post("/agent/relogin", { agent }), p.post("/agent/relogin", { agent })]);
      const first = await until(async () => (await p.health()).agents[0].authUrl, "the link");
      expect(p.starts()).toBe(1);
      await p.post("/agent/relogin", { agent });
      await until(async () => { const v = (await p.health()).agents[0].authUrl; return v && v !== first; }, "a new link");
      expect(p.starts()).toBe(2);
    }, 30_000);

    it("a login nobody finishes ends with its link, never while a code is on its way", async () => {
      const p = await pod({ agent });
      await p.post("/agent/relogin", { agent });
      await until(async () => (await p.health()).agents[0].authUrl, "the link");
      await p.later(SIGNIN_IDLE_MS - 5_000);
      expect((await p.health()).agents[0].authUrl).not.toBeNull(); // the link still works: keep it
      // A code arrives at minute 15 (simulated: the input is stamped inside the grace of the check).
      const signins = (p.server as unknown as { signins: Map<string, { inputAt: number }> }).signins;
      signins.get(agent)!.inputAt = Date.now() + SIGNIN_IDLE_MS;
      await p.later(SIGNIN_IDLE_MS + SIGNIN_INPUT_GRACE_MS - 5_000);
      expect((await p.health()).agents[0].authUrl).not.toBeNull();
      signins.get(agent)!.inputAt = 0;
      await p.later(SIGNIN_IDLE_MS + 5_000);
      await until(() => p.pane().includes("is not connected"), "the plain shell again");
      expect((await p.health()).agents[0]).toMatchObject({ connected: false, authUrl: null, authState: { reason: "never" } });
      if (agent === "codex") return;
      // A code for the dead link is refused, not typed into the shell.
      const r = await p.post("/agent/input", { agent, text: "touch /tmp/never" });
      expect(r).toMatchObject({ status: 409, body: { error: expect.stringContaining("expired") } });
      expect(p.pane()).not.toContain("touch");
    }, 30_000);
  });
}

describe("other ways in", () => {
  it("/agent/restart (podway-agent-restart, an older control plane's fallback) also starts the login", async () => {
    const p = await pod();
    await until(() => p.pane().includes("is not connected"), "the plain shell");
    expect((await p.post("/agent/restart", { agent: "claude-code" })).body).toMatchObject({ ok: true });
    await until(async () => (await p.health()).agents[0].authUrl, "the link");
  }, 30_000);

  it("an older web app (no hello) gets its link without asking; the current one (hello) starts nothing", async () => {
    const p = await pod();
    await until(() => p.pane().includes("is not connected"), "the plain shell");
    const ws = new WebSocket(p.base.replace("http", "ws"));
    ws.on("open", () => ws.send(JSON.stringify({ type: "hello" })));
    await sleep(4_500);
    expect(p.starts()).toBe(0);
    ws.close();
    const old = new WebSocket(p.base.replace("http", "ws"));
    const links: string[] = [];
    old.on("message", (d) => { const m = JSON.parse(String(d)); if (m.type === "links") links.push(...m.urls); });
    await until(() => links.some((u) => u.includes("oauth/authorize")), "the links frame", 12_000);
    old.close();
  }, 30_000);

  it("a login typed by hand in the plain shell brings the agent up", async () => {
    const p = await pod();
    await until(() => p.pane().includes("is not connected"), "the plain shell");
    writeFileSync(p.credsPath, VALID);
    await until(() => p.starts() === 1, "the agent");
    expect((await p.health()).agents[0]).toMatchObject({ connected: true, authState: { state: "signed-in" } });
  }, 30_000);

  it("an EXPIRED login starts at boot and still reads as expired", async () => {
    const p = await pod({ creds: EXPIRED });
    await until(() => p.starts() === 1, "the agent");
    const h = await p.health();
    expect(h.agents[0]).toMatchObject({ connected: true, authState: { state: "needs-login", reason: "expired" } });
    expect(h.issues.map((i) => i.id)).toContain("agent-login-expired:claude-code");
  }, 30_000);

  it("with the switch off the login starts at boot and the pod says nothing new", async () => {
    const p = await pod({ onConnect: false });
    await until(() => p.starts() === 1, "the login");
    await until(async () => (await p.health()).agents[0].authUrl, "the link");
    expect((await p.health()).agents[0]).not.toHaveProperty("connected");
  }, 30_000);
});
