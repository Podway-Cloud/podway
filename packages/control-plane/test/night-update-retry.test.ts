import { describe, expect, it, beforeEach } from "vitest";
import path from "node:path";
import os from "node:os";
import { promises as fs } from "node:fs";
import { PodService } from "../src/index.js";
import { InMemoryPodStore } from "../src/store.js";
import { classifyEvent, updateFailureSuperseded } from "../src/incidents.js";
import { MockProvider } from "./mock-provider.js";

// 2026-11-30 01:12–01:24 UTC: the night run failed 14 pods on `incus GET … timed out after 30000ms` (box
// overloaded) BEFORE any pod was stopped. Each got a critical "A pod update failed" banner and no retry.

const PIN = "newdigest01";
const DWELL = 10 * 60 * 1000;
const RAW = "incus GET /1.0/instances/christian-dormouse-68b4: timed out after 30000ms";
const UNTOUCHED = "The update did not start. Your pod still runs the old version.";

const waitFor = async (cond: () => boolean | Promise<boolean>): Promise<void> => {
  for (let i = 0; i < 300; i++) {
    if (await cond()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error("condition not met in time");
};

describe("automatic updates that fail are retried quietly; the owner is told only when it matters", () => {
  let provider: MockProvider;
  let store: InMemoryPodStore;
  let svc: PodService;
  let told: { pod: string; issue: string; oldVersion: boolean }[];

  beforeEach(async () => {
    provider = new MockProvider();
    store = new InMemoryPodStore();
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "pb-nightretry-"));
    await fs.mkdir(path.join(root, "plain"));
    await fs.writeFile(path.join(root, "plain", "podway.yaml"), "apiVersion: podway/v0\nname: plain\nbase:\n  image: ubuntu:24.04\n");
    told = [];
    svc = new PodService(provider, store, {
      environmentsRoot: root,
      autoUpdateRetryDelayMs: 0,
      leftOffRecheckMs: 0,
      autoGate: { gapMs: 0 },
      onUpdateNeedsOwner: async (p, i) => void told.push({ pod: p.id, issue: i.issue, oldVersion: i.oldVersion }),
    });
    provider.agentStatusResult = "idle";
  });

  async function makePod(over: { imageDigest?: string } = {}): Promise<string> {
    const p = await svc.launchPod("u1", "plain", { size: "s", ramCap: Infinity });
    provider.pods.set(p.id, { id: p.id, status: "running", region: "fra", endpoint: null, keepAwake: false, imageDigest: "olddigest" });
    await store.update(p.id, {
      status: "running" as never,
      sessionUrl: "wss://mock/session",
      imageDigest: over.imageDigest ?? "olddigest",
      autoUpdate: "inherit",
      lastActiveAt: new Date(Date.now() - 30 * 60_000).toISOString(),
    });
    return p.id;
  }

  /** updateImage fails `n` times before the pod is touched (no stage reported), then works. */
  function failBeforeStop(n: number): void {
    const real = provider.updateImage.bind(provider);
    let left = n;
    provider.updateImage = async (...a: Parameters<MockProvider["updateImage"]>) => {
      if (left-- > 0) throw new Error(RAW);
      return real(...a);
    };
  }

  const types = async (id: string) => (await store.listEvents(id)).map((e) => e.type);

  it("night run: a failure before the stop is a quiet update_deferred, retried once after the batch", async () => {
    const id = await makePod();
    failBeforeStop(1);
    await svc.updateIdlePods("u1", PIN, DWELL, `pod-base@${PIN}`);
    await waitFor(async () => (await types(id)).includes("updated"));
    const ev = await store.listEvents(id);
    expect(ev.map((e) => e.type)).not.toContain("update_failed");
    const deferred = ev.filter((e) => e.type === "update_deferred");
    expect(deferred).toHaveLength(1);
    expect(deferred[0]!.meta).toMatchObject({ error: RAW, attempt: 1, touched: false });
    // Quiet: never a banner.
    const inc = classifyEvent("update_deferred", deferred[0]!.meta);
    expect(inc.unplanned).toBe(false);
    expect(inc.severity).toBe("info");
    expect((await svc.podUpdateProgress("u1", id)).error).toBeNull();
    expect(told).toEqual([]);
  });

  it("night run: two failures in one night → two deferred events (attempt 1, 2), still no banner, no email", async () => {
    const id = await makePod();
    failBeforeStop(5);
    await svc.updateIdlePods("u1", PIN, DWELL, `pod-base@${PIN}`);
    await waitFor(async () => (await types(id)).filter((t) => t === "update_deferred").length === 2);
    await waitFor(async () => !(await store.get(id))?.updatingSince);
    const ev = await store.listEvents(id);
    expect(ev.filter((e) => e.type === "update_deferred").map((e) => e.meta?.attempt)).toEqual([1, 2]);
    expect(ev.map((e) => e.type)).not.toContain("update_failed");
    expect(provider.pods.get(id)?.status).toBe("running");
    expect(told).toEqual([]);
  });

  it("the third night in a row that fails emails the owner once; a fourth failure the same day does not", async () => {
    const id = await makePod();
    const ago = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();
    await store.appendEvent({ id: "u0", podId: id, ownerId: "u1", type: "updated", at: ago(96), meta: {} });
    await store.appendEvent({ id: "d1", podId: id, ownerId: "u1", type: "update_deferred", at: ago(48), meta: { attempt: 1 } });
    await store.appendEvent({ id: "d1b", podId: id, ownerId: "u1", type: "update_deferred", at: ago(47.8), meta: { attempt: 2 } });
    await store.appendEvent({ id: "d2", podId: id, ownerId: "u1", type: "update_deferred", at: ago(24), meta: { attempt: 1 } });
    failBeforeStop(5);
    await svc.updateIdlePods("u1", PIN, DWELL, `pod-base@${PIN}`);
    await waitFor(async () => (await types(id)).filter((t) => t === "update_deferred").length === 5);
    await waitFor(async () => !(await store.get(id))?.updatingSince);
    expect(told).toEqual([{ pod: id, issue: "update-keeps-failing", oldVersion: true }]);
    expect((await types(id)).filter((t) => t === "update_attention")).toHaveLength(1);
  });

  it("two failed nights are not enough to email", async () => {
    const id = await makePod();
    await store.appendEvent({ id: "d1", podId: id, ownerId: "u1", type: "update_deferred", at: new Date(Date.now() - 24 * 3600_000).toISOString(), meta: { attempt: 1 } });
    failBeforeStop(5);
    await svc.updateIdlePods("u1", PIN, DWELL, `pod-base@${PIN}`);
    await waitFor(async () => (await types(id)).filter((t) => t === "update_deferred").length === 3);
    await waitFor(async () => !(await store.get(id))?.updatingSince);
    expect(told).toEqual([]);
  });

  it("a failure that leaves the pod off emails the owner at once (owner-started too)", async () => {
    const id = await makePod();
    provider.updateImage = async (_id: string, _img: string, onStage?: (s: string) => void) => {
      onStage?.("stopping");
      provider.pods.set(id, { ...provider.pods.get(id)!, status: "suspended" });
      throw new Error("recreate blew up");
    };
    provider.wake = async () => {
      throw new Error("box overloaded");
    };
    await svc.startPodImageUpdate("u1", id, `pod-base@${PIN}`);
    await waitFor(async () => (await types(id)).includes("update_failed"));
    await waitFor(() => told.length > 0);
    expect(told).toEqual([{ pod: id, issue: "update-left-pod-off", oldVersion: false }]);
  });

  // 2026-12-01 night: 12 owners (customers too) were emailed "did not start again — click Resume" while
  // every one of those pods was running: the restart call threw, the pod came up anyway (or had rolled back).
  for (const raw of [
    "Latest app files took longer than its 180 s limit, so it was stopped. Your pod was started again on its previous version.",
    "guest agent not ready after start",
    "context deadline exceeded",
  ]) {
    it(`restart threw but the pod is running on the re-check → no email (${raw.slice(0, 30)}…)`, async () => {
      const id = await makePod();
      provider.updateImage = async (_id: string, _img: string, onStage?: (s: string) => void) => {
        onStage?.("stopping");
        throw new Error(raw);
      };
      provider.wake = async () => {
        throw new Error(raw);
      };
      await svc.startPodImageUpdate("u1", id, `pod-base@${PIN}`);
      await waitFor(async () => (await types(id)).includes("update_failed"));
      await new Promise((r) => setTimeout(r, 50)); // let the (0 ms) re-check run
      expect(told).toEqual([]);
      expect(await types(id)).not.toContain("update_attention");
    });
  }

  it("two failure paths for the same pod at the same moment → ONE email (BigBlueButton got two)", async () => {
    const id = await makePod();
    provider.pods.set(id, { ...provider.pods.get(id)!, status: "suspended" });
    const rec = (await store.get(id))!;
    const tell = (svc as unknown as { tellOwnerAboutUpdate: (...a: unknown[]) => Promise<void> }).tellOwnerAboutUpdate.bind(svc);
    await Promise.all([tell(rec, "update-left-pod-off", "x", false), tell(rec, "update-left-pod-off", "x", false)]);
    expect(told).toHaveLength(1);
    expect((await types(id)).filter((t) => t === "update_attention")).toHaveLength(1);
  });

  it("owner-started failure: update_failed with a plain message; the raw provider error stays in meta only", async () => {
    const id = await makePod();
    failBeforeStop(1);
    await svc.startPodImageUpdate("u1", id, `pod-base@${PIN}`);
    await waitFor(async () => (await types(id)).includes("update_failed"));
    const ev = (await store.listEvents(id)).find((e) => e.type === "update_failed")!;
    expect(ev.meta).toMatchObject({ error: RAW, touched: false });
    const p = await svc.podUpdateProgress("u1", id);
    expect(p.error).toBe(UNTOUCHED);
    expect(p.error).not.toContain("incus");
    expect(told).toEqual([]); // the pod still runs; the owner is looking at the cockpit
  });

  it("the cockpit's failure line ignores a dismissed failure and one followed by a resize", async () => {
    const id = await makePod();
    const at = (m: number) => new Date(Date.now() - m * 60_000).toISOString();
    await store.appendEvent({ id: "f1", podId: id, ownerId: "u1", type: "update_failed", at: at(30), meta: { error: RAW } });
    expect((await svc.podUpdateProgress("u1", id)).error).not.toContain("incus"); // never the raw text
    await store.appendEvent({ id: "r1", podId: id, ownerId: "u1", type: "resize_started", at: at(10), meta: {} });
    await store.appendEvent({ id: "r2", podId: id, ownerId: "u1", type: "resized", at: at(9), meta: {} });
    expect((await svc.podUpdateProgress("u1", id)).error).toBeNull();

    const id2 = await makePod();
    await store.appendEvent({ id: "f2", podId: id2, ownerId: "u1", type: "update_failed", at: at(30), meta: { error: RAW } });
    await store.dismissEvent("f2");
    expect((await svc.podUpdateProgress("u1", id2)).error).toBeNull();
  });

  it("bundle night run: a failed switch is update_deferred, never update_failed", async () => {
    const B = { id: "0123456789abcdef", baseUrl: "http://x", coreSha256: "a".repeat(64), parts: [] };
    const id = await makePod({ imageDigest: PIN });
    provider.applyBundleResult = { ok: false, reason: "refused", detail: RAW };
    await svc.applyBundleToIdlePods("u1", PIN, DWELL, B, (p) => p.bundleId !== B.id);
    const ev = await store.listEvents(id);
    expect(ev.map((e) => e.type)).not.toContain("update_failed");
    expect(ev.find((e) => e.type === "update_deferred")?.meta).toMatchObject({ kind: "bundle", touched: false });
  });
});

describe("the cockpit banner for an update failure", () => {
  const ev = (type: string, at: string) => ({ type, at });
  it("stops once a later update succeeded", () => {
    const fail = ev("update_failed", "2026-11-30T01:15:00Z");
    expect(updateFailureSuperseded(fail, [fail])).toBe(false);
    expect(updateFailureSuperseded(fail, [fail, ev("updated", "2026-11-30T02:00:00Z")])).toBe(true);
    expect(updateFailureSuperseded(fail, [fail, ev("updated", "2026-11-29T02:00:00Z")])).toBe(false);
  });
});
