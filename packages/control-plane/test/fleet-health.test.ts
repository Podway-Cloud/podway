import { describe, expect, it } from "vitest";
import type { PodHealth } from "@podway/provider";
import { FleetHealthService, JOBS_OVERDUE_MS } from "../src/fleet-health.js";

const signedIn = { id: "claude-code", authed: true, authState: { state: "signed-in" } } as PodHealth["agents"][number];
const jobHeld = { id: "job-held", severity: "warn", title: "Morning brief is waiting: Claude has an open question" } as PodHealth["issues"][number];
const HELD_LINE = "⚠️ Pod health: podway GTM [moderate-peacock-59a7] — a scheduled job is held over 2 h: Morning brief is waiting: Claude has an open question.";
const ok = (): PodHealth => ({ agents: [], issues: [], repairs: [], repairGaveUp: [], reachable: true });

const HOUR = 60 * 60_000;

/** `once` stands in for PodService.opsAlertOnce: a durable 24 h record shared across service instances
 * (a gateway restart = a new FleetHealthService over the same record). */
function setup(record = new Map<string, number>(), clock = { t: Date.parse("2026-12-02T08:00:00Z") }) {
  const sent: string[] = [];
  let health = ok();
  const svc = new FleetHealthService({
    listPods: async () => [{ id: "moderate-peacock-59a7", name: "podway GTM", health }],
    notify: async (t) => void sent.push(t),
    once: async (id, problem) => {
      const k = `${id}:${problem}`;
      if (clock.t - (record.get(k) ?? -Infinity) < 24 * HOUR) return false;
      record.set(k, clock.t);
      return true;
    },
    now: () => clock.t,
  });
  return {
    sent,
    svc,
    record,
    clock,
    later: (ms: number) => void (clock.t += ms),
    set: (h: Partial<PodHealth>) => (health = { ...ok(), ...h }),
  };
}
const head = (t: string | undefined) => t?.split("\n")[0];

describe("fleet health alerts", () => {
  it("alerts RC down once, by the pod's own name, and once more when it clears", async () => {
    const { sent, svc, set, later } = setup();
    set({ agents: [{ id: "claude-code", rcState: "down" } as PodHealth["agents"][number]] });
    await svc.sweep();
    await svc.sweep(); // still down: no repeat
    expect(sent.map(head)).toEqual(["⚠️ Pod health: podway GTM [moderate-peacock-59a7] — Remote Control is down (auto-restore gave up)."]);
    set({});
    later(HOUR);
    await svc.sweep();
    expect(sent[1]).toMatch(/^✅ Resolved: podway GTM .*Remote Control/);
    expect(sent).toHaveLength(2);
  });

  it("ignores Codex 'down' (its daemon starting after a restart)", async () => {
    const { sent, svc, set } = setup();
    set({ agents: [{ id: "codex", rcState: "down" } as PodHealth["agents"][number]] });
    await svc.sweep();
    expect(sent).toEqual([]);
  });

  it("waits 2 sweeps for a dead agent or an unreachable pod; one sweep for overdue jobs", async () => {
    const { sent, svc, set } = setup();
    set({ agents: [signedIn], issues: [{ id: "agent-not-running:claude-code" } as PodHealth["issues"][number], jobHeld], jobsOverdueMs: JOBS_OVERDUE_MS + 1 });
    await svc.sweep();
    expect(sent.map(head)).toEqual([HELD_LINE]);
    await svc.sweep();
    expect(sent[1]).toMatch(/the agent is not running/);
  });

  // 2026-11-30: a dozen app pods (no Claude/Codex signed in) paged at once for their Monday chat job.
  it("held-back jobs on a pod with no signed-in agent are waiting for an agent, not overdue", async () => {
    const { sent, svc, set } = setup();
    const notSignedIn = { id: "claude-code", authed: false, authState: { state: "needs-login", reason: "never" } } as PodHealth["agents"][number];
    set({ agents: [notSignedIn], issues: [jobHeld], jobsOverdueMs: JOBS_OVERDUE_MS * 3 });
    await svc.sweep();
    expect(sent).toEqual([]);
    set({ agents: [{ id: "claude-code", authed: true } as PodHealth["agents"][number]], issues: [jobHeld], jobsOverdueMs: JOBS_OVERDUE_MS * 3 }); // no authState: older image
    await svc.sweep();
    expect(sent.map(head)).toEqual([HELD_LINE]);
  });

  it("a failed job's alert the agent hasn't seen pages ops on the first sweep, and resolves once delivered", async () => {
    const { sent, svc, set, later } = setup();
    set({ issues: [{ id: "job-alert-held" } as PodHealth["issues"][number]] });
    await svc.sweep();
    expect(sent.map(head)).toEqual([
      "⚠️ Pod health: podway GTM [moderate-peacock-59a7] — a failed scheduled job's alert has waited over 30 min for the agent (busy or at a question).",
    ]);
    set({});
    later(HOUR);
    await svc.sweep();
    expect(sent[1]).toMatch(/^✅ Resolved: .*failed scheduled job/);
  });

  it("an unreachable pod does not 'resolve' its open problems", async () => {
    const { sent, svc, set } = setup();
    set({ issues: [{ id: "disk-critical" } as PodHealth["issues"][number]] });
    await svc.sweep();
    expect(sent).toHaveLength(1);
    set({ reachable: false, agents: [], issues: [] });
    await svc.sweep();
    await svc.sweep();
    expect(sent.some((t) => t.startsWith("✅"))).toBe(false);
    expect(sent.at(-1)).toMatch(/does not answer/);
  });
});

describe("fleet health: doctor's findings now in /healthz (doctor-gaps)", () => {
  it("an agent exited to a bare shell pages as 'not running'; a critically full root disk as disk", async () => {
    const { sent, svc, set } = setup();
    const issue = (id: string, severity: "warn" | "critical" = "warn") => ({ id, severity, title: "", detail: "", fixable: true });
    set({ issues: [issue("agent-dead:codex"), issue("root-disk-low", "critical")] });
    await svc.sweep();
    await svc.sweep();
    expect(sent.some((t) => t.includes("the agent is not running"))).toBe(true);
    expect(sent.some((t) => t.includes("disk is almost full"))).toBe(true);
  });

  // test:1, 2026-11-14/15: a permission prompt waited 37 h and nobody was told.
  it("alerts once when an agent is stopped at a prompt, and when it is answered", async () => {
    const { sent, svc, set, later } = setup();
    set({ issues: [{ id: "agent-menu-stuck:claude-code" } as PodHealth["issues"][number]] });
    await svc.sweep();
    await svc.sweep();
    expect(sent.map(head)).toEqual(["⚠️ Pod health: podway GTM [moderate-peacock-59a7] — the agent is stopped at a prompt in its terminal and waits for an answer."]);
    set({});
    later(HOUR);
    await svc.sweep();
    expect(sent[1]).toMatch(/^✅ Resolved: .*waits for an answer/);
  });

  it("an agent's own startup job that keeps failing is not paged as 'agent not running' (option B)", async () => {
    const { sent, svc, set } = setup();
    set({ issues: [{ id: "repair-gave-up:startup:t01-shadow" } as PodHealth["issues"][number]] });
    await svc.sweep();
    await svc.sweep();
    expect(sent).toEqual([]);
    // …but the dev server (the owner's app) still is.
    set({ issues: [{ id: "repair-gave-up:startup:dev-server" } as PodHealth["issues"][number]] });
    await svc.sweep();
    await svc.sweep();
    expect(sent).toHaveLength(1);
  });
});

describe("fleet health: ops-alert-noise (2026-12-02)", () => {
  const usage = (homeFreeMb: number, rootFreeMb = 5000) =>
    ({ cpuPct: 1, homeUsedMb: 20_000 - homeFreeMb, homeTotalMb: 20_000, rootUsedMb: 20_000 - rootFreeMb, rootTotalMb: 20_000 }) as PodHealth["usage"];
  const diskLow = { id: "disk-low", severity: "warn" } as PodHealth["issues"][number];

  it("every alert ends with exactly one plain 'What to do:' line and no runbook path", async () => {
    const { sent, svc, set } = setup();
    set({ agents: [{ id: "claude-code", rcState: "down" } as PodHealth["agents"][number]] });
    await svc.sweep();
    expect(sent[0].split("\n")).toHaveLength(2);
    expect(sent[0].split("\n")[1]).toMatch(/^What to do: \S/);
    expect(sent[0]).not.toMatch(/runbook|docs\//i);
  });

  it("one alert per pod per problem per 24 h — across a gateway restart and a problem that flaps", async () => {
    const { sent, svc, set, later, record, clock } = setup();
    set({ usage: usage(300), issues: [diskLow] });
    await svc.sweep();
    expect(sent).toHaveLength(1);
    // Flaps: gc frees space, then it fills again 3 h later.
    set({ usage: usage(4000) });
    later(3 * HOUR);
    await svc.sweep();
    set({ usage: usage(300), issues: [diskLow] });
    later(HOUR);
    await svc.sweep();
    // The gateway restarts (fresh in-memory state, same durable record).
    const again = setup(record, clock);
    again.set({ usage: usage(300), issues: [diskLow] });
    await again.svc.sweep();
    expect(sent.filter((t) => t.startsWith("⚠️"))).toHaveLength(1);
    expect(again.sent).toEqual([]);
    // A day later it may alert again.
    clock.t += 24 * HOUR;
    const day2 = setup(record, clock);
    day2.set({ usage: usage(300), issues: [diskLow] });
    await day2.svc.sweep();
    expect(day2.sent).toHaveLength(1);
  });

  it("a 'resolved' line only when the problem lasted over 30 min", async () => {
    const { sent, svc, set, later } = setup();
    set({ issues: [{ id: "agent-menu-stuck:claude-code" } as PodHealth["issues"][number]] });
    await svc.sweep();
    later(15 * 60_000);
    set({});
    await svc.sweep();
    expect(sent).toHaveLength(1); // 15 min: no resolved line
    set({ agents: [{ id: "claude-code", rcState: "down" } as PodHealth["agents"][number]] });
    await svc.sweep();
    later(45 * 60_000);
    set({});
    await svc.sweep();
    expect(head(sent.at(-1))).toMatch(/^✅ Resolved: podway GTM \[moderate-peacock-59a7\] — Remote Control/);
    expect(sent.at(-1)).toMatch(/\nWhat to do: Nothing\.$/);
  });

  it("disk: silent while 500 MB or more is free (the pod cleans up itself); alerts below, naming the disk", async () => {
    const { sent, svc, set } = setup();
    set({ usage: usage(900), issues: [diskLow] }); // the pod's own 15% warning, 900 MB free
    await svc.sweep();
    expect(sent).toEqual([]);
    set({ usage: usage(5000, 120), issues: [{ id: "root-disk-low", severity: "critical" } as PodHealth["issues"][number]] });
    await svc.sweep();
    expect(head(sent[0])).toBe("⚠️ Pod health: podway GTM [moderate-peacock-59a7] — disk is almost full: 120 MB free on the system disk.");
  });

  it("jobs overdue: silent without the job's name and reason; named when the pod reports it", async () => {
    const { sent, svc, set } = setup();
    set({ agents: [signedIn], jobsOverdueMs: JOBS_OVERDUE_MS * 2 }); // older pod: no job-held issue
    await svc.sweep();
    expect(sent).toEqual([]);
    set({ agents: [signedIn], issues: [jobHeld], jobsOverdueMs: JOBS_OVERDUE_MS * 2 });
    await svc.sweep();
    expect(head(sent[0])).toBe(HELD_LINE);
  });
});
