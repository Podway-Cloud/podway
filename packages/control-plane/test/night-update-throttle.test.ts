import { vi, describe, expect, it, beforeEach, afterEach } from "vitest";
import path from "node:path";
import os from "node:os";
import { promises as fs } from "node:fs";
import { PodService, type PodServiceConfig } from "../src/index.js";
import { InMemoryPodStore } from "../src/store.js";
import { MockProvider } from "./mock-provider.js";

/**
 * 2026-12-01 ~01:05 UTC: the night run recreated 8 pods at once on the one box (per-OWNER lanes, owners in
 * parallel, a process gate of 4 and bundle switches not gated at all). Load 16 → 343, incusd timed out and
 * was restarted, every pod unreachable for 15 min. These pin the fix: a box-wide limit of 2 for automatic
 * work, a 60 s stagger, a box-health gate, a bounded hung-update sweep, and frozen-pod recovery.
 */
const PIN = "newdigest01";
const DWELL = 10 * 60 * 1000;
const IMAGE = `pod-base@${PIN}`;
const longAgo = () => new Date(Date.now() - 30 * 60 * 1000).toISOString();
const B = { id: "0123456789abcdef", baseUrl: "http://10.200.0.1:8444", coreSha256: "a".repeat(64), parts: [] };

async function envRoot(): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "pb-night-"));
  await fs.mkdir(path.join(root, "plain"), { recursive: true });
  await fs.writeFile(path.join(root, "plain", "podway.yaml"), `apiVersion: podway/v0\nname: plain\nbase:\n  image: ubuntu:24.04\n`);
  return root;
}

describe("night update throttle (2026-12-01 box overload)", () => {
  let provider: MockProvider;
  let store: InMemoryPodStore;
  let root: string;
  const svcWith = (extra: Partial<PodServiceConfig> = {}) =>
    new PodService(provider, store, { environmentsRoot: root, autoGate: { gapMs: 0, pollMs: 10, maxWaitMs: 60 }, ...extra });

  beforeEach(async () => {
    provider = new MockProvider();
    store = new InMemoryPodStore();
    root = await envRoot();
    provider.agentStatusResult = "idle";
  });
  afterEach(() => vi.useRealTimers());

  async function makePod(svc: PodService, owner: string, digest = "olddigest"): Promise<string> {
    const p = await svc.launchPod(owner, "plain", { size: "s", ramCap: Infinity });
    await store.update(p.id, { status: "running" as never, sessionUrl: "wss://mock/session", imageDigest: digest, autoUpdate: "inherit", lastActiveAt: longAgo() });
    return p.id;
  }

  /** Hold every recreate open; returns live counters + a release. */
  function holdRecreates() {
    const s = { inFlight: 0, peak: 0, starts: [] as number[], holds: [] as (() => void)[] };
    provider.updateImage = (async (id: string) => {
      s.inFlight++;
      s.peak = Math.max(s.peak, s.inFlight);
      s.starts.push(Date.now());
      await new Promise<void>((r) => s.holds.push(r));
      s.inFlight--;
      return { id, status: "running", region: "r", endpoint: null, keepAwake: false, machineId: "m", imageDigest: PIN };
    }) as typeof provider.updateImage;
    return s;
  }

  it("8 owners' night runs never put more than 2 recreates on the box", async () => {
    const svc = svcWith();
    for (let i = 0; i < 8; i++) await makePod(svc, `owner${i}`);
    const s = holdRecreates();
    await Promise.all(Array.from({ length: 8 }, (_, i) => svc.updateIdlePods(`owner${i}`, PIN, DWELL, IMAGE)));
    await vi.waitFor(() => expect(s.peak).toBe(2), { timeout: 5_000 });
    await new Promise((r) => setTimeout(r, 200)); // any lane the gate failed to hold would have started by now
    expect(s.peak).toBe(2);
    // Release in waves until all 8 ran: delayed, never dropped, never above 2.
    await vi.waitFor(
      () => {
        s.holds.splice(0).forEach((h) => h());
        expect(provider.updatedImages.length + s.starts.length).toBeGreaterThanOrEqual(8);
        expect(s.starts.length).toBe(8);
      },
      { timeout: 5_000 },
    );
    expect(s.peak).toBe(2);
  });

  it("automatic recreates start at least the gap apart", async () => {
    const svc = svcWith({ autoGate: { gapMs: 150, pollMs: 10, maxWaitMs: 60 } });
    for (let i = 0; i < 2; i++) await makePod(svc, `owner${i}`);
    const s = holdRecreates();
    await svc.updateIdlePods("owner0", PIN, DWELL, IMAGE);
    await svc.updateIdlePods("owner1", PIN, DWELL, IMAGE);
    await vi.waitFor(() => expect(s.starts.length).toBe(2), { timeout: 5_000 });
    // The gap is between turns; each pod's handoff before its recreate adds a little jitter.
    expect(s.starts[1]! - s.starts[0]!).toBeGreaterThanOrEqual(100);
    s.holds.forEach((h) => h());
  });

  it("low box memory: the pod is not touched; a quiet box_busy deferral, no owner email", async () => {
    const onUpdateNeedsOwner = vi.fn(async () => undefined);
    const svc = svcWith({ onUpdateNeedsOwner });
    const id = await makePod(svc, "u1");
    provider.hostHealth = async () => ({ availMb: 4000 });
    const s = holdRecreates();
    await svc.updateIdlePods("u1", PIN, DWELL, IMAGE);
    await vi.waitFor(async () => expect((await store.listEvents(id)).some((e) => e.type === "update_deferred")).toBe(true), { timeout: 5_000 });
    const ev = (await store.listEvents(id)).find((e) => e.type === "update_deferred")!;
    expect(ev.meta).toMatchObject({ reason: "box_busy", touched: false });
    expect(s.starts).toEqual([]);
    expect((await store.get(id))?.updateQueuedSince).toBeNull();
    expect((await store.listEvents(id)).some((e) => e.type === "update_failed")).toBe(false);
    expect(onUpdateNeedsOwner).not.toHaveBeenCalled();
    // The rest of tonight is skipped at once (no second 20-minute wait per pod).
    const id2 = await makePod(svc, "u2");
    provider.hostHealth = async () => ({ availMb: 64_000 });
    await svc.updateIdlePods("u2", PIN, DWELL, IMAGE);
    await vi.waitFor(async () => expect((await store.listEvents(id2)).some((e) => e.type === "update_deferred")).toBe(true), { timeout: 5_000 });
    expect(s.starts).toEqual([]);
  });

  it("memory that recovers within the wait lets the update run", async () => {
    const svc = svcWith({ autoGate: { gapMs: 0, pollMs: 10, maxWaitMs: 5_000 } });
    await makePod(svc, "u1");
    let n = 0;
    provider.hostHealth = async () => ({ availMb: ++n < 3 ? 4000 : 32_000 });
    const s = holdRecreates();
    await svc.updateIdlePods("u1", PIN, DWELL, IMAGE);
    await vi.waitFor(() => expect(s.starts.length).toBe(1), { timeout: 5_000 });
    expect(n).toBeGreaterThanOrEqual(3);
    s.holds.forEach((h) => h());
  });

  it("the owner's single Update click starts at once even with 2 automatic recreates running", async () => {
    const svc = svcWith();
    for (let i = 0; i < 2; i++) await makePod(svc, `owner${i}`);
    const mine = await makePod(svc, "me");
    const s = holdRecreates();
    await svc.updateIdlePods("owner0", PIN, DWELL, IMAGE);
    await svc.updateIdlePods("owner1", PIN, DWELL, IMAGE);
    await vi.waitFor(() => expect(s.inFlight).toBe(2), { timeout: 5_000 });
    await svc.startPodImageUpdate("me", mine, IMAGE);
    await vi.waitFor(() => expect(s.inFlight).toBe(3), { timeout: 5_000 });
    s.holds.forEach((h) => h());
  });

  it("night bundle switches share the same limit of 2 across owners", async () => {
    const svc = svcWith();
    for (let i = 0; i < 4; i++) await makePod(svc, `owner${i}`, PIN);
    let inFlight = 0;
    let peak = 0;
    const holds: (() => void)[] = [];
    provider.applyBundle = (async () => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      await new Promise<void>((r) => holds.push(r));
      inFlight--;
      return { ok: true, bundleId: B.id, pushedParts: [] };
    }) as typeof provider.applyBundle;
    const runs = Array.from({ length: 4 }, (_, i) => svc.applyBundleToIdlePods(`owner${i}`, PIN, DWELL, B, (p) => p.bundleId !== B.id));
    await vi.waitFor(() => expect(peak).toBeGreaterThan(0), { timeout: 5_000 });
    await new Promise((r) => setTimeout(r, 200));
    expect(peak).toBe(2);
    await vi.waitFor(
      () => {
        holds.splice(0).forEach((h) => h());
        expect(inFlight).toBe(0);
      },
      { timeout: 5_000 },
    );
    expect((await Promise.all(runs)).flat()).toHaveLength(4);
    expect(peak).toBe(2);
  });

  it("the hung-update sweep never wakes one pod twice at once (overlapping sweeps)", async () => {
    const svc = svcWith();
    const id = await makePod(svc, "u1");
    await store.update(id, { status: "suspended", updatingSince: new Date(Date.now() - 60 * 60_000).toISOString(), updateStage: "stopping" });
    let wakes = 0;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    provider.wake = (async () => {
      wakes++;
      await gate;
      throw new Error("incus timed out");
    }) as typeof provider.wake;
    const a = svc.reconcileStuckUpdates();
    const b = svc.reconcileStuckUpdates();
    await new Promise((r) => setTimeout(r, 50));
    expect(wakes).toBe(1);
    release();
    await Promise.all([a, b]);
  });

  it("a box-to-box move is left alone: no hung-update wake, and the owner cannot wake it", async () => {
    const svc = svcWith();
    const id = await makePod(svc, "u1");
    await store.update(id, { status: "suspended", updatingSince: new Date(Date.now() - 60 * 60_000).toISOString(), updateStage: "moving", maintenanceKind: "move" });
    let wakes = 0;
    provider.wake = (async () => void wakes++) as unknown as typeof provider.wake;
    expect(await svc.reconcileStuckUpdates()).toEqual([]);
    await expect(svc.wake("u1", id)).rejects.toThrow(/moving/);
    expect(wakes).toBe(0);
    expect((await store.get(id))?.maintenanceKind).toBe("move");
  });

  describe("frozen pod (VM running, agent silent)", () => {
    async function frozenPod(svc: PodService): Promise<string> {
      const id = (await svc.launchPod("u1", "plain", { size: "s", ramCap: Infinity })).id;
      await svc.provisionPending();
      await store.update(id, { status: "running" });
      provider.forceStatus(id, "running");
      provider.agentReady = async () => false; // the VM runs, the guest never answers
      return id;
    }

    it("is force-restarted ONCE after 10 min; still frozen 10 min later → owner told once", async () => {
      const onPodFrozen = vi.fn(async () => undefined);
      const svc = svcWith({ onPodFrozen });
      const id = await frozenPod(svc);
      const restarts: string[] = [];
      provider.forceRestart = async (pid: string) => void restarts.push(pid);
      vi.useFakeTimers({ toFake: ["Date"] });
      await svc.reconcile(id);
      expect(restarts).toEqual([]); // not yet 10 min
      vi.setSystemTime(Date.now() + 11 * 60_000);
      await svc.reconcile(id);
      await vi.waitFor(() => expect(restarts).toEqual([id]));
      await vi.waitFor(async () => expect((await store.listEvents(id)).some((e) => e.type === "pod_auto_restarted")).toBe(true));
      await svc.reconcile(id);
      expect(restarts).toEqual([id]); // never a restart loop
      vi.setSystemTime(Date.now() + 11 * 60_000);
      await svc.reconcile(id);
      await svc.reconcile(id);
      expect(restarts).toEqual([id]); // still once within 2 h
      expect((await store.listEvents(id)).filter((e) => e.type === "pod_still_unresponsive")).toHaveLength(1);
      expect(onPodFrozen.mock.calls.map((c) => (c as unknown as [unknown, { stage: string }])[1].stage)).toEqual(["restarted", "still-frozen"]);
    });

    it("is NOT restarted while the box is unhealthy", async () => {
      const svc = svcWith();
      const id = await frozenPod(svc);
      const restarts: string[] = [];
      provider.forceRestart = async (pid: string) => void restarts.push(pid);
      provider.hostHealth = async () => ({ availMb: 2000 });
      vi.useFakeTimers({ toFake: ["Date"] });
      await svc.reconcile(id);
      vi.setSystemTime(Date.now() + 11 * 60_000);
      await svc.reconcile(id);
      await new Promise((r) => setTimeout(r, 50));
      expect(restarts).toEqual([]);
    });

    // ops-alert-noise: a restart that worked is silent, so a restart that never happens must still be told.
    it("not restarted (sick box) → onPodFrozen 'not-restarted' with the reason, once per freeze", async () => {
      const onPodFrozen = vi.fn(async () => undefined);
      const svc = svcWith({ onPodFrozen });
      const id = await frozenPod(svc);
      provider.forceRestart = async () => undefined;
      provider.hostHealth = async () => ({ availMb: 2000 });
      vi.useFakeTimers({ toFake: ["Date"] });
      await svc.reconcile(id);
      vi.setSystemTime(Date.now() + 11 * 60_000);
      await svc.reconcile(id);
      await svc.reconcile(id);
      const calls = onPodFrozen.mock.calls.map((c) => (c as unknown as [unknown, { stage: string; reason?: string }])[1]);
      expect(calls).toHaveLength(1);
      expect(calls[0].stage).toBe("not-restarted");
      expect(calls[0].reason).toMatch(/box is unhealthy/);
    });

    it("recovery reports how long the pod was frozen and whether Podway restarts frozen pods", async () => {
      const onPodUnresponsive = vi.fn(async () => undefined);
      const svc = svcWith({ onPodUnresponsive });
      const id = await frozenPod(svc);
      provider.forceRestart = async () => undefined;
      vi.useFakeTimers({ toFake: ["Date"] });
      await svc.reconcile(id);
      vi.setSystemTime(Date.now() + 41 * 60_000);
      await svc.reconcile(id);
      provider.agentReady = async () => true;
      await svc.reconcile(id);
      const infos = onPodUnresponsive.mock.calls.map((c) => (c as unknown as [unknown, { minutes: number; recovered: boolean; autoRestart: boolean }])[1]);
      expect(infos.map((i) => [i.recovered, i.autoRestart])).toEqual([[false, true], [true, true]]);
      expect(infos[1].minutes).toBeGreaterThanOrEqual(41);
    });

    it("opsAlertOnce: one per pod per key per 24 h, durable in pod events", async () => {
      const svc = svcWith();
      const id = await frozenPod(svc);
      vi.useFakeTimers({ toFake: ["Date"] });
      expect(await svc.opsAlertOnce(id, "health:disk-low")).toBe(true);
      expect(await svc.opsAlertOnce(id, "health:disk-low")).toBe(false);
      expect(await svc.opsAlertOnce(id, "health:rc-down")).toBe(true); // another problem
      // A gateway restart = a new service over the same store.
      expect(await svcWith().opsAlertOnce(id, "health:disk-low")).toBe(false);
      vi.setSystemTime(Date.now() + 24 * 3600_000 + 1);
      expect(await svc.opsAlertOnce(id, "health:disk-low")).toBe(true);
    });

    it("many pods frozen at once = the box, not the guests: nothing is restarted", async () => {
      const svc = svcWith();
      const ids = [await frozenPod(svc), await frozenPod(svc), await frozenPod(svc)];
      const restarts: string[] = [];
      provider.forceRestart = async (pid: string) => void restarts.push(pid);
      vi.useFakeTimers({ toFake: ["Date"] });
      for (const id of ids) await svc.reconcile(id);
      vi.setSystemTime(Date.now() + 11 * 60_000);
      for (const id of ids) await svc.reconcile(id);
      await new Promise((r) => setTimeout(r, 50));
      expect(restarts).toEqual([]);
    });
  });
});
