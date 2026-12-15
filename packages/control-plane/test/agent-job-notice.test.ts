import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createTestDb, user } from "@podway/db";
import { FakeProvider } from "@podway/provider";
import { agentJobOf, type PodIssue } from "@podway/shared";
import { PodService } from "../src/service.js";
import { DrizzlePodStore } from "../src/drizzle-store.js";
import { AgentMessages, SYSTEM_SENDER } from "../src/agent-messages.js";
import { agentJobNotices, agentJobNoticePrefix } from "../src/agent-job-notice.js";
import path from "node:path";
import { fileURLToPath } from "node:url";

const envRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "environments");

const gaveUp = (slug: string, extra: Partial<PodIssue> = {}): PodIssue => ({
  id: `repair-gave-up:startup:${slug}`,
  severity: "critical",
  title: `'${slug}' keeps failing to start`,
  detail: "It kept failing.",
  fixable: true,
  ...extra,
});

describe("owner vs agent: which issues are the agent's (alerts option B)", () => {
  it("an agent-added startup job is agent-only — including the id an OLD bundle reports", () => {
    expect(agentJobOf("repair-gave-up:startup:t01-shadow")).toBe("t01-shadow");
  });
  it("the dev server, the session and the agents themselves stay owner problems", () => {
    for (const id of ["repair-gave-up:startup:dev-server", "repair-gave-up:session", "repair-gave-up:claude-code", "agent-menu-stuck:claude-code", "disk-critical"])
      expect(agentJobOf(id)).toBeNull();
  });
});

describe("agentJobNotices", () => {
  it("keys the notice on the episode start, so a flapping job is told once", () => {
    const a = agentJobNotices("pod-1", [gaveUp("t01-shadow", { since: 1763200000000, evidence: "exit code: 1\nboom" })]);
    const b = agentJobNotices("pod-1", [gaveUp("t01-shadow", { since: 1763200000000 })], Date.now() + 86_400_000);
    expect(a).toHaveLength(1);
    expect(a[0]!.id).toBe(b[0]!.id);
    expect(a[0]!.id.startsWith(agentJobNoticePrefix("pod-1", "t01-shadow"))).toBe(true);
    expect(a[0]!.body).toContain("exit code 1");
    expect(a[0]!.body).toContain("podway startup remove t01-shadow");
    expect(a[0]!.body).toContain("podway startup restart t01-shadow");
    // A recurrence after a real fix has a new episode → a new message.
    expect(agentJobNotices("pod-1", [gaveUp("t01-shadow", { since: 1763300000000 })])[0]!.id).not.toBe(a[0]!.id);
  });
  it("an old bundle (no since) falls back to one notice per day", () => {
    const day = Date.UTC(2026, 10, 15, 3);
    const a = agentJobNotices("pod-1", [gaveUp("t01-shadow")], day);
    const b = agentJobNotices("pod-1", [gaveUp("t01-shadow")], day + 3_600_000);
    expect(a[0]!.id).toBe(b[0]!.id);
    expect(a[0]!.id).toMatch(/_d20261115$/);
  });
  it("ignores everything that is not an agent job", () => {
    expect(agentJobNotices("pod-1", [gaveUp("dev-server"), { ...gaveUp("x"), id: "disk-critical" }])).toEqual([]);
  });
});

describe("reconcile tells the agent once, from podway", () => {
  let svc: PodService;
  let provider: FakeProvider;
  let msgs: AgentMessages;
  let close: () => Promise<void>;

  beforeEach(async () => {
    const t = await createTestDb();
    close = t.close;
    await t.db.insert(user).values({ id: "u", name: "u", email: "u@example.com" });
    provider = new FakeProvider();
    msgs = new AgentMessages(t.db);
    svc = new PodService(provider, new DrizzlePodStore(t.db), { environmentsRoot: envRoot, agentMessages: msgs });
  });
  afterEach(async () => close());

  it("one message for a job that keeps failing across many reconciles, none for the dev server", async () => {
    const pod = await svc.launchPod("u", "nextjs-starter");
    await svc.provisionPending();
    provider.fakeIssues = [gaveUp("t01-shadow", { since: 1763200000000 }), gaveUp("dev-server")];
    await svc.reconcile(pod.id);
    await svc.reconcile(pod.id);
    await svc.reconcile(pod.id);
    const all = (await msgs.pendingFor("u", pod.id)).filter((m) => m.fromPod === SYSTEM_SENDER && m.id.startsWith("agentjob_"));
    expect(all).toHaveLength(1);
    expect(all[0]!.body).toContain("'t01-shadow'");
    expect(await msgs.lastSystemNotice(pod.id, agentJobNoticePrefix(pod.id, "t01-shadow"))).toBeInstanceOf(Date);
    expect(await msgs.lastSystemNotice(pod.id, agentJobNoticePrefix(pod.id, "dev-server"))).toBeNull();
  });
});
