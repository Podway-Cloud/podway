import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { PodService, DESTROY_RETRY_MS } from "../src/service.js";
import { InMemoryPodStore } from "../src/store.js";
import { MockProvider } from "./mock-provider.js";

// QA "Delete does not delete" (2026-11-23): Delete 3 s after Resume. destroy() wrote "destroying" and
// force-stopped the VM; a reconcile that had read the row as "waking" just before saw the stopped VM and
// wrote "suspended" over it. Incus's delete failed half-way, so the pod came back suspended, for good.
const environmentsRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "environments");

let provider: MockProvider;
let store: InMemoryPodStore;
let svc: PodService;
let id: string;

beforeEach(async () => {
  provider = new MockProvider();
  store = new InMemoryPodStore();
  svc = new PodService(provider, store, { environmentsRoot, defaultProviderName: "incus" });
  id = (await svc.launchPod("u", "nextjs-starter")).id;
  await svc.provisionPending();
  await svc.sleep("u", id);
  await svc.wake("u", id); // just resumed: the row reads "waking"
  expect((await store.get(id))?.status).toBe("waking");
});
afterEach(() => vi.useRealTimers());

describe("Delete while the pod is waking", () => {
  it("a reconcile that read the pod before Delete never overwrites 'destroying'; the pod ends destroyed", async () => {
    // The reconcile reads the row ("waking"), then stalls on the provider call.
    let releaseRead!: () => void;
    const readGate = new Promise<void>((r) => (releaseRead = r));
    const getPod = provider.getPod.bind(provider);
    provider.getPod = async (pid) => (await readGate, getPod(pid));
    const reconciling = svc.reconcile(id);

    // Delete: the teardown force-stops the VM first, then is slow to finish.
    let releaseTeardown!: () => void;
    const teardownGate = new Promise<void>((r) => (releaseTeardown = r));
    let stopped!: () => void;
    const vmStopped = new Promise<void>((r) => (stopped = r));
    const destroy = provider.destroy.bind(provider);
    provider.destroy = async (pid) => {
      provider.forceStatus(pid, "suspended");
      stopped();
      await teardownGate;
      return destroy(pid);
    };
    const deleting = svc.destroy("u", id);
    await vmStopped;

    releaseRead();
    await reconciling;
    expect((await store.get(id))?.status).toBe("destroying"); // NOT "suspended"
    // …and a later reconcile (cockpit poll, sweep) leaves it alone too.
    await svc.reconcile(id);
    expect((await store.get(id))?.status).toBe("destroying");

    releaseTeardown();
    await deleting;
    expect(await store.get(id)).toBeNull();
    expect(provider.destroyed).toContain(id);
  });

  it("a teardown that fails half-way is retried and the pod ends destroyed, not stuck", async () => {
    vi.useFakeTimers();
    const destroy = provider.destroy.bind(provider);
    let calls = 0;
    provider.destroy = async (pid) => {
      if (++calls === 1) {
        provider.forceStatus(pid, "suspended"); // stopped, root disk gone, instance record kept
        throw new Error("incus DELETE /1.0/instances/x: operation failed");
      }
      return destroy(pid);
    };
    const deleting = svc.destroy("u", id);
    await vi.advanceTimersByTimeAsync(DESTROY_RETRY_MS);
    await expect(deleting).resolves.toBeUndefined();
    expect(calls).toBe(2);
    expect(await store.get(id)).toBeNull();
  });
});
