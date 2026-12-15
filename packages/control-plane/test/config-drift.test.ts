import { describe, it, expect, beforeEach } from "vitest";
import path from "node:path";
import os from "node:os";
import { promises as fs } from "node:fs";
import { fileURLToPath } from "node:url";
import { PodService } from "../src/service.js";
import { InMemoryPodStore } from "../src/store.js";
import { MockProvider } from "./mock-provider.js";

// Auto-sync config on drift (replaces the manual "Sync config" button): the reconcile sweep compares
// a running pod's stored config_hash against the env's current resolved layer and re-delivers in place
// when they differ. Semantics under test: null → baseline silently; stale → deliver + record + emit;
// equal → nothing. See PodService.reconcileConfigDrift.

const environmentsRoot = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
  "environments",
);
const ENV = "nextjs-starter";

describe("reconcile — auto-sync config on drift", () => {
  let provider: MockProvider;
  let store: InMemoryPodStore;
  let svc: PodService;

  beforeEach(() => {
    provider = new MockProvider();
    store = new InMemoryPodStore();
    svc = new PodService(provider, store, { environmentsRoot });
  });

  /** A pod the PROVIDER knows about and reports running (so reconcile runs its running-block). */
  async function runningPod(owner = "u1"): Promise<string> {
    const rec = await svc.launchPod(owner, ENV);
    await svc.provisionPending(); // worker builds it on the provider → provider reports running
    await store.update(rec.id, { sessionUrl: "wss://mock/session" }); // onboarded (avoids the extra reconcile churn)
    return rec.id;
  }

  it("BASELINES a fresh pod (config_hash null) WITHOUT delivering", async () => {
    const id = await runningPod();
    expect((await store.get(id))!.configHash).toBeNull();

    await svc.reconcile(id);

    // No delivery, no event — the pod already booted with this layer.
    expect(provider.refreshConfigCalls).toHaveLength(0);
    const refreshedEvents = (await store.listEvents(id)).filter((e) => e.type === "config_refreshed");
    expect(refreshedEvents).toHaveLength(0);
    // But the hash is now recorded, so future drift can be detected.
    expect((await store.get(id))!.configHash).toBeTruthy();
  });

  it("DELIVERS + records + emits when the stored hash is stale (real drift)", async () => {
    const id = await runningPod();
    await svc.reconcile(id); // baseline
    const baseline = (await store.get(id))!.configHash!;
    expect(baseline).toBeTruthy();

    // Simulate the env layer having changed since last delivery: the stored hash no longer matches.
    await store.update(id, { configHash: "stale-deadbeef" });
    await svc.reconcile(id);

    expect(provider.refreshConfigCalls).toHaveLength(1);
    expect(provider.refreshConfigCalls[0].id).toBe(id);
    const ev = (await store.listEvents(id)).find((e) => e.type === "config_refreshed");
    expect(ev?.meta?.auto).toBe(true);
    // The hash converges back to the real current layer (== the baseline we captured).
    expect((await store.get(id))!.configHash).toBe(baseline);
  });

  it("does NOTHING when the pod is already in sync", async () => {
    const id = await runningPod();
    await svc.reconcile(id); // baseline → in sync
    await svc.reconcile(id);
    await svc.reconcile(id);
    expect(provider.refreshConfigCalls).toHaveLength(0);
  });

  it("does not auto-sync a NON-running pod", async () => {
    const rec = await svc.launchPod("u1", ENV);
    await svc.provisionPending();
    await store.update(rec.id, { configHash: "stale-deadbeef" });
    // reconcile trusts the PROVIDER's status — put the pod to sleep there so it reports suspended.
    await provider.sleep(rec.id);
    await svc.reconcile(rec.id);
    expect(provider.refreshConfigCalls).toHaveLength(0);
  });

  // The env tree is baked into the gateway image, so the sweep must not re-read + re-parse it for every
  // running pod on every pass (~10-15% of gateway CPU, 2026-12-04 profile). It reuses the resolved layer;
  // an explicit refresh (or a new process) resolves fresh.
  it("reuses the resolved layer across sweeps instead of re-reading the env from disk", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "pb-cfgcache-"));
    const envDir = path.join(root, "plain");
    await fs.mkdir(path.join(envDir, ".claude"), { recursive: true });
    await fs.writeFile(path.join(envDir, "podway.yaml"), "apiVersion: podway/v0\nname: plain\nbase:\n  image: ubuntu:24.04\n");
    const rule = path.join(envDir, ".claude", "CLAUDE.md");
    await fs.writeFile(rule, "v1\n");
    svc = new PodService(provider, store, { environmentsRoot: root });
    const rec = await svc.launchPod("u1", "plain", { size: "s" });
    await svc.provisionPending();
    await store.update(rec.id, { sessionUrl: "wss://mock/session" });
    await svc.reconcile(rec.id); // baseline
    const baseline = (await store.get(rec.id))!.configHash;

    await fs.writeFile(rule, "v2\n"); // only a new process / explicit refresh may see this
    await svc.reconcile(rec.id);
    expect(provider.refreshConfigCalls).toHaveLength(0);
    expect((await store.get(rec.id))!.configHash).toBe(baseline);

    // A fresh service (= a gateway deploy, or a test resetting the cache) resolves from disk again.
    const fresh = new PodService(provider, store, { environmentsRoot: root });
    await fresh.reconcile(rec.id);
    expect(provider.refreshConfigCalls).toHaveLength(1);
    expect((await store.get(rec.id))!.configHash).not.toBe(baseline);
  });
});
