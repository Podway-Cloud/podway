import { describe, expect, it } from "vitest";
import { PodOpsAlerts, opsPodLabel } from "../src/ops-alert.js";

/** ops-alert-noise (2026-12-02): the pod-lifecycle alerts' silencing rules. `once` is a 24 h record. */
function setup() {
  const sent: string[] = [];
  const record = new Set<string>();
  const alerts = new PodOpsAlerts({
    notify: async (t) => void sent.push(t),
    once: async (id, key) => (record.has(`${id}:${key}`) ? false : (record.add(`${id}:${key}`), true)),
  });
  return { sent, alerts, record };
}
const pod = { id: "dual-bear-fb14", name: "makore.app prod" };
const todo = (t: string) => t.split("\n").at(-1)!;

describe("PodOpsAlerts", () => {
  it("labels a pod by its owner's name, slug in brackets only", () => {
    expect(opsPodLabel(pod)).toBe("makore.app prod [dual-bear-fb14]");
    expect(opsPodLabel({ id: "x-1", name: null })).toBe("[x-1]");
  });

  it("frozen: silent when Podway restarts frozen pods, and when that restart works", async () => {
    const { sent, alerts } = setup();
    await alerts.unresponsive(pod, { minutes: 10, recovered: false, autoRestart: true });
    await alerts.frozen(pod, { stage: "restarted" });
    await alerts.unresponsive(pod, { minutes: 12, recovered: true, autoRestart: true });
    expect(sent).toEqual([]);
  });

  it("frozen: alerts only when the restart did not fix it, then 'answers again' when it lasted over 30 min", async () => {
    const { sent, alerts } = setup();
    await alerts.unresponsive(pod, { minutes: 10, recovered: false, autoRestart: true });
    await alerts.frozen(pod, { stage: "restarted" });
    await alerts.frozen(pod, { stage: "still-frozen" });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatch(/^🧊 makore\.app prod \[dual-bear-fb14\] is still frozen 10 min after Podway restarted it/);
    expect(todo(sent[0])).toMatch(/^What to do: /);
    expect(sent[0]).not.toMatch(/runbook|docs\//i);
    await alerts.unresponsive(pod, { minutes: 45, recovered: true, autoRestart: true });
    expect(sent[1]).toBe("✅ makore.app prod [dual-bear-fb14] answers again after 45 min frozen.\nWhat to do: Nothing.");
  });

  it("frozen: a short freeze after an alert gets no 'answers again' line", async () => {
    const { sent, alerts } = setup();
    await alerts.frozen(pod, { stage: "still-frozen" });
    await alerts.unresponsive(pod, { minutes: 22, recovered: true, autoRestart: true });
    expect(sent).toHaveLength(1);
  });

  it("frozen: one alert per pod per 24 h, and 'answers again' only for a freeze that was alerted", async () => {
    const { sent, alerts } = setup();
    await alerts.frozen(pod, { stage: "still-frozen" });
    await alerts.unresponsive(pod, { minutes: 40, recovered: true, autoRestart: true });
    await alerts.frozen(pod, { stage: "still-frozen" }); // same day, again
    await alerts.unresponsive(pod, { minutes: 40, recovered: true, autoRestart: true });
    expect(sent).toHaveLength(2); // the first alert + its resolved line only
  });

  it("frozen and NOT restarted is told, with the reason", async () => {
    const { sent, alerts } = setup();
    await alerts.frozen(pod, { stage: "not-restarted", reason: "the box is unhealthy (2 GB free)" });
    expect(sent[0].split("\n")[0]).toBe("🧊 makore.app prod [dual-bear-fb14] is frozen and Podway did not restart it: the box is unhealthy (2 GB free).");
  });

  it("frozen where Podway cannot restart pods (self-host): alerts at once", async () => {
    const { sent, alerts } = setup();
    await alerts.unresponsive(pod, { minutes: 10, recovered: false, autoRestart: false });
    expect(sent).toHaveLength(1);
    expect(todo(sent[0])).toBe("What to do: Restart the pod from its admin page.");
  });

  it("crashed: started again is silent (daily digest); not started again alerts once a day", async () => {
    const { sent, alerts } = setup();
    await alerts.crashed(pod, { restarted: true, restartsLastHour: 1 });
    expect(sent).toEqual([]);
    await alerts.crashed(pod, { restarted: false, restartsLastHour: 3 });
    await alerts.crashed(pod, { restarted: false, restartsLastHour: 3 });
    expect(sent).toHaveLength(1);
    expect(todo(sent[0])).toMatch(/^What to do: /);
  });

  it("incident and abuse: once per pod per kind per 24 h, each with a What to do line", async () => {
    const { sent, alerts } = setup();
    await alerts.incident(pod, "This pod ran out of memory and your session was restarted");
    await alerts.incident(pod, "This pod ran out of memory and your session was restarted");
    await alerts.usage(pod, { kind: "cpu", detail: "CPU 95% for 6 h" }, "a@b.c", "m");
    await alerts.usage(pod, { kind: "cpu", detail: "CPU 97% for 7 h" }, "a@b.c", "m");
    expect(sent).toHaveLength(2);
    for (const t of sent) expect(todo(t)).toMatch(/^What to do: \S/);
  });
});
