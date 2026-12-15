import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createTestDb, user } from "@podway/db";
import { FakeProvider } from "@podway/provider";
import type { PodIssue } from "@podway/shared";
import { PodService } from "../src/service.js";
import { DrizzlePodStore } from "../src/drizzle-store.js";
import path from "node:path";
import { fileURLToPath } from "node:url";

const envRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "environments");

const stuck = (issue: string): PodIssue => ({
  id: `agent-stuck:claude-code:${issue}`,
  severity: "warn",
  title: "Claude is stuck on a screen in its terminal",
  detail: "Claude has been stopped at a screen in its terminal for over 10 minutes.",
  fixable: false,
  agent: "claude-code",
  since: 1,
});

describe("a stuck agent the pod could not fix → the owner is told once a day per issue", () => {
  let svc: PodService;
  let provider: FakeProvider;
  let store: DrizzlePodStore;
  let sent: { pod: string; id: string }[];
  let close: () => Promise<void>;

  beforeEach(async () => {
    const t = await createTestDb();
    close = t.close;
    await t.db.insert(user).values({ id: "u", name: "u", email: "u@example.com" });
    provider = new FakeProvider();
    store = new DrizzlePodStore(t.db);
    sent = [];
    svc = new PodService(provider, store, {
      environmentsRoot: envRoot,
      onAgentStuck: async (p, i) => void sent.push({ pod: p.id, id: i.id }),
    });
  });
  afterEach(async () => close());

  it("one email + one timeline event across many reconciles; a different issue gets its own; other issues none", async () => {
    const pod = await svc.launchPod("u", "nextjs-starter");
    await svc.provisionPending();
    await store.update(pod.id, { authedAt: new Date().toISOString() });
    provider.fakeIssues = [stuck("unknown-screen"), { ...stuck("x"), id: "agent-menu-stuck:claude-code" }];
    await Promise.all([svc.reconcile(pod.id), svc.reconcile(pod.id)]);
    await svc.reconcile(pod.id);
    expect(sent).toEqual([{ pod: pod.id, id: "agent-stuck:claude-code:unknown-screen" }]);
    provider.fakeIssues = [stuck("unknown-screen"), stuck("stalled")];
    await svc.reconcile(pod.id);
    expect(sent.map((s) => s.id)).toEqual(["agent-stuck:claude-code:unknown-screen", "agent-stuck:claude-code:stalled"]);
    const events = (await store.listEvents(pod.id)).filter((e) => e.type === "agent_stuck");
    expect(events).toHaveLength(2);
  });

  it("an agent that never signed in (owner yet to sign in) is never emailed, even from an older pod bundle", async () => {
    const pod = await svc.launchPod("u", "nextjs-starter");
    await svc.provisionPending();
    await store.update(pod.id, { authedAt: null });
    ((provider as unknown as { pods: Map<string, { noSession?: boolean }> }).pods.get(pod.id)!).noSession = true; // the agent reports not signed in
    provider.fakeIssues = [stuck("unknown-screen")];
    await svc.reconcile(pod.id);
    expect(sent).toEqual([]);
    expect((await store.listEvents(pod.id)).filter((e) => e.type === "agent_stuck")).toHaveLength(0);
  });

  it("self-host without mail (no onAgentStuck) still records the event, and does not throw", async () => {
    const t = await createTestDb();
    await t.db.insert(user).values({ id: "u", name: "u", email: "u@example.com" });
    const p2 = new FakeProvider();
    const s2 = new DrizzlePodStore(t.db);
    const oss = new PodService(p2, s2, { environmentsRoot: envRoot });
    const pod = await oss.launchPod("u", "nextjs-starter");
    await oss.provisionPending();
    await s2.update(pod.id, { authedAt: new Date().toISOString() });
    p2.fakeIssues = [stuck("unknown-screen")];
    await oss.reconcile(pod.id);
    expect((await s2.listEvents(pod.id)).filter((e) => e.type === "agent_stuck")).toHaveLength(1);
    await t.close();
  });
});
