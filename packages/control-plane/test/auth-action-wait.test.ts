import { describe, it, expect, beforeEach, afterEach } from "vitest";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PodService, AUTH_WAIT } from "../src/service.js";
import { InMemoryPodStore } from "../src/store.js";
import { MockProvider } from "./mock-provider.js";

/**
 * agent-auth-state D7: a sign-in action is done when the POD shows the result, not when the request
 * returned. The wizard closed on "ok" and the cockpit then showed the same "Sign-in expired" (t3tt).
 */
const environmentsRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../environments");
let provider: MockProvider;
let svc: PodService;
const saved = { ...AUTH_WAIT };

beforeEach(() => {
  provider = new MockProvider();
  svc = new PodService(provider, new InMemoryPodStore(), { environmentsRoot, defaultProviderName: "incus" });
  AUTH_WAIT.tries = 3;
  AUTH_WAIT.everyMs = 5;
});
afterEach(() => Object.assign(AUTH_WAIT, saved));

async function runningPod() {
  const rec = await svc.launchPod("u", "nextjs-starter");
  await svc.provisionPending();
  return rec.id;
}

describe("connectAgent: the Connect step asks the pod to start the login", () => {
  const agent = (over: object) => [{ id: "claude-code", window: 0, authed: false, rcActive: false, authState: { state: "needs-login", reason: "never" }, ...over }] as never;
  const relogins = () => provider.execCalls.filter((c) => c.join(" ").includes("/agent/relogin")).length;

  it("a pod that starts agents on Connect: starts it and returns the link", async () => {
    const id = await runningPod();
    provider.execStdout = JSON.stringify({ ok: true });
    provider.agentStatesResult = agent({ connected: false });
    const exec = provider.exec.bind(provider);
    provider.exec = async (pid, cmd) => {
      const r = await exec(pid, cmd);
      if (cmd.join(" ").includes("/agent/relogin"))
        provider.agentStatesResult = agent({ connected: false, authState: { state: "login-pending", value: "https://claude.ai/oauth/x", issuedAt: 1, expiresAt: Date.now() + 60_000 } });
      return r;
    };
    expect(await svc.connectAgent("u", id, "claude-code")).toBe("https://claude.ai/oauth/x");
    expect(relogins()).toBe(1);
    // Asked again (a second tab, the page's retry): the running login is kept.
    expect(await svc.connectAgent("u", id, "claude-code")).toBe("https://claude.ai/oauth/x");
    expect(relogins()).toBe(1);
  });

  it("an older pod, and a signed-in one, are left alone", async () => {
    const id = await runningPod();
    provider.agentStatesResult = agent({});
    expect(await svc.connectAgent("u", id, "claude-code")).toBeNull();
    provider.agentStatesResult = agent({ connected: true, authed: true, authState: { state: "signed-in" } });
    expect(await svc.connectAgent("u", id, "claude-code")).toBeNull();
    expect(relogins()).toBe(0);
  });

  it("an agent the pod does not run yet is added, and the login the add started is kept", async () => {
    const id = await runningPod();
    const added: string[] = [];
    provider.addAgent = async (_id: string, a: string) => {
      added.push(a);
      provider.agentStatesResult = [{ id: "codex", window: 1, authed: false, rcActive: false, connected: false, authState: { state: "login-pending", value: "https://auth.openai.com/x", issuedAt: 1, expiresAt: Date.now() + 60_000 } }] as never;
      return { window: 1 };
    };
    await svc["store"].update(id, { agents: ["claude-code"] }); // a cloud launch lists only the primary
    await expect(svc.connectAgent("stranger", id, "codex")).rejects.toThrow();
    expect(added).toEqual([]);
    expect(await svc.connectAgent("u", id, "codex")).toBe("https://auth.openai.com/x");
    expect(await svc.connectAgent("u", id, "codex")).toBe("https://auth.openai.com/x"); // a retry adds nothing
    expect(added).toEqual(["codex"]);
    expect((await svc.getPod("u", id)).agents).toEqual(["claude-code", "codex"]);
    expect(relogins()).toBe(0);
  });

  it("refuses someone else's pod", async () => {
    const id = await runningPod();
    provider.agentStatesResult = agent({ connected: false });
    await expect(svc.connectAgent("stranger", id, "claude-code")).rejects.toThrow();
    expect(relogins()).toBe(0);
  });

  it("the stored link of a login that stopped is dropped, so Connect never shows it", async () => {
    const id = await runningPod();
    provider.agentStatesResult = agent({ connected: false, authUrl: "https://claude.ai/oauth/x" });
    expect((await svc.getPod("u", id)).authUrl).toBe("https://claude.ai/oauth/x");
    provider.agentStatesResult = agent({ connected: false, authUrl: null });
    expect((await svc.getPod("u", id)).authUrl).toBeNull();
  });
});

describe("reconnectAgent waits for the pod to show a NEW sign-in value", () => {
  it("resolves once the pod shows a new code", async () => {
    const id = await runningPod();
    provider.execStdout = JSON.stringify({ ok: true, agent: "codex" });
    provider.agentStatesResult = [{ id: "codex", window: 1, authed: false, rcActive: false,
      authState: { state: "needs-login", reason: "login-exited" } }];
    const exec = provider.exec.bind(provider);
    provider.exec = async (pid, cmd) => {
      const r = await exec(pid, cmd);
      // the pod prints a fresh code only AFTER the relogin request
      provider.agentStatesResult = [{ id: "codex", window: 1, authed: false, rcActive: false,
        authState: { state: "login-pending", value: "NEWC-12345", issuedAt: 1, expiresAt: Date.now() + 60_000 } }];
      return r;
    };
    await expect(svc.reconnectAgent("u", id, "codex")).resolves.toBeUndefined();
  });

  it("codex now tries the in-session relogin (it used to go straight to wiping auth.json)", async () => {
    const id = await runningPod();
    provider.execStdout = JSON.stringify({ ok: true, agent: "codex" });
    provider.agentStatesResult = [{ id: "codex", window: 1, authed: true, rcActive: true, authState: { state: "signed-in" } }];
    await svc.reconnectAgent("u", id, "codex");
    const cmds = provider.execCalls.map((c) => c.join(" "));
    expect(cmds.some((c) => c.includes("/agent/relogin"))).toBe(true);
    expect(cmds.some((c) => c.includes("rm -f /home/dev/.codex/auth.json"))).toBe(false);
  });

  it("errors when the pod keeps showing the SAME old code (a stale value is not a new login)", async () => {
    const id = await runningPod();
    provider.execStdout = JSON.stringify({ ok: true, agent: "codex" });
    provider.agentStatesResult = [{ id: "codex", window: 1, authed: false, rcActive: false,
      authState: { state: "login-pending", value: "OLDC-12345", issuedAt: 1, expiresAt: Date.now() + 60_000 } }];
    await expect(svc.reconnectAgent("u", id, "codex")).rejects.toThrow(/did not show a new sign-in code/);
  });

  it("errors when the pod never gets past needs-login", async () => {
    const id = await runningPod();
    provider.execStdout = JSON.stringify({ ok: true, agent: "claude-code" });
    provider.agentStatesResult = [{ id: "claude-code", window: 0, authed: false, loginExpired: true, rcActive: false }];
    await expect(svc.reconnectAgent("u", id, "claude-code")).rejects.toThrow(/did not show a new sign-in code/);
  });
});
