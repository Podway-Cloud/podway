import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createTestDb, user } from "@podway/db";
import { FakeProvider } from "@podway/provider";
import { PodService } from "../src/service.js";
import { DrizzlePodStore } from "../src/drizzle-store.js";
import path from "node:path";
import { fileURLToPath } from "node:url";

const envRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "environments");

describe("activation milestones are pod events, recorded once per pod", () => {
  let svc: PodService;
  let provider: FakeProvider;
  let store: DrizzlePodStore;
  let close: () => Promise<void>;

  beforeEach(async () => {
    const t = await createTestDb();
    close = t.close;
    await t.db.insert(user).values([
      { id: "u", name: "u", email: "u@example.com" },
      { id: "other", name: "o", email: "o@example.com" },
    ]);
    provider = new FakeProvider();
    store = new DrizzlePodStore(t.db);
    svc = new PodService(provider, store, { environmentsRoot: envRoot });
  });
  afterEach(async () => close());

  const count = async (id: string, type: string) => (await store.listEvents(id)).filter((e) => e.type === type).length;

  it("agent_first_message: once the signed-in agent reports the owner's first turn, across reconciles and restarts", async () => {
    const pod = await svc.launchPod("u", "nextjs-starter");
    await svc.provisionPending();
    await store.update(pod.id, { authedAt: new Date().toISOString() });
    await svc.reconcile(pod.id);
    expect(await count(pod.id, "agent_first_message")).toBe(0); // no owner turn yet
    provider.fakeFirstOwnerTurnMs = 60_000;
    await Promise.all([svc.reconcile(pod.id), svc.reconcile(pod.id)]);
    await svc.reconcile(pod.id);
    // A new process (gateway restart) checks the timeline, not its memory.
    await new PodService(provider, store, { environmentsRoot: envRoot }).reconcile(pod.id);
    const ev = (await store.listEvents(pod.id)).filter((e) => e.type === "agent_first_message");
    expect(ev).toHaveLength(1);
    expect(typeof ev[0]!.meta?.at).toBe("string");
  });

  it("agent_first_message is not recorded before the agent signed in", async () => {
    const pod = await svc.launchPod("u", "nextjs-starter");
    await svc.provisionPending();
    await store.update(pod.id, { authedAt: null });
    ((provider as unknown as { pods: Map<string, { noSession?: boolean }> }).pods.get(pod.id)!).noSession = true; // not signed in
    provider.fakeFirstOwnerTurnMs = 60_000;
    await svc.reconcile(pod.id);
    expect(await count(pod.id, "agent_first_message")).toBe(0);
  });

  it("app_opened: once per pod, and only for the pod's owner", async () => {
    const pod = await svc.launchPod("u", "nextjs-starter");
    await svc.provisionPending();
    await expect(svc.recordAppOpened("other", pod.id)).rejects.toThrow();
    expect(await count(pod.id, "app_opened")).toBe(0);
    await svc.recordAppOpened("u", pod.id);
    await svc.recordAppOpened("u", pod.id);
    await new PodService(provider, store, { environmentsRoot: envRoot }).recordAppOpened("u", pod.id);
    expect(await count(pod.id, "app_opened")).toBe(1);
  });
});
