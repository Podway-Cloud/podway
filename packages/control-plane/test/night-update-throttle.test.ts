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
    provider.pods.set(p.id, { id: p.id, status: "running", region: "fra", endpoint: null, keepAwake: false, imageDigest: digest });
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

  describe("night limits (2026-12-25)", () => {
    const deferred = async (id: string) => (await store.listEvents(id)).filter((e) => e.type === "update_deferred");

    it("a busy box defers only its own pods; the other box still updates", async () => {
      const phx = new MockProvider();
      phx.agentStatusResult = "idle";
      const svc = svcWith({ providers: { "incus-phx": phx } });
      const here = [await makePod(svc, "u1"), await makePod(svc, "u1")];
      const there = await makePod(svc, "u2");
      await store.update(there, { provider: "incus-phx" });
      phx.pods.set(there, provider.pods.get(there)!);
      provider.hostHealth = async () => ({ availMb: 4000 });
      phx.hostHealth = async () => ({ availMb: 64_000 });
      expect(await (await svc.updateIdlePods("u1", PIN, DWELL, IMAGE)).done).toEqual([]);
      expect(await deferred(here[0]!)).toHaveLength(1);
      expect(await (await svc.updateIdlePods("u2", PIN, DWELL, IMAGE)).done).toEqual([there]);
      expect(await deferred(there)).toEqual([]);
    });

    it("a box that is still being waited on holds no slot of the other box", async () => {
      const phx = new MockProvider();
      phx.agentStatusResult = "idle";
      const svc = svcWith({ providers: { "incus-phx": phx }, autoGate: { gapMs: 0, pollMs: 10, maxWaitMs: 2_000 } });
      for (let i = 0; i < 3; i++) await makePod(svc, "u1");
      const there = await makePod(svc, "u2");
      await store.update(there, { provider: "incus-phx" });
      phx.pods.set(there, provider.pods.get(there)!);
      let sick = true;
      provider.hostHealth = async () => ({ availMb: sick ? 4000 : 64_000 });
      const u1 = await svc.updateIdlePods("u1", PIN, DWELL, IMAGE);
      await new Promise((r) => setTimeout(r, 30));
      expect(await (await svc.updateIdlePods("u2", PIN, DWELL, IMAGE)).done).toEqual([there]);
      expect(provider.updatedImages).toEqual([]); // box 1 was still waiting
      sick = false;
      expect(await u1.done).toHaveLength(3);
    });

    it("one night updates at most the cap per box; the rest are neither queued nor failed and go the next night", async () => {
      const svc = svcWith({ nightMaxPerBox: 2 });
      const a = [await makePod(svc, "u1"), await makePod(svc, "u1"), await makePod(svc, "u1")];
      const b = await makePod(svc, "u2", PIN); // bundle only
      const run = await svc.updateIdlePods("u1", PIN, DWELL, IMAGE, 3, { night: "2026-12-26" });
      expect(run.started).toHaveLength(2);
      expect(run.waiting).toHaveLength(1);
      const left = run.waiting[0]!;
      expect(a).toContain(left);
      expect((await store.get(left))?.updateQueuedSince ?? null).toBeNull();
      expect(await run.done).toHaveLength(2);
      expect((await store.listEvents(left)).filter((e) => /update/.test(e.type))).toEqual([]);
      // The cap is the box's, not the owner's, and a bundle switch counts too.
      provider.applyBundle = (async () => ({ ok: true, bundleId: B.id, pushedParts: [] })) as typeof provider.applyBundle;
      const bundle = (night: string) => svc.applyBundleToIdlePods("u2", PIN, DWELL, B, (p) => p.bundleId !== B.id, 3, { night });
      expect(await bundle("2026-12-26")).toEqual([]);
      expect(await (await svc.updateIdlePods("u1", PIN, DWELL, IMAGE, 3, { night: "2026-12-27" })).done).toEqual([left]);
      expect(await bundle("2026-12-27")).toEqual([b]);
    });

    it("the owner's bulk click is not counted or capped", async () => {
      const svc = svcWith({ nightMaxPerBox: 0 });
      const id = await makePod(svc, "u1");
      expect((await svc.startBulkUpdate("u1", PIN, DWELL, IMAGE)).started).toEqual([id]);
      await vi.waitFor(() => expect(provider.updatedImages).toHaveLength(1));
    });

    it("`only` limits the run to the named pods", async () => {
      const svc = svcWith();
      await makePod(svc, "u1");
      const mine = await makePod(svc, "u1");
      const run = await svc.updateIdlePods("u1", PIN, DWELL, IMAGE, 3, { only: new Set([mine]) });
      expect([run.started, run.waiting]).toEqual([[mine], []]);
      await run.done;
    });

    it("no new start once the owner's window is over: no queued badge, no event, no pause", async () => {
      const svc = svcWith();
      const ids = [await makePod(svc, "u1"), await makePod(svc, "u1"), await makePod(svc, "u1")];
      const s = holdRecreates();
      let open = true;
      const run = await svc.updateIdlePods("u1", PIN, DWELL, IMAGE, 1, { mayStart: () => open });
      await vi.waitFor(() => expect(s.starts.length).toBe(1), { timeout: 5_000 });
      open = false;
      s.holds.forEach((h) => h()); // the one that runs is finished, not cut off
      const updated = await run.done;
      expect(updated).toHaveLength(1);
      expect(s.starts.length).toBe(1);
      for (const id of ids.filter((x) => !updated.includes(x))) {
        expect((await store.get(id))?.updateQueuedSince ?? null).toBeNull();
        expect((await store.listEvents(id)).filter((e) => /^update/.test(e.type))).toEqual([]);
      }
      const other = await makePod(svc, "u2");
      const next = await svc.updateIdlePods("u2", PIN, DWELL, IMAGE);
      await vi.waitFor(() => expect(s.starts.length).toBe(2), { timeout: 5_000 });
      s.holds.forEach((h) => h());
      expect(await next.done).toEqual([other]);
    });

    it("a high host load per core defers the update; an unknown load does not", async () => {
      const svc = svcWith();
      const id = await makePod(svc, "u1");
      provider.hostHealth = async () => ({ availMb: 64_000, loadPerCore: 14 }); // 343 on 24 threads
      expect(await (await svc.updateIdlePods("u1", PIN, DWELL, IMAGE)).done).toEqual([]);
      expect((await deferred(id))[0]!.meta).toMatchObject({ reason: "box_busy", error: "the box load is 14.0 per core" });
      const svc2 = svcWith();
      provider.hostHealth = async () => ({ availMb: 64_000, loadPerCore: null });
      expect(await (await svc2.updateIdlePods("u1", PIN, DWELL, IMAGE)).done).toEqual([id]);
    });

    it("an overloaded gateway holds automatic starts, never the owner's click", async () => {
      const svc = svcWith({ autoHold: () => "the gateway is slow" });
      const id = await makePod(svc, "u1");
      expect(await (await svc.updateIdlePods("u1", PIN, DWELL, IMAGE)).done).toEqual([]);
      expect((await deferred(id))[0]!.meta).toMatchObject({ reason: "box_busy", error: "the gateway is slow" });
      await svc.startPodImageUpdate("u1", id, IMAGE);
      await vi.waitFor(() => expect(provider.updatedImages).toHaveLength(1));
    });
  });

  describe("still idle when the pod's turn comes", () => {
    /** Picks while the box is busy (so the pod waits), runs `meanwhile`, then lets the turn come. */
    async function waitThen<T>(start: () => Promise<T>, meanwhile: () => unknown): Promise<T> {
      let sick = true;
      provider.hostHealth = async () => ({ availMb: sick ? 4000 : 64_000 });
      const run = await start();
      await new Promise((r) => setTimeout(r, 30));
      await meanwhile();
      sick = false;
      return run;
    }
    const slow = { autoGate: { gapMs: 0, pollMs: 10, maxWaitMs: 5_000 } };
    const image = (svc: PodService) => () => svc.updateIdlePods("u1", PIN, DWELL, IMAGE);
    const untouched = async (id: string) => {
      expect(provider.updatedImages).toEqual([]);
      expect((await store.get(id))?.updateQueuedSince ?? null).toBeNull();
      expect((await store.listEvents(id)).filter((e) => /^update/.test(e.type))).toEqual([]);
    };

    it("image: an agent that began to work after the pick is not updated", async () => {
      const svc = svcWith(slow);
      const id = await makePod(svc, "u1");
      const run = await waitThen(image(svc), () => (provider.agentStatusResult = "busy"));
      expect(run.started).toEqual([id]);
      expect(await run.done).toEqual([]);
      await untouched(id);
    });

    it("bundle: an agent that began to work after the pick is not switched", async () => {
      const svc = svcWith(slow);
      const id = await makePod(svc, "u1", PIN);
      const run = await waitThen(
        async () => ({ done: svc.applyBundleToIdlePods("u1", PIN, DWELL, B, (p) => p.bundleId !== B.id) }),
        () => (provider.agentStatusResult = "busy"),
      );
      expect(await run.done).toEqual([]);
      expect(provider.applyBundleCalls).toEqual([]);
      await untouched(id);
    });

    it("a dashboard probe already under way, with an old answer, does not count", async () => {
      const svc = svcWith(slow);
      const id = await makePod(svc, "u1");
      const probe = provider.podHealth.bind(provider);
      let answer!: () => void;
      const run = await waitThen(image(svc), async () => {
        const old = await probe(); // read while idle
        let first = true;
        provider.podHealth = (async () => {
          if (!first) return probe();
          first = false;
          await new Promise<void>((r) => (answer = r));
          return old;
        }) as typeof provider.podHealth;
        void svc.ownerLiveSignals("u1", { maxAgeMs: 0 });
        await vi.waitFor(() => expect(answer).toBeTypeOf("function"));
        provider.agentStatusResult = "busy";
        setTimeout(answer, 50);
      });
      expect(await run.done).toEqual([]);
      await untouched(id);
    });

    it("no answer from the pod (thrown, or reported unreachable) means no start", async () => {
      for (const broken of [async () => Promise.reject(new Error("timed out")), async () => ({ agents: [], issues: [], reachable: false })]) {
        const svc = svcWith(slow);
        const id = await makePod(svc, "u1");
        await store.update(id, { lastActiveAt: new Date(Date.now() - 48 * 3600_000).toISOString() }); // "abandoned" by the unknown-status rule
        const probe = provider.podHealth;
        const run = await waitThen(image(svc), () => (provider.podHealth = broken as never));
        expect(await run.done).toEqual([]);
        await untouched(id);
        provider.podHealth = probe;
        await store.update(id, { autoUpdate: "off" });
      }
    });

    it("an unread transcript on an old image (no activity in its health) means no start", async () => {
      const svc = svcWith(slow);
      const id = await makePod(svc, "u1");
      const run = await waitThen(image(svc), () => (provider.exec = async () => Promise.reject(new Error("timed out"))));
      expect(await run.done).toEqual([]);
      await untouched(id);
    });

    it("asks only the pod whose turn it is", async () => {
      const svc = svcWith(slow);
      const id = await makePod(svc, "u1");
      const other = await makePod(svc, "u1", PIN);
      const asked: string[] = [];
      const probe = provider.podHealth.bind(provider);
      const run = await waitThen(image(svc), () => {
        provider.podHealth = (async (pid: string) => (asked.push(pid), probe())) as typeof provider.podHealth;
      });
      expect(await run.done).toEqual([id]);
      expect(asked).toContain(id);
      expect(asked).not.toContain(other);
    });

    it("a skipped pod leaves its slot and the 60 s gap to the next one", async () => {
      const svc = svcWith({ autoGate: { gapMs: 60_000, pollMs: 10, maxWaitMs: 5_000 } });
      await makePod(svc, "u1");
      const next = await makePod(svc, "u2");
      const run = await waitThen(image(svc), () => (provider.agentStatusResult = "busy"));
      expect(await run.done).toEqual([]);
      provider.agentStatusResult = "idle";
      expect(await (await svc.updateIdlePods("u2", PIN, DWELL, IMAGE)).done).toEqual([next]);
    });

    it("update when idle: a pod found busy at its turn keeps its first mark, so the sweep tries again", async () => {
      const svc = svcWith(slow);
      const id = await makePod(svc, "u1");
      const mark = new Date(Date.now() - 3600_000).toISOString();
      await store.update(id, { updateWhenIdleSince: mark });
      await waitThen(
        () => svc.updatePendingWhenIdle("u1", PIN, DWELL, IMAGE),
        () => (provider.agentStatusResult = "busy"),
      );
      await vi.waitFor(async () => expect((await store.get(id))?.updateQueuedSince ?? null).toBeNull());
      expect((await store.get(id))?.updateWhenIdleSince).toBe(mark);
      expect(provider.updatedImages).toEqual([]);
    });

    it("the owner's bulk click is not asked again: it updates what it picked, as before", async () => {
      const svc = svcWith();
      for (let i = 0; i < 3; i++) await makePod(svc, "u1");
      const s = holdRecreates();
      expect((await svc.startBulkUpdate("u1", PIN, DWELL, IMAGE)).started).toHaveLength(3);
      provider.agentStatusResult = "busy";
      await vi.waitFor(() => {
        s.holds.splice(0).forEach((h) => h());
        expect(s.starts).toHaveLength(3);
      });
    });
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

    // 2026-12-25: a user had turned pod-agent off; one restart every 2 h added up to 71 of them.
    it("stops after 3 restarts in a row that did not help, also after a gateway restart, until it answers", async () => {
      const id = await frozenPod(svcWith());
      const restarts: string[] = [];
      provider.forceRestart = async (pid: string) => void restarts.push(pid);
      vi.useFakeTimers({ toFake: ["Date"] });
      const reasons: (string | undefined)[] = [];
      const onPodFrozen = async (_: unknown, i: { reason?: string }) => void reasons.push(i.reason);
      // One freeze per round, each seen by a new gateway process (its memory of restarts is gone).
      const freeze = async (rounds: number) => {
        for (let i = 0; i < rounds; i++) {
          const svc = svcWith({ onPodFrozen });
          await svc.reconcile(id);
          vi.setSystemTime(Date.now() + 11 * 60_000);
          await svc.reconcile(id);
          await new Promise((r) => setTimeout(r, 20));
          vi.setSystemTime(Date.now() + 3 * 3600_000);
        }
      };
      await freeze(5);
      expect(restarts).toHaveLength(3);
      expect(reasons.filter((r) => /3 restarts in a row did not help/.test(r ?? ""))).toHaveLength(2); // rounds 4 + 5
      provider.agentReady = async () => true;
      await svcWith().reconcile(id); // it answers: "running" is recorded
      provider.agentReady = async () => false;
      await freeze(1);
      expect(restarts).toHaveLength(4);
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
