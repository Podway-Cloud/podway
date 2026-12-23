import { describe, it, expect } from "vitest";
import { deriveState, type PodCardLive } from "@/lib/pod-visual-state";

const live = (over: Partial<PodCardLive>): PodCardLive => ({
  agentStatus: "waiting",
  agentWaitingFor: "dialog open", // the shape a /login screen ALSO reports
  codexStatus: "idle",
  agents: [],
  appListening: true,
  criticalIssue: null,
  unreachable: false,
  ...over,
});

describe("deriveState — sign-in vs command-approval (first10 mislabel, 2026-08-24)", () => {
  it("a signed-out agent at /login reads as 'needs sign-in', NOT 'approve a command'", () => {
    const r = deriveState(
      "running",
      false,
      live({ agents: [{ id: "claude-code", authed: false }, { id: "codex", authed: true }] }),
      true,
    );
    expect(r.activity?.text).toBe("Claude — not connected yet");
    expect(r.chip?.label).toBe("Setup");
  });

  it("a genuine command dialog (agent IS signed in) still reads as 'approve a command'", () => {
    const r = deriveState("running", false, live({ agents: [{ id: "claude-code", authed: true }] }), true);
    expect(r.activity?.text).toBe("asking to approve a command");
  });

  it("the Remote Control menu is not 'Needs you' (emailprices.com, 2026-12-01)", () => {
    const r = deriveState("running", false, live({ agentWaitingFor: "remote control menu", agents: [{ id: "claude-code", authed: true }] }), true);
    expect(r.chip?.label).not.toBe("Needs you");
    expect(r.activity?.text).toBe("Remote Control menu open, closing it");
  });

  it("an EXPIRED login still wins over the sign-in branch", () => {
    const r = deriveState(
      "running",
      false,
      live({ agents: [{ id: "claude-code", authed: false, loginExpired: true }] }),
      true,
    );
    expect(r.chip?.label).toBe("Signed out");
  });
});

describe("waiting on the owner for a secret", () => {
  // A pod blocked on a secret is stuck and ONLY the owner can unstick it — but until 2026-09-06 that
  // was invisible from the dashboard. It is not a health fault, so it must not redden the spine.
  const base = { status: "running", updating: false, hasClaude: true } as const;

  it("shows a ribbon naming the count and where to fix it", () => {
    const s = deriveState(base.status, base.updating, { secretRequests: 2 } as never, base.hasClaude);
    expect(s.ribbon).toContain("2 secrets requested");
    expect(s.ribbon).toContain("Secrets tab");
    expect(s.spine).not.toBe("bg-destructive"); // stuck is not broken
  });

  it("says nothing when the pod could not be reached — unknown is not zero", () => {
    // The dangerous shape: rendering "no secrets pending" for a pod we never heard from.
    for (const v of [null, undefined]) {
      const s = deriveState(base.status, base.updating, { secretRequests: v } as never, base.hasClaude);
      expect(s.ribbon ?? "").not.toContain("requested");
    }
  });

  it("a CRITICAL issue outranks it — something broken beats something waiting", () => {
    const s = deriveState(
      base.status,
      base.updating,
      { secretRequests: 1, criticalIssue: { title: "Agent is down", detail: "" } } as never,
      base.hasClaude,
    );
    expect(s.ribbon).toBe("Agent is down");
  });
});

describe("deriveState reads the classified authState (agent-auth-state) — dashboard == cockpit", () => {
  const run = (agents: PodCardLive["agents"]) => deriveState("running", false, live({ agentStatus: "idle", agentWaitingFor: null, agents }), true);
  it("t3tt: renewed and signed-in → no 'Sign-in expired', even with stale raw flags", () => {
    const r = run([{ id: "claude-code", authed: true, needsReauth: true, loginExpired: true, authState: { state: "signed-in" } }]);
    expect(r.chip?.label).not.toBe("Signed out");
    expect(r.activity?.text ?? "").not.toMatch(/sign-in|needs sign/i);
  });
  it("GTM: a Codex whose login ended → 'Sign-in expired' (reconnect), even though raw fields look merely unsigned", () => {
    const r = run([{ id: "codex", authed: false, authState: { state: "needs-login", reason: "login-exited" } }]);
    expect(r.chip?.label).toBe("Signed out");
  });
  const unused = { id: "claude-code", authed: false, authState: { state: "needs-login" as const, reason: "login-exited" as const } };
  it("a Claude nobody ever signed in to (its link ran out) is a first connect, never 'signed out'", () => {
    const r = run([{ ...unused, expiresAt: null }]);
    expect(r.chip?.label).toBe("Setup");
    expect(r.ribbon).not.toMatch(/signed out/);
    const app = deriveState("running", false, live({ agentStatus: "idle", agentWaitingFor: null, agents: [unused] }), true, null, true);
    expect(`${app.chip?.label} ${app.activity?.text} ${app.ribbon}`).not.toMatch(/signed out|reconnect/i);
  });
  it("a Claude that WAS signed in (it still has an expiry date) keeps the reconnect wording", () => {
    expect(run([{ ...unused, expiresAt: Date.now() - 1000 }]).chip?.label).toBe("Signed out");
  });
  it("wrong-mode (setup-token) → needs you, even though a raw mask said authed", () => {
    const r = run([{ id: "claude-code", authed: true, authState: { state: "wrong-mode" } }]);
    expect(r.activity?.text).toBe("Claude — no remote control with this login");
  });
});

describe("expiring-login ribbon (login-expiry-reminders)", () => {
  const run = (hoursLeft: number) =>
    deriveState("running", false, live({ agentStatus: "idle", agentWaitingFor: null, agents: [{ id: "claude-code", authed: true, expiresAt: Date.now() + hoursLeft * 3_600_000, authState: { state: "signed-in" } }] }), true).ribbon;
  it("days out: 'reconnect soon'", () => expect(run(72)).toMatch(/expires in ~3d — reconnect soon/));
  it("under a day: hours and 'reconnect now'", () => expect(run(5)).toMatch(/expires in 5h — reconnect now/));
});

// Owner, 2026-10-27: a new pod's first sign-in is a calm next step; the monthly sign-out is amber and
// says it is normal; a reconnect in progress keeps the sign-out wording (the agent has a login date).
describe("deriveState — first sign-in vs monthly sign-out wording", () => {
  const live = (agent: Record<string, unknown>) =>
    ({ status: "running", agents: [{ id: "claude-code", authed: false, ...agent }] }) as never;
  it("a never-signed-in agent: blue 'Last step' ribbon, Setup chip", () => {
    const r = deriveState("running", false, live({ authState: { state: "needs-login", reason: "never" } }), true);
    expect(r.ribbon).toBe("Last step: connect your Claude account.");
    expect(r.ribbonTone).toBe("info");
    expect(r.chip?.label).toBe("Setup");
  });
  it("an expired login: amber 'signed out' ribbon that says it is normal", () => {
    const r = deriveState("running", false, live({ authState: { state: "needs-login", reason: "expired" } }), true);
    expect(r.ribbon).toBe("Claude signed out. This happens about once a month.");
    expect(r.ribbonTone).toBe("warn");
  });
  it("a reconnect in progress (login-pending, has a login date) keeps the sign-out wording", () => {
    const r = deriveState("running", false, live({ authState: { state: "login-pending" }, expiresAt: Date.now() - 1000 }), true);
    expect(r.chip?.label).toBe("Signed out");
    expect(r.ribbonTone).toBe("warn");
  });
});

describe("deriveState — a setup-token login is signed in, not signed out (test:2, 2026-11-05)", () => {
  it("wrong-mode with an expiry date reads as Needs you + no remote control, never 'Signed out'", () => {
    const r = deriveState(
      "running",
      false,
      live({
        agentStatus: "idle",
        agentWaitingFor: null,
        agents: [
          { id: "codex", authed: true, authState: { state: "signed-in" } },
          { id: "claude-code", authed: true, expiresAt: Date.now() + 300 * 86_400_000, authState: { state: "wrong-mode" } },
        ],
      } as Partial<PodCardLive>),
      true,
    );
    expect(r.chip?.label).toBe("Needs you");
    expect(r.activity?.text).toBe("Claude — no remote control with this login");
    expect(r.ribbon).toBe("Claude's login can't use remote control. Sign in again to use it from the Claude app.");
    expect(r.ribbon).not.toMatch(/signed out/i);
  });
});

describe("app pods: Claude is optional, not a setup step (app funnel, 2026-11-17)", () => {
  const noClaude: Partial<PodCardLive> = { agents: [{ id: "claude-code", authed: false }] };

  it("an app pod whose app runs reads as running, with one quiet Claude line", () => {
    const r = deriveState("running", false, live({ ...noClaude, agentStatus: "idle", agentWaitingFor: null }), true, null, true);
    expect(r.chip).toBeNull(); // → the lifecycle "running" badge
    expect(r.ribbon).toBeNull();
    expect(r.activity?.text).toBe("optional, not connected");
  });

  it("an app pod still deploying reads 'Setting up', never 'connect your Claude account'", () => {
    const r = deriveState("running", false, live({ ...noClaude, appListening: false }), true, null, true);
    expect(r.chip?.label).toBe("Setting up");
    expect(r.ribbon).toBeNull();
  });

  it("an app pod without Claude still surfaces a waiting secret", () => {
    const r = deriveState("running", false, live({ ...noClaude, secretRequests: 1 }), true, null, true);
    expect(r.ribbon).toMatch(/1 secret requested/);
  });

  it("an agent-first pod keeps the onboarding state", () => {
    const r = deriveState("running", false, live(noClaude), true, null, false);
    expect(r.chip?.label).toBe("Setup");
    expect(r.ribbon).toBe("Last step: connect your Claude account.");
  });
});
