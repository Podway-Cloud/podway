import { describe, expect, it, beforeEach } from "vitest";
import path from "node:path";
import os from "node:os";
import { promises as fs } from "node:fs";
import { PodService, type PodServiceConfig } from "../src/index.js";
import { InMemoryPodStore } from "../src/store.js";
import { MockProvider } from "./mock-provider.js";

// App bundles (fast-ship-loop D4): the service records what a pod runs only when the switch landed.

const B = { id: "0123456789abcdef", baseUrl: "http://10.200.0.1:8444", coreSha256: "a".repeat(64), parts: [] };

async function envRoot(): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "pb-bundle-svc-"));
  await fs.mkdir(path.join(root, "plain"), { recursive: true });
  await fs.writeFile(path.join(root, "plain", "podway.yaml"), "apiVersion: podway/v0\nname: plain\nbase:\n  image: ubuntu:24.04\n");
  return root;
}

describe("PodService.applyPodBundle", () => {
  let provider: MockProvider;
  let store: InMemoryPodStore;
  let svc: PodService;
  let id: string;
  beforeEach(async () => {
    provider = new MockProvider();
    store = new InMemoryPodStore();
    svc = new PodService(provider, store, { environmentsRoot: await envRoot() });
    id = (await svc.launchPod("u1", "plain", { size: "s" })).id;
    await store.update(id, { status: "running" as never });
  });

  it("stores the bundle the pod now runs and records bundle_applied", async () => {
    expect((await svc.applyPodBundle("u1", id, B)).ok).toBe(true);
    expect((await store.get(id))?.bundleId).toBe(B.id);
    expect((await store.listEvents(id)).map((e) => e.type)).toContain("bundle_applied");
  });

  it("keeps the old bundle on a rollback and records bundle_failed with the reason", async () => {
    await store.update(id, { bundleId: "fedcba9876543210" });
    provider.applyBundleResult = { ok: false, reason: "rolled_back", detail: "did not come back" };
    expect(await svc.applyPodBundle("u1", id, B)).toMatchObject({ ok: false, reason: "rolled_back" });
    expect((await store.get(id))?.bundleId).toBe("fedcba9876543210");
    const ev = (await store.listEvents(id)).find((e) => e.type === "bundle_failed");
    expect(ev?.meta).toMatchObject({ bundle: B.id, reason: "rolled_back" });
  });

  it("refuses another owner's pod", async () => {
    await expect(svc.applyPodBundle("someone-else", id, B)).rejects.toThrow();
    expect(provider.applyBundleCalls).toHaveLength(0);
  });

  // The owner's Update click on a bundle-only update: the image update's progress contract, unchanged.
  const settle = async () => {
    for (let n = 0; n < 50 && (await store.get(id))?.updatingSince; n++) await new Promise((r) => setTimeout(r, 5));
  };
  it("startPodBundleUpdate shows as updating, then ends with an `updated` event", async () => {
    provider.applyBundleResult = null;
    const slow = provider.applyBundle.bind(provider);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    provider.applyBundle = async (...a) => (await gate, slow(...a));
    await svc.startPodBundleUpdate("u1", id, B);
    expect((await svc.podUpdateProgress("u1", id)).active).toBe(true);
    release();
    await settle();
    expect(await svc.podUpdateProgress("u1", id)).toMatchObject({ active: false, error: null });
    expect((await store.get(id))?.bundleId).toBe(B.id);
    expect((await store.listEvents(id)).map((e) => e.type)).toEqual(expect.arrayContaining(["update_started", "updated"]));
  });
  it("a quick update asks the agent for its handoff BEFORE the switch (owner, 2026-11-11)", async () => {
    const order: string[] = [];
    const exec = provider.exec.bind(provider);
    provider.exec = async (pid, cmd) => {
      if (cmd.join(" ").includes("tmux")) order.push("handoff");
      return exec(pid, cmd);
    };
    const apply = provider.applyBundle.bind(provider);
    provider.applyBundle = async (...a) => (order.push("switch"), apply(...a));
    await svc.startPodBundleUpdate("u1", id, B);
    await settle();
    expect(order[0]).toBe("handoff");
    expect(order).toContain("switch");
    const steps = (await store.get(id))?.operation?.steps.map((s) => s.key);
    expect(steps?.slice(0, 2)).toEqual(["handoff", "switch"]);
  });

  it("startPodBundleUpdate reports a rollback in plain words through the usual failure line", async () => {
    provider.applyBundleResult = { ok: false, reason: "rolled_back", detail: "x" };
    await svc.startPodBundleUpdate("u1", id, B);
    await settle();
    expect((await svc.podUpdateProgress("u1", id)).error).toBe("The new version did not start, so your pod went back to the version it had.");
  });
});

// democratic-tick, 2026-11-29: a pod created on the 0.8.128 image while bundle 0.8.136 was current ran the
// image's older app files (missed a shipped fix) until someone clicked Update. A new pod now takes it once.
describe("a just-provisioned pod takes the current bundle", () => {
  let provider: MockProvider;
  let store: InMemoryPodStore;
  const make = async (latest: PodServiceConfig["latestBundleFor"], local = false) => {
    provider = new MockProvider();
    store = new InMemoryPodStore();
    const where = local ? { providers: { local: provider }, defaultProviderName: "local" } : {};
    return new PodService(provider, store, { environmentsRoot: await envRoot(), latestBundleFor: latest, ...where });
  };
  const settled = async (id: string) => {
    for (let n = 0; n < 100; n++) {
      if ((await store.listEvents(id)).some((e) => e.type === "bundle_applied" || e.type === "bundle_failed")) return;
      await new Promise((r) => setTimeout(r, 5));
    }
  };

  it("a pod whose image is behind gets the bundle applied once", async () => {
    const asked: unknown[] = [];
    const svc = await make(async (p) => (asked.push(p.imageDigest), B));
    const { id } = await svc.launchPod("u1", "plain");
    await svc.provisionPending();
    await settled(id);
    expect(provider.applyBundleCalls).toEqual([`${id}:${B.id}`]);
    expect((await store.get(id))?.bundleId).toBe(B.id);
    expect((await store.listEvents(id)).filter((e) => e.type === "bundle_applied")).toHaveLength(1);
    expect(asked).toEqual([(await store.get(id))?.imageDigest]); // asked about the image it booted on
    await svc.provisionPending(); // nothing left to provision → no second switch
    expect(provider.applyBundleCalls).toHaveLength(1);
  });

  it("a pod already on the current bundle is left alone", async () => {
    const svc = await make(async () => null);
    const { id } = await svc.launchPod("u1", "plain");
    await svc.provisionPending();
    await new Promise((r) => setTimeout(r, 30));
    expect(provider.applyBundleCalls).toHaveLength(0);
    expect((await store.get(id))?.status).toBe("running");
  });

  it("a failed switch leaves the pod running and logs bundle_failed", async () => {
    const svc = await make(async () => B);
    provider.applyBundleResult = { ok: false, reason: "rolled_back", detail: "did not come back" };
    const { id } = await svc.launchPod("u1", "plain");
    await svc.provisionPending();
    await settled(id);
    const after = await store.get(id);
    expect(after?.status).toBe("running");
    expect(after?.bundleId ?? null).toBeNull();
    expect((await store.listEvents(id)).find((e) => e.type === "bundle_failed")?.meta).toMatchObject({ bundle: B.id, reason: "rolled_back" });
  });

  it("a self-host (local) pod is skipped", async () => {
    const svc = await make(async () => B, true);
    const { id } = await svc.launchPod("u1", "plain");
    await svc.provisionPending();
    await new Promise((r) => setTimeout(r, 30));
    expect(await store.get(id)).toMatchObject({ provider: "local", status: "running" });
    expect(provider.applyBundleCalls).toHaveLength(0);
  });
});
