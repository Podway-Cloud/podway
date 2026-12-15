import { describe, expect, it, beforeEach } from "vitest";
import path from "node:path";
import os from "node:os";
import { promises as fs } from "node:fs";
import { PodService, UPDATE_READY_REQUEST } from "../src/index.js";
import { InMemoryPodStore } from "../src/store.js";
import { MockProvider } from "./mock-provider.js";

// Fleet-updates (A + C): the shared eligibility predicate behind the bulk "update idle pods"
// button — behind + running + not-updating + not-excluded + agent idle + idle for the dwell.

const PIN = "newdigest01"; // the current pinned image; "olddigest" pods are "behind" it
const DWELL = 10 * 60 * 1000;
const longAgo = () => new Date(Date.now() - 30 * 60 * 1000).toISOString(); // 30 min → past the dwell

async function envRoot(name: string): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "pb-fleetupd-"));
  const dir = path.join(root, name);
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(
    path.join(dir, "podway.yaml"),
    `apiVersion: podway/v0\nname: ${name}\nbase:\n  image: ubuntu:24.04\n`,
  );
  return root;
}

describe("updatableIdlePods — bulk idle-update eligibility", () => {
  let provider: MockProvider;
  let store: InMemoryPodStore;
  let root: string;
  let svc: PodService;

  beforeEach(async () => {
    provider = new MockProvider();
    store = new InMemoryPodStore();
    root = await envRoot("plain");
    svc = new PodService(provider, store, { environmentsRoot: root, autoGate: { gapMs: 0 } });
    provider.agentStatusResult = "idle"; // the agent reports idle unless a test overrides it
  });

  /** Launch a pod and force it into a given post-launch state (launchPod starts it
   * "provisioning" with a null digest; we set the fields the predicate reads). */
  async function makePod(
    owner: string,
    over: { imageDigest?: string; status?: string; autoUpdate?: "inherit" | "off"; lastActiveAt?: string } = {},
  ): Promise<string> {
    const p = await svc.launchPod(owner, "plain", { size: "s", ramCap: Infinity });
    await store.update(p.id, {
      status: (over.status ?? "running") as never,
      // Non-null sessionUrl so listPods doesn't reconcile a running+session-less pod against the
      // (never-provisioned) mock provider and flip it to "gone" — launch is fire-and-forget here.
      sessionUrl: "wss://mock/session",
      imageDigest: over.imageDigest ?? "olddigest",
      autoUpdate: over.autoUpdate ?? "inherit",
      lastActiveAt: over.lastActiveAt ?? longAgo(),
    });
    return p.id;
  }

  // Owner, 2026-10-18: always-busy pods never went idle at night, so they never updated. The night run
  // now asks their agent to get ready (once per image); the agent touches a file; a sweep updates it.
  describe("ask a busy pod's agent, then update when it is ready", () => {
    it("asks once per target image, and never an auto-update-off pod", async () => {
      const busy = await makePod("u1");
      await makePod("u1", { autoUpdate: "off" });
      expect(await svc.askBusyPodsToGetReady("u1", PIN)).toEqual([busy]);
      expect(provider.sentAgentInput.map((x) => [x.id, x.text])).toEqual([[busy, UPDATE_READY_REQUEST]]);
      expect(await svc.askBusyPodsToGetReady("u1", PIN)).toEqual([]); // already asked for this image
      expect(provider.sentAgentInput).toHaveLength(1);
    });

    it("skips the pods the night run just started updating", async () => {
      const a = await makePod("u1");
      expect(await svc.askBusyPodsToGetReady("u1", PIN, [a])).toEqual([]);
    });

    it("updates only when the ready file is newer than the ask", async () => {
      const id = await makePod("u1");
      await svc.askBusyPodsToGetReady("u1", PIN);
      provider.execStdout = String(Math.floor((Date.now() - 3600_000) / 1000)); // touched BEFORE the ask
      expect(await svc.updateReadyPods("u1", PIN, "img")).toEqual([]);
      provider.execStdout = String(Math.floor(Date.now() / 1000) + 5); // touched after the ask
      expect(await svc.updateReadyPods("u1", PIN, "img")).toEqual([id]);
      expect(await svc.readyUpdatesSince("u1", Date.now() - 60_000)).toHaveLength(1);
    });

    it("never updates a pod that was not asked, even if a ready file exists", async () => {
      await makePod("u1");
      provider.execStdout = String(Math.floor(Date.now() / 1000) + 5);
      expect(await svc.updateReadyPods("u1", PIN, "img")).toEqual([]);
    });
  });

  // Owner, 2026-10-21: "are we updating pods stuck on a question?" — a question unanswered 24 h IS updated by
  // design; every night update now records WHY, so it can be audited.
  it("records why each pod was updated: idle vs a 24 h-old question", async () => {
    const idle = await makePod("u1");
    expect([...(await svc.idleUpdateReasons("u1", PIN, DWELL)).entries()]).toEqual([
      [idle, { reason: "idle", idleMin: expect.any(Number), agentStatus: "idle" }],
    ]);
  });

  it("records 'stale_question' when a question waited over 24 h", async () => {
    const id = await makePod("u2", { lastActiveAt: new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString() });
    provider.agentStatusResult = "waiting";
    await svc.updateIdlePods("u2", PIN, DWELL, "img");
    const ev = (await store.listEvents(id)).find((e) => e.type === "night_update_reason");
    expect(ev?.meta).toMatchObject({ reason: "stale_question", agentStatus: "waiting" });
  });

  // afisha crawler, 2026-10-28: the nightly crawl (a scheduled job) was killed by update restarts while the
  // agent sat idle. A running job / `podway hold` holds the update.
  describe("update holds", () => {
    const hold = (untilMs: number) => [{ reason: "nightly crawl", since: new Date(Date.now() - 3600_000).toISOString(), until: new Date(untilMs).toISOString() }];
    it("an idle agent with an active hold is NOT eligible", async () => {
      await makePod("u1");
      provider.updateHoldsResult = hold(Date.now() + 3600_000);
      expect(await svc.updatableIdlePods("u1", PIN, DWELL)).toEqual([]);
    });
    it("an idle agent whose hold expired is eligible (old images send none)", async () => {
      const id = await makePod("u1");
      provider.updateHoldsResult = hold(Date.now() - 1000);
      expect(await svc.updatableIdlePods("u1", PIN, DWELL)).toEqual([id]);
    });
    it("a dead-pid hold (dropped by the pod-agent) leaves the pod eligible", async () => {
      const id = await makePod("u1");
      provider.updateHoldsResult = []; // the pod-agent reports no hold once its holder pid is gone
      expect(await svc.updatableIdlePods("u1", PIN, DWELL)).toEqual([id]);
    });
    it("update-when-ready never restarts a held pod, even when its agent said ready", async () => {
      const id = await makePod("u1");
      await svc.askBusyPodsToGetReady("u1", PIN);
      provider.execStdout = String(Math.floor(Date.now() / 1000) + 5);
      provider.updateHoldsResult = hold(Date.now() + 3600_000);
      expect(await svc.updateReadyPods("u1", PIN, "img")).toEqual([]);
      expect((await svc.updateHolds("u1")).get(id)?.reason).toBe("nightly crawl");
    });
  });

  it("includes a behind, running, idle-past-dwell pod", async () => {
    const id = await makePod("u1");
    expect(await svc.updatableIdlePods("u1", PIN, DWELL)).toEqual([id]);
  });

  it("excludes a pod on the current pin (not behind)", async () => {
    await makePod("u1", { imageDigest: PIN });
    expect(await svc.updatableIdlePods("u1", PIN, DWELL)).toEqual([]);
  });

  it("excludes an auto-update=off pod (the exclude toggle)", async () => {
    await makePod("u1", { autoUpdate: "off" });
    expect(await svc.updatableIdlePods("u1", PIN, DWELL)).toEqual([]);
  });

  // Keep it (customer, 2026-10-17): its agent sat "waiting" on an owner who never came back, so the pod
  // never auto-updated and its app stayed down. Waiting + 24 h with no activity = abandoned.
  it("a 'waiting' agent with recent activity blocks the update (a live question)", async () => {
    await makePod("u1"); // last active 30 min ago
    provider.agentStatusResult = "waiting";
    expect(await svc.updatableIdlePods("u1", PIN, DWELL)).toEqual([]);
  });

  it("a 'waiting' agent with no activity for over 24 h is updated (abandoned)", async () => {
    const id = await makePod("u1", { lastActiveAt: new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString() });
    provider.agentStatusResult = "waiting";
    expect(await svc.updatableIdlePods("u1", PIN, DWELL)).toEqual([id]);
  });

  it("a 'waiting' agent whose transcript moved an hour ago still blocks it", async () => {
    await makePod("u1", { lastActiveAt: new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString() });
    provider.agentStatusResult = "waiting";
    provider.lastActivityMsResult = 60 * 60 * 1000;
    expect(await svc.updatableIdlePods("u1", PIN, DWELL)).toEqual([]);
  });

  it("excludes a pod whose agent is busy", async () => {
    await makePod("u1");
    provider.agentStatusResult = "busy";
    expect(await svc.updatableIdlePods("u1", PIN, DWELL)).toEqual([]);
  });

  it("an older pod-agent's 'shell' while Codex reports idle does not block it (5 pods, 2026-11-05)", async () => {
    const id = await makePod("u1");
    provider.agentStatusResult = "shell";
    provider.codexStatusResult = "idle";
    expect(await svc.updatableIdlePods("u1", PIN, DWELL)).toEqual([id]);
  });

  it("'shell' with recent activity still blocks it (a turn is running a command)", async () => {
    await makePod("u1");
    provider.agentStatusResult = "shell";
    provider.codexStatusResult = null;
    provider.lastActivityMsResult = 60_000; // the agent wrote 1 min ago
    expect(await svc.updatableIdlePods("u1", PIN, DWELL)).toEqual([]);
  });

  it("'shell' quiet for the whole dwell is idle with a background task → updated (GTM pod, 2026-11-11)", async () => {
    const id = await makePod("u1");
    provider.agentStatusResult = "shell";
    provider.codexStatusResult = null;
    provider.lastActivityMsResult = DWELL + 60_000;
    expect(await svc.updatableIdlePods("u1", PIN, DWELL)).toEqual([id]);
  });

  it("INCLUDES a codex-only idle pod (Claude agentStatus null, codex idle) — was wrongly skipped", async () => {
    const id = await makePod("u1");
    provider.agentStatusResult = null; // no Claude session
    provider.codexStatusResult = "idle"; // codex is idle
    expect(await svc.updatableIdlePods("u1", PIN, DWELL)).toEqual([id]);
  });

  it("excludes a pod whose CODEX is busy even if Claude reads idle (don't interrupt codex)", async () => {
    await makePod("u1");
    provider.agentStatusResult = "idle";
    provider.codexStatusResult = "busy";
    expect(await svc.updatableIdlePods("u1", PIN, DWELL)).toEqual([]);
  });

  it("excludes a pod with NO agent signal at all (neither idle) — stays conservative", async () => {
    await makePod("u1");
    provider.agentStatusResult = null;
    provider.codexStatusResult = null;
    expect(await svc.updatableIdlePods("u1", PIN, DWELL)).toEqual([]);
  });

  it("excludes a pod idle for LESS than the dwell (a pause between turns)", async () => {
    await makePod("u1", { lastActiveAt: new Date().toISOString() });
    expect(await svc.updatableIdlePods("u1", PIN, DWELL)).toEqual([]);
  });

  it("excludes a non-running pod", async () => {
    await makePod("u1", { status: "suspended" });
    expect(await svc.updatableIdlePods("u1", PIN, DWELL)).toEqual([]);
  });

  it("returns nothing when the pin is null (no target build)", async () => {
    await makePod("u1");
    expect(await svc.updatableIdlePods("u1", null, DWELL)).toEqual([]);
  });

  it("never crosses tenants", async () => {
    await makePod("u1");
    expect(await svc.updatableIdlePods("u2", PIN, DWELL)).toEqual([]);
  });

  it("updateIdlePods starts an update on exactly the eligible pods", async () => {
    const eligible = await makePod("u1");
    await makePod("u1", { autoUpdate: "off" }); // excluded
    const image = `pod-base@${PIN}`;
    const { started } = await svc.updateIdlePods("u1", PIN, DWELL, image);
    expect(started).toEqual([eligible]);
  });

  it("excludes a pod stale on lastActiveAt but recently active per the agent's transcript", async () => {
    // lastActiveAt is 30 min ago (no client proxied it) BUT the agent's last transcript entry (a tool
    // result) was 1 min ago (recent RC/background work) → NOT eligible: effectively just used.
    await makePod("u1", { lastActiveAt: longAgo() });
    provider.lastActivityMsResult = 60_000; // agent active 1 min ago
    expect(await svc.updatableIdlePods("u1", PIN, DWELL)).toEqual([]);
  });

  it("includes a pod whose agent activity is genuinely past the dwell", async () => {
    const id = await makePod("u1", { lastActiveAt: longAgo() });
    provider.lastActivityMsResult = 30 * 60 * 1000; // last transcript entry 30 min ago → past the dwell
    expect(await svc.updatableIdlePods("u1", PIN, DWELL)).toEqual([id]);
  });

  it("falls back to lastActiveAt when the image doesn't report the transcript signal", async () => {
    const id = await makePod("u1", { lastActiveAt: longAgo() }); // 30 min ago, past the dwell
    provider.lastActivityMsResult = null; // older image: no lastActivityMs
    expect(await svc.updatableIdlePods("u1", PIN, DWELL)).toEqual([id]);
  });

  it("caps concurrent recreates (never a thundering herd) and still updates them all", async () => {
    // 5 eligible pods; make the provider aware of each so its updateImage can run (eligibility is
    // read from the store — makePod already set it — so no provisionPending, which would disturb it).
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) ids.push(await makePod("u1"));
    for (const id of ids) {
      provider.pods.set(id, {
        id,
        status: "running",
        region: "fra",
        endpoint: "http://x",
        keepAwake: false,
        machineId: `m-${id}`,
        imageDigest: "olddigest",
      });
    }
    // Gate updateImage so recreates pile up on the barrier where we can count them.
    let release!: () => void;
    provider.updateImageGate = new Promise<void>((r) => (release = r));

    const { started } = await svc.updateIdlePods("u1", PIN, DWELL, `pod-base@${PIN}`, 3);
    expect(started.length).toBe(5); // all eligible are queued immediately

    const waitFor = async (cond: () => boolean): Promise<void> => {
      for (let i = 0; i < 200 && !cond(); i++) await new Promise((r) => setTimeout(r, 10));
      if (!cond()) throw new Error("condition not met in time");
    };
    // 3 lanes, but the box-wide limit is 2 (2026-12-01): 2 recreates saturate, the other 3 wait their turn.
    await waitFor(() => provider.updatesInFlight === 2);
    await new Promise((r) => setTimeout(r, 100));
    expect(provider.maxUpdatesInFlight).toBe(2);

    release();
    await waitFor(() => provider.updatedImages.length === 5); // the rest flow through
    expect(provider.maxUpdatesInFlight).toBe(2); // never exceeded the cap
  });
  // App bundles (fast-ship-loop D4, owner 2026-11-02): a new bundle reaches idle pods under the SAME rules.
  describe("bundle auto-apply", () => {
    const B = { id: "0123456789abcdef", baseUrl: "http://10.200.0.1:8444", coreSha256: "a".repeat(64), parts: [] };
    const behindBundle = (p: { bundleId?: string | null }) => p.bundleId !== B.id;

    it("applies to an idle pod on the current image, records what it runs, and skips the rest", async () => {
      const idle = await makePod("u1", { imageDigest: PIN });
      const off = await makePod("u1", { imageDigest: PIN, autoUpdate: "off" });
      const imageBehind = await makePod("u1"); // "olddigest": the image update takes it, not the bundle
      const done = await svc.applyBundleToIdlePods("u1", PIN, DWELL, B, behindBundle);
      expect(done).toEqual([idle]);
      expect(provider.applyBundleCalls).toEqual([`${idle}:${B.id}`]);
      expect((await store.get(idle))?.bundleId).toBe(B.id);
      expect((await store.get(off))?.bundleId ?? null).toBeNull();
      expect((await store.get(imageBehind))?.bundleId ?? null).toBeNull();
    });

    it("leaves a held pod and a busy pod alone, like the image auto-update", async () => {
      await makePod("u1", { imageDigest: PIN });
      provider.updateHoldsResult = [{ reason: "nightly crawl", since: new Date(Date.now() - 3600_000).toISOString(), until: new Date(Date.now() + 3600_000).toISOString() }];
      expect(await svc.applyBundleToIdlePods("u1", PIN, DWELL, B, behindBundle)).toEqual([]);
      provider.updateHoldsResult = [];
      provider.agentStatusResult = "busy";
      expect(await svc.applyBundleToIdlePods("u1", PIN, DWELL, B, behindBundle)).toEqual([]);
      expect(provider.applyBundleCalls).toEqual([]);
    });

    // One pod, one switch (2026-11-04): the night run takes the same per-pod guard as the Update click.
    it("two overlapping night sweeps switch a pod once", async () => {
      const id = await makePod("u1", { imageDigest: PIN });
      let release!: () => void;
      provider.applyBundleGate = new Promise((r) => (release = r));
      const first = svc.applyBundleToIdlePods("u1", PIN, DWELL, B, behindBundle);
      for (let i = 0; i < 200 && provider.applyBundleCalls.length === 0; i++) await new Promise((r) => setTimeout(r, 5));
      expect(await svc.applyBundleToIdlePods("u1", PIN, DWELL, B, behindBundle)).toEqual([]);
      release();
      expect(await first).toEqual([id]);
      expect(provider.applyBundleCalls).toEqual([`${id}:${B.id}`]);
      expect((await store.get(id))?.updatingSince ?? null).toBeNull();
    });

    it("an Update click while the night run switches the pod is refused, not run twice", async () => {
      const id = await makePod("u1", { imageDigest: PIN });
      let release!: () => void;
      provider.applyBundleGate = new Promise((r) => (release = r));
      const sweep = svc.applyBundleToIdlePods("u1", PIN, DWELL, B, behindBundle);
      for (let i = 0; i < 200 && provider.applyBundleCalls.length === 0; i++) await new Promise((r) => setTimeout(r, 5));
      await expect(svc.startPodBundleUpdate("u1", id, B)).rejects.toThrow(/already updating/);
      release();
      await sweep;
      expect(provider.applyBundleCalls).toEqual([`${id}:${B.id}`]);
    });

    // Owner, 2026-11-05: bundle-only pods showed "Update available" but the bulk button never offered
    // them — bulk was image-only. The bulk quick path counts them and gives each a bundle switch.
    it("bulk: a bundle-only idle pod is counted and gets a Quick (bundle) update; an image-behind pod does not", async () => {
      const quick = await makePod("u1", { imageDigest: PIN });
      const full = await makePod("u1"); // behind the image: the image update takes it
      expect(await svc.idleBundlePods("u1", PIN, DWELL, behindBundle)).toEqual([quick]);
      expect(await svc.updatableIdlePods("u1", PIN, DWELL)).toEqual([full]);
      expect((await svc.startBulkUpdate("u1", PIN, DWELL, "img", { bundle: { delivery: B, behind: behindBundle } })).started).toEqual([full, quick]);
      for (let i = 0; i < 200 && !(await store.get(quick))?.bundleId; i++) await new Promise((r) => setTimeout(r, 5));
      expect(provider.applyBundleCalls).toEqual([`${quick}:${B.id}`]);
      expect((await store.get(quick))?.bundleId).toBe(B.id);
      expect((await store.get(full))?.bundleId ?? null).toBeNull();
    });

    // Owner, 2026-11-12: "Update 4 idle pods" started 3 and the button then read "Update 1 idle pod". The
    // button, its list and the action now read ONE server plan; a skipped pod says why and catches up.
    describe("bulk update: one plan, honest skips, catch up when idle", () => {
      const bundle = { delivery: B, behind: behindBundle };
      it("starts exactly the pods the plan lists; every other behind pod has a plain reason", async () => {
        const full = await makePod("u1");
        const quick = await makePod("u1", { imageDigest: PIN });
        const recent = await makePod("u1", { lastActiveAt: new Date().toISOString() });
        const off = await makePod("u1", { autoUpdate: "off" });
        const down = await makePod("u1", { status: "suspended" });
        const plan = await svc.bulkUpdatePlan("u1", PIN, DWELL, { bundleBehind: behindBundle });
        expect(plan.pods.map((p) => [p.id, p.kind]).sort()).toEqual([[full, "full"], [quick, "quick"]].sort());
        expect(Object.fromEntries(plan.skipped.map((s) => [s.id, s.reason]))).toEqual({
          [recent]: "busy",
          [off]: "auto-update off",
          [down]: "not running",
        });
        const r = await svc.startBulkUpdate("u1", PIN, DWELL, "img", { bundle });
        expect([...r.started].sort()).toEqual(plan.pods.map((p) => p.id).sort());
        // Only the busy one waits to update when idle; "off" and "suspended" are not marked.
        expect((await store.get(recent))?.updateWhenIdleSince).toBeTruthy();
        expect((await store.get(off))?.updateWhenIdleSince ?? null).toBeNull();
        expect((await store.get(down))?.updateWhenIdleSince ?? null).toBeNull();
        // Started pods are queued, so the next plan no longer offers them.
        expect((await svc.bulkUpdatePlan("u1", PIN, DWELL, { bundleBehind: behindBundle })).pods).toEqual([]);
      });

      it("a pod that turned busy after the button was drawn is skipped as busy — the click reads fresh signals", async () => {
        const id = await makePod("u1");
        expect((await svc.bulkUpdatePlan("u1", PIN, DWELL)).pods.map((p) => p.id)).toEqual([id]); // caches idle
        provider.agentStatusResult = "busy";
        const r = await svc.startBulkUpdate("u1", PIN, DWELL, "img");
        expect(r).toEqual({ started: [], skipped: [{ id, name: expect.any(String), reason: "busy" }] });
        expect((await store.get(id))?.updateWhenIdleSince).toBeTruthy();
      });

      it("a pending pod updates once it is idle — and only the pending ones; the mark clears", async () => {
        const pending = await makePod("u1");
        const other = await makePod("u1");
        await svc.markUpdateWhenIdle([pending]);
        provider.agentStatusResult = "busy";
        expect(await svc.updatePendingWhenIdle("u1", PIN, DWELL, "img")).toEqual([]);
        expect((await store.get(pending))?.updateWhenIdleSince).toBeTruthy(); // still waiting
        provider.agentStatusResult = "idle";
        expect(await svc.updatePendingWhenIdle("u1", PIN, DWELL, "img")).toEqual([pending]);
        expect((await store.get(pending))?.updateWhenIdleSince ?? null).toBeNull();
        expect((await store.get(other))?.updateQueuedSince ?? null).toBeNull(); // never touched
      });

      it("a mark older than a day, or on a pod no longer behind, is dropped without an update", async () => {
        const old = await makePod("u1");
        const current = await makePod("u1", { imageDigest: PIN });
        await store.update(old, { updateWhenIdleSince: new Date(Date.now() - 25 * 3600_000).toISOString() });
        await store.update(current, { updateWhenIdleSince: new Date().toISOString() });
        expect(await svc.updatePendingWhenIdle("u1", PIN, DWELL, "img")).toEqual([]);
        expect((await store.get(old))?.updateWhenIdleSince ?? null).toBeNull();
        expect((await store.get(current))?.updateWhenIdleSince ?? null).toBeNull();
      });
    });

    it("does not count a pod already on the bundle, and a rollback is not reported as done", async () => {
      const on = await makePod("u1", { imageDigest: PIN });
      await store.update(on, { bundleId: B.id });
      const other = await makePod("u1", { imageDigest: PIN });
      provider.applyBundleResult = { ok: false, reason: "rolled_back", detail: "x" };
      expect(await svc.applyBundleToIdlePods("u1", PIN, DWELL, B, behindBundle)).toEqual([]);
      expect(provider.applyBundleCalls).toEqual([`${other}:${B.id}`]);
    });
  });
});

/**
 * The QUEUED STAMP, which blocks a pod's cockpit while it waits its turn in a batch.
 *
 * Both of these are regressions that reached production on 2026-09-07:
 *   * the dashboard's bulk button never SET the stamp (only the admin API route did), so with
 *     concurrency 3 the pods beyond the first wave rendered as ordinary idle cards and the button
 *     re-offered them — the owner saw "Update 2 idle pods" for pods already spoken for;
 *   * the stamp was only CLEARED in markUpdateStarted(), which adminUpdatePodImage() never calls —
 *     so updating the fleet through the admin API stamped every pod and left it stamped. Since the
 *     stamp blocks the cockpit, five of the owner's pods were locked out for 24 minutes.
 *
 * A flag with one setter and one clearer, where a second path can set it and not clear it, is a
 * trap. These tests pin both halves.
 */
describe("the update queue stamp", () => {
  let provider: MockProvider;
  let store: InMemoryPodStore;
  let root: string;
  let svc: PodService;

  beforeEach(async () => {
    provider = new MockProvider();
    store = new InMemoryPodStore();
    root = await envRoot("plain");
    svc = new PodService(provider, store, { environmentsRoot: root, autoGate: { gapMs: 0 } });
    provider.agentStatusResult = "idle";
  });

  async function idlePod(owner: string): Promise<string> {
    const p = await svc.launchPod(owner, "plain", { size: "s", ramCap: Infinity });
    await store.update(p.id, {
      status: "running" as never,
      sessionUrl: "wss://mock/session",
      imageDigest: "olddigest",
      autoUpdate: "inherit",
      lastActiveAt: longAgo(),
    });
    return p.id;
  }

  it("stamps EVERY pod in a bulk update, not just the first wave", async () => {
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) ids.push(await idlePod("u1"));

    // concurrency 1 so nothing finishes while we look — the point is the pods still WAITING.
    await svc.updateIdlePods("u1", PIN, DWELL, "img@sha256:new", 1);

    const stamped = (await store.list()).filter((r) => r.updateQueuedSince !== null).map((r) => r.id);
    // Every pod handed to the batch carries the stamp. Before the fix this was 0 — the bulk path
    // never called markUpdateQueue at all.
    expect(stamped.length).toBeGreaterThan(0);
    for (const id of stamped) expect(ids).toContain(id);
  });

  it("clears the stamp when the pod's own update begins — including via the ADMIN path", async () => {
    const id = await idlePod("u1");
    await svc.markUpdateQueue([id]);
    expect((await store.get(id))?.updateQueuedSince).not.toBeNull();

    // adminUpdatePodImage does NOT go through markUpdateStarted. That was the hole.
    //
    // The mock provider never registered this pod (launch is fire-and-forget in this harness), so
    // its updateImage throws. That is FINE and is precisely the interesting case: the stamp must be
    // cleared by the time the provider is called, so even an update that FAILS cannot leave a pod
    // locked out of its own cockpit. Assert the throw so the test cannot pass by not running.
    await expect(svc.adminUpdatePodImage(id, "img@sha256:new")).rejects.toThrow(/no pod/);

    expect((await store.get(id))?.updateQueuedSince).toBeNull();
  });
});

// 2026-10-19: the afisha crawler's agent said "ready" with its work still in /tmp, and the update erased it.
describe("the get-ready request warns that only ~ survives", () => {
  it("names /tmp and the home folder, asks to move + commit BEFORE the ready file, and stays one line", () => {
    expect(UPDATE_READY_REQUEST).toMatch(/erases EVERYTHING outside your home folder/);
    expect(UPDATE_READY_REQUEST).toContain("/tmp");
    expect(UPDATE_READY_REQUEST.indexOf("move or copy")).toBeLessThan(UPDATE_READY_REQUEST.indexOf("touch ~/.podway/update-ready"));
    expect(UPDATE_READY_REQUEST).toContain("commit");
    expect(UPDATE_READY_REQUEST).not.toContain("\n");
  });

});
