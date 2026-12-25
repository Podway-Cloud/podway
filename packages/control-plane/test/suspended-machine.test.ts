import { randomUUID } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PodService } from "../src/service.js";
import { InMemoryPodStore } from "../src/store.js";
import type { PodRecord } from "../src/types.js";
import { MockProvider } from "./mock-provider.js";

// suspend-archive step 1: a pod suspended for 3 days loses its machine, never its home; a resume builds it again.
const environmentsRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "environments");
const DAY = 24 * 3600_000;
const RUN = { minAgeMs: 3 * DAY, limit: 10 };

let provider: MockProvider;
let store: InMemoryPodStore;
let svc: PodService;
let failed: string[];

beforeEach(() => {
  provider = new MockProvider();
  store = new InMemoryPodStore();
  failed = [];
  svc = new PodService(provider, store, {
    environmentsRoot,
    defaultProviderName: "incus",
    onResumeFailed: async (p) => void failed.push(p.id),
  });
});

const launch = async (owner = "u") => {
  const { id } = await svc.launchPod(owner, "nextjs-starter");
  await svc.provisionPending();
  return id;
};
const suspended = async (owner = "u") => {
  const id = await launch(owner);
  await svc.sleep(owner, id);
  return id;
};
/** The sweep, `days` after now. */
const sweep = (days: number, over: object = {}) => svc.dropSuspendedMachines({ ...RUN, now: Date.now() + days * DAY, ...over });
const get = async (id: string) => (await store.get(id)) as PodRecord;
const types = async (id: string) => (await store.listEvents(id)).map((e) => e.type);
const settled = (id: string) => vi.waitFor(async () => expect((await get(id)).updatingSince).toBeNull());

describe("the sweep that removes machines", () => {
  it("waits 3 days, then removes the machine and nothing else", async () => {
    const id = await suspended();
    expect(await sweep(2.9)).toEqual([]);
    expect(provider.machinesDropped).toEqual([]);
    expect(await sweep(3.1)).toEqual([id]);
    expect(provider.destroyed).toEqual([]); // destroy() deletes the home
    expect(await get(id)).toMatchObject({ status: "suspended", imageDigest: null, updatingSince: null });
    expect((await get(id)).machineDroppedAt).toBeTruthy();
    expect(await sweep(4)).toEqual([]); // once
  });

  it("counts from the LATEST suspend", async () => {
    const id = await suspended();
    const at = (d: number) => new Date(Date.now() + d * DAY).toISOString();
    await store.appendEvent({ id: randomUUID(), meta: null, podId: id, ownerId: "u", type: "running", at: at(1) });
    await store.appendEvent({ id: randomUUID(), meta: null, podId: id, ownerId: "u", type: "suspended", at: at(2) });
    expect(await sweep(4)).toEqual([]);
    expect(await sweep(5.1)).toEqual([id]);
  });

  it("a pod whose log does not say when it was suspended starts the 3 days now", async () => {
    const id = await launch();
    provider.forceStatus(id, "suspended");
    await store.update(id, { status: "suspended" });
    expect(await sweep(30)).toEqual([]);
    expect((await store.listEvents(id)).at(-1)).toMatchObject({ type: "suspended", meta: { reason: "reconciled" } });
    expect(await sweep(3.1)).toEqual([id]);
  });

  it("never touches a running, resizing or self-host pod, or one off the list", async () => {
    const running = await launch("a");
    const busy = await suspended("b");
    await store.update(busy, { updatingSince: new Date().toISOString(), maintenanceKind: "resize" });
    const local = await suspended("c");
    await store.update(local, { provider: "local" });
    const queued = await suspended("e");
    await store.update(queued, { updateQueuedSince: new Date().toISOString() });
    const other = await suspended("d");
    expect(await sweep(9, { only: new Set([running, busy, local, queued]) })).toEqual([]);
    expect(provider.machinesDropped).toEqual([]);
    expect((await get(other)).machineDroppedAt ?? null).toBeNull();
  });

  it("removes at most `limit` per run", async () => {
    await suspended("a");
    await suspended("b");
    expect(await sweep(4, { limit: 1 })).toHaveLength(1);
  });

  it("keeps a pod whose environment is gone: it could not be built again", async () => {
    const id = await suspended();
    await store.update(id, { environmentName: "no-such-env" });
    expect(await sweep(4)).toEqual([]);
  });

  it("a refused or failed delete leaves a normal suspended pod", async () => {
    const id = await suspended();
    provider.refuseDrop = true;
    expect(await sweep(4)).toEqual([]);
    expect((await get(id)).machineDroppedAt).toBeNull();
    provider.refuseDrop = false;
    provider.failDrop = "box busy";
    expect(await sweep(4)).toEqual([]);
    expect((await get(id)).machineDroppedAt).toBeNull();
    await svc.wake("u", id);
    expect(provider.rebuilt).toEqual([]); // a plain start
  });

  it("the mark is written BEFORE the delete, so a crash in between never reads as gone", async () => {
    const id = await suspended();
    let marked: unknown;
    provider.onDrop = async () => void (marked = (await get(id)).machineDroppedAt);
    await sweep(4);
    expect(marked).toBeTruthy();
  });
});

describe("a suspended pod without a machine", () => {
  let id: string;
  beforeEach(async () => {
    id = await suspended();
    await sweep(4);
    expect(provider.pods.has(id)).toBe(false);
  });

  it("reconcile leaves it suspended, not gone", async () => {
    expect((await svc.reconcile(id)).status).toBe("suspended");
    expect((await get(id)).status).toBe("suspended");
  });

  it("resume builds it again with the owner's settings, and it runs", async () => {
    await store.update(id, { previewPublic: true });
    const r = await svc.wake("u", id);
    expect(r).toMatchObject({ status: "waking", maintenanceKind: "resume" });
    expect(r.operation?.kind).toBe("resume");
    await settled(id);
    expect(await get(id)).toMatchObject({ status: "running", machineDroppedAt: null, maintenanceKind: null, imageDigest: "sha256:test" });
    expect(provider.rebuilt[0]).toMatchObject({ id, specPatch: { previewPublic: true } });
    expect(await types(id)).toContain("machine_rebuilt");
  });

  it("a failed build leaves it suspended and resumable, with its home", async () => {
    provider.failCreate = "no space";
    await svc.wake("u", id);
    await settled(id);
    expect((await get(id)).status).toBe("suspended");
    expect((await get(id)).machineDroppedAt).toBeTruthy();
    expect(provider.destroyed).toEqual([]);
    expect(failed).toEqual([id]);
    expect((await svc.podUpdateProgress("u", id)).error).toMatch(/files are safe/);
    provider.failCreate = undefined;
    await svc.wake("u", id);
    await settled(id);
    expect((await get(id)).status).toBe("running");
  });

  it("two resumes at once build one machine", async () => {
    await Promise.all([svc.wake("u", id), svc.wake("u", id)]);
    await settled(id);
    expect(provider.rebuilt).toHaveLength(1);
  });

  it("deleting it while it is being built does not bring it back", async () => {
    let go!: () => void;
    provider.onRebuild = () => new Promise<void>((r) => (go = r));
    await svc.wake("u", id);
    await vi.waitFor(() => expect(provider.rebuilt).toHaveLength(1));
    await svc.destroy("u", id);
    go();
    await vi.waitFor(() => expect(provider.machinesDropped).toEqual([id, id]));
    expect(await store.get(id)).toBeNull();
  });

  it("a build whose process died goes back to suspended, never to running", async () => {
    provider.onRebuild = () => new Promise<void>(() => undefined); // never answers
    await svc.wake("u", id);
    const old = new Date(Date.now() - 3600_000).toISOString();
    const rec = await get(id);
    await store.update(id, { updatingSince: old, operation: { ...rec.operation!, startedAt: old, steps: [{ key: "recreate", state: "active", startedAt: old }] } });
    await svc.reconcileStuckUpdates();
    expect(await get(id)).toMatchObject({ status: "suspended", updatingSince: null });
    expect((await get(id)).machineDroppedAt).toBeTruthy();
  });

  it("a resize only records the size; an image update is refused", async () => {
    await svc.resizePod("u", id, "l");
    expect(provider.resized).toEqual([]);
    expect(await get(id)).toMatchObject({ status: "suspended", size: "l" });
    await expect(svc.startPodImageUpdate("u", id, "img")).rejects.toThrow(/when you resume/);
    expect((await get(id)).updatingSince).toBeNull();
  });

  it("a payment resumes it through the same build", async () => {
    await store.update(id, { nonpaymentSuspendedAt: new Date().toISOString() });
    expect(await svc.resumeFromNonpayment(id)).toBe(true);
    await vi.waitFor(async () => expect((await get(id)).status).toBe("running"));
    expect((await get(id)).nonpaymentSuspendedAt).toBeNull();
  });
});

describe("a resume and the sweep at the same time", () => {
  it("a resume during the delete ends running on one machine", async () => {
    const id = await suspended();
    let first = true;
    provider.onDrop = async () => {
      if (!first) return;
      first = false;
      await svc.wake("u", id);
    };
    await sweep(4);
    await settled(id);
    expect((await get(id)).status).toBe("running");
    expect(provider.pods.get(id)?.status).toBe("running");
  });

  it("a plain start that finds the machine just removed builds it", async () => {
    const id = await suspended();
    const wake = provider.wake.bind(provider);
    provider.wake = async (pid) => {
      provider.wake = wake;
      await sweep(4); // the sweep wins between the check and the start
      throw new Error("not found");
    };
    await svc.wake("u", id);
    await settled(id);
    expect((await get(id)).status).toBe("running");
    expect(provider.rebuilt).toHaveLength(1);
  });
  it("a plain start that beats the delete leaves a pod with its machine", async () => {
    const id = await suspended();
    // The resume read the row just before the sweep marked it, and started the machine first.
    const wake = provider.wake.bind(provider);
    provider.wake = async (pid) => {
      await store.update(pid, { machineDroppedAt: new Date().toISOString() });
      return wake(pid);
    };
    await svc.wake("u", id);
    expect(await get(id)).toMatchObject({ status: "waking", machineDroppedAt: null });
  });
});
