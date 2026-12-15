import { describe, it, expect } from "vitest";
import { AppAutoUpdateService, parseUpgradeAdvice, type AutoUpdatePod } from "../src/app-auto-update.js";

// Real check-upgrade output shapes (environments/_shared/app-admin/app-admin.sh).
const SAFE = `app: uptime-kuma (louislam/uptime-kuma) · running 2.0.1
newer releases:
  2.0.2 (2026-11-01, 14 days old)
ADVICE: SAFE — upgrade to 2.0.2: settled, no open upgrade/regression issues mention it.
  run: APP_ADMIN_DIR=/home/dev/work bin/app-admin.sh safe-upgrade louislam/uptime-kuma:2.0.2 "<why>"
`;
const WAIT = `app: uptime-kuma (louislam/uptime-kuma) · running 2.0.1\nADVICE: WAIT — 2.0.2 is only 1 days old.\n`;
const RISKY = `app: uptime-kuma (louislam/uptime-kuma) · running 1.23.0\nADVICE: RISKY — 2.0.2 is a new MAJOR version.\n`;

// 01:30 UTC = inside the 01:00–02:00 window for a UTC owner.
const NIGHT = new Date("2026-11-16T01:30:00Z");

function setup(o: { pods?: Partial<AutoUpdatePod>[]; check?: string; code?: number; down?: boolean; now?: Date; failed?: string[] } = {}) {
  const calls = { checks: 0, upgrades: [] as string[], emails: [] as string[], bodies: [] as string[], events: [] as unknown[], ops: [] as string[], marked: [] as string[], msgs: 0 };
  const pods: AutoUpdatePod[] = (o.pods ?? [{}]).map((p, i) => ({
    id: `pod${i}`, name: "kuma", ownerId: "u1", app: "Uptime Kuma", tz: "UTC", checkedAt: null, busy: false, agentSignedIn: true, ...p,
  }));
  const svc = new AppAutoUpdateService({
    listPods: async () => pods,
    appDown: async () => o.down ?? false,
    markChecked: async (id, at) => {
      calls.marked.push(id);
      const p = pods.find((x) => x.id === id)!;
      p.checkedAt = at;
    },
    checkUpgrade: async () => (calls.checks++, o.check ?? SAFE),
    safeUpgrade: async (_id, image) => (calls.upgrades.push(image), o.code ?? 0),
    recordEvent: async (_p, meta) => void calls.events.push(meta),
    failedVersions: async () => o.failed ?? [],
    sendPodMessage: async () => void calls.msgs++,
    notifyOps: async (t) => void calls.ops.push(t),
    owner: async () => ({ name: "Vels", email: "o@example.com" }),
    sendEmail: async (_to, subject, content) => {
      calls.emails.push(subject);
      calls.bodies.push(content.paragraphs.join(" "));
    },
    appUrl: "https://podway.test",
    now: () => o.now ?? NIGHT,
  });
  return { svc, calls, pods };
}

describe("parseUpgradeAdvice", () => {
  it("reads SAFE with the image to run and the running tag", () => {
    expect(parseUpgradeAdvice(SAFE)).toEqual({ advice: "SAFE", from: "2.0.1", image: "louislam/uptime-kuma:2.0.2" });
  });
  it("never yields an image for anything but SAFE, nor for a shell-unsafe one", () => {
    expect(parseUpgradeAdvice(WAIT).image).toBeNull();
    expect(parseUpgradeAdvice("ADVICE: UP TO DATE — no newer stable release.").advice).toBe("UP TO DATE");
    expect(parseUpgradeAdvice(SAFE.replace("louislam/uptime-kuma:2.0.2", "x:1;rm")).image).toBeNull();
  });
});

describe("AppAutoUpdateService", () => {
  it("SAFE → safe-upgrade the named image, one 'updated' email, a timeline event", async () => {
    const { svc, calls } = setup();
    expect(await svc.sweep()).toEqual([{ id: "pod0", result: "upgraded" }]);
    expect(calls.upgrades).toEqual(["louislam/uptime-kuma:2.0.2"]);
    expect(calls.emails).toEqual(["Uptime Kuma updated 2.0.1 → 2.0.2"]);
    expect(calls.events).toEqual([{ result: "upgraded", from: "2.0.1", to: "2.0.2" }]);
    expect(calls.ops).toEqual([]);
  });

  it("rolled back (exit 3) → one 'rolled back, nothing lost' email, the agent is told, no ops alert", async () => {
    const { svc, calls } = setup({ code: 3 });
    await svc.sweep();
    expect(calls.emails).toEqual(["Uptime Kuma update to 2.0.2 failed its health check — rolled back to 2.0.1, nothing lost"]);
    expect(calls.events).toEqual([{ result: "rolled_back", from: "2.0.1", to: "2.0.2" }]);
    expect(calls.msgs).toBe(1);
    expect(calls.ops).toEqual([]);
  });

  it("rollback unhealthy (exit 4) → email + ops alert + agent message", async () => {
    const { svc, calls } = setup({ code: 4 });
    await svc.sweep();
    expect(calls.emails).toEqual(["Uptime Kuma needs attention after an update"]);
    expect(calls.ops).toHaveLength(1);
    expect(calls.msgs).toBe(1);
  });

  it("pull failed (exit 2) → quiet: no email, no event", async () => {
    const { svc, calls } = setup({ code: 2 });
    expect(await svc.sweep()).toEqual([{ id: "pod0", result: "pull_failed" }]);
    expect(calls.emails).toEqual([]);
    expect(calls.events).toEqual([]);
  });

  it("WAIT / RISKY / REVIEW → checks, never upgrades, never emails", async () => {
    // Even if a non-SAFE output carried a run: line, only the ADVICE word decides.
    const REVIEW = SAFE.replace("ADVICE: SAFE", "ADVICE: REVIEW");
    for (const check of [WAIT, RISKY, REVIEW]) {
      const { svc, calls } = setup({ check });
      await svc.sweep();
      expect(calls.checks).toBe(1);
      expect(calls.upgrades).toEqual([]);
      expect(calls.emails).toEqual([]);
    }
  });

  it("switch off → the pod is not listed → nothing runs", async () => {
    const { svc, calls } = setup({ pods: [] });
    expect(await svc.sweep()).toEqual([]);
    expect(calls.checks).toBe(0);
  });

  it("pod busy (updating/resizing) or app down → nothing runs, and the week is not used up", async () => {
    const a = setup({ pods: [{ busy: true }] });
    await a.svc.sweep();
    expect(a.calls.checks).toBe(0);
    const b = setup({ down: true });
    await b.svc.sweep();
    expect(b.calls.checks).toBe(0);
    expect(b.calls.marked).toEqual([]);
  });

  it("only in the owner's 01:00 hour", async () => {
    const { svc, calls } = setup({ now: new Date("2026-11-16T03:30:00Z") });
    await svc.sweep();
    expect(calls.checks).toBe(0);
    // 01:30 in Jerusalem (UTC+2) is 23:30 UTC.
    const j = setup({ pods: [{ tz: "Asia/Jerusalem" }], now: new Date("2026-11-15T23:30:00Z") });
    await j.svc.sweep();
    expect(j.calls.checks).toBe(1);
  });

  it("once per week: a second pass the same night, or the next night, does nothing; a week later runs", async () => {
    const { svc, calls, pods } = setup();
    await svc.sweep();
    await svc.sweep();
    expect(calls.checks).toBe(1);
    const next = setup({ pods: [{ checkedAt: pods[0]!.checkedAt }], now: new Date("2026-11-17T01:30:00Z") });
    await next.svc.sweep();
    expect(next.calls.checks).toBe(0);
    const week = setup({ pods: [{ checkedAt: pods[0]!.checkedAt }], now: new Date("2026-11-23T01:05:00Z") });
    await week.svc.sweep();
    expect(week.calls.checks).toBe(1);
  });

  it("marks the pod upgrading while safe-upgrade runs (app watch skips it), and clears it after", async () => {
    let during = false;
    const { svc } = setup();
    // Wrap safeUpgrade to observe the flag mid-run.
    const deps = (svc as unknown as { deps: { safeUpgrade: (id: string, i: string) => Promise<number> } }).deps;
    const orig = deps.safeUpgrade;
    deps.safeUpgrade = async (id, i) => ((during = svc.upgrading.has(id)), orig(id, i));
    await svc.sweep();
    expect(during).toBe(true);
    expect(svc.upgrading.size).toBe(0);
  });
});

// Owner review 2026-11-15: the point is pods WITHOUT a signed-in agent, so the email must not promise one,
// and a version that already rolled back must not be retried (and emailed) every week.
describe("AppAutoUpdateService — no agent, known-bad versions", () => {
  it("a rollback on a pod with no signed-in agent promises no AI admin and messages nobody", async () => {
    const { svc, calls } = setup({ code: 3, pods: [{ agentSignedIn: false }] });
    expect(await svc.sweep()).toEqual([{ id: "pod0", result: "rolled_back" }]);
    expect(calls.bodies[0]).not.toMatch(/AI admin/);
    expect(calls.bodies[0]).toMatch(/You do not need to do anything/);
    expect(calls.msgs).toBe(0);
  });
  it("never retries a version that already rolled back on this pod", async () => {
    const { svc, calls } = setup({ failed: ["2.0.2"] });
    expect(await svc.sweep()).toEqual([{ id: "pod0", result: "known_bad" }]);
    expect(calls.upgrades).toEqual([]);
    expect(calls.emails).toEqual([]);
  });
});
