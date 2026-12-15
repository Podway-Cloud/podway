import { describe, it, expect } from "vitest";
import { agentProgress, RECONNECT_GRACE_MS, AGENT_OP_MAX_MS, type AgentOp } from "@/lib/agent-card-state";

const T = 1_800_000_000_000;
const signedIn: AgentOp = { startedAt: T, step: 1, connectSince: T };

describe("agentProgress — one forward-only stepper during a reconnect (owner, 2026-11-12)", () => {
  it("no operation → the plain row", () => {
    expect(agentProgress("claude-rc-unknown", null, T).progress).toEqual({ view: "rest" });
  });

  it("moves forward and never back: an old 'sign-in expired' poll after the sign-in stays on Start", () => {
    const a = agentProgress("login-expired", signedIn, T + 1_000); // the 10 s poll still says expired
    expect(a.progress).toEqual({ view: "steps", step: 1, failed: false });
    const b = agentProgress("claude-rc-unknown", a.op, T + 5_000); // RC reconnecting: Connect, never "couldn't be verified"
    expect(b.progress).toEqual({ view: "steps", step: 2, failed: false });
    const c = agentProgress("starting", b.op, T + 6_000); // a backwards reading
    expect(c.progress).toEqual({ view: "steps", step: 2, failed: false });
  });

  it("Ready ends the operation and collapses into the normal row (Claude and Codex)", () => {
    expect(agentProgress("claude-linked", signedIn, T + 9_000)).toEqual({ progress: { view: "rest" }, op: null });
    expect(agentProgress("codex-on", signedIn, T + 9_000)).toEqual({ progress: { view: "rest" }, op: null });
  });

  it("a setup-token login is Ready (remote control off), not a stuck Connect", () => {
    expect(agentProgress("needs-subscription-signin", signedIn, T + 3_000).op).toBeNull();
  });

  it("fails 2 min after sign-in without Ready — never before (grace)", () => {
    expect(agentProgress("claude-rc-unknown", { ...signedIn, step: 2 }, T + RECONNECT_GRACE_MS - 1).progress).toMatchObject({ failed: false });
    expect(agentProgress("claude-rc-unknown", { ...signedIn, step: 2 }, T + RECONNECT_GRACE_MS + 1).progress).toMatchObject({ failed: true });
    expect(agentProgress("codex-off", { ...signedIn, step: 2 }, T + RECONNECT_GRACE_MS + 1).progress).toMatchObject({ failed: true });
  });

  it("a waiting sign-in (step 0) never times out into a failure; an old operation is dropped", () => {
    const waiting: AgentOp = { startedAt: T, step: 0, connectSince: null };
    expect(agentProgress("needs-signin", waiting, T + 5 * 60_000).progress).toEqual({ view: "steps", step: 0, failed: false });
    expect(agentProgress("needs-signin", waiting, T + AGENT_OP_MAX_MS + 1).progress).toEqual({ view: "rest" });
  });
});
