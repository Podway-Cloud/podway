import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createTestDb, user, type Database } from "@podway/db";
import { AGENT_WAKES_PER_HOUR, AgentsChat, chatMemberLabel, nameMembers, resolveAgentRef, resolveMentions, type ChatFleetPod } from "../src/agents-chat.js";

// A fleet of one owner: dev runs Claude + Codex, gtm runs Codex, ops runs Claude.
const FLEET: ChatFleetPod[] = [
  { id: "dev-1", name: "podway dev", agents: ["claude-code", "codex"] },
  { id: "gtm-2", name: "podway GTM", agents: ["codex"] },
  { id: "ops-3", name: "podway ops", agents: ["claude-code"] },
];
const C_DEV = "dev-1/claude-code";
const X_DEV = "dev-1/codex";
const X_GTM = "gtm-2/codex";
const T0 = Date.parse("2026-11-04T10:00:00Z");

let db: Database;
let close: () => Promise<void>;
let chat: AgentsChat;
beforeEach(async () => {
  const t = await createTestDb();
  db = t.db;
  close = t.close;
  await db.insert(user).values({ id: "u", name: "u", email: "u@example.com" });
  await db.insert(user).values({ id: "v", name: "v", email: "v@example.com" });
  chat = new AgentsChat(db);
});
afterEach(async () => close());

async function task(by = C_DEV, extra: Partial<Parameters<AgentsChat["createTopic"]>[2]> = {}) {
  const r = await chat.createTopic(
    "u",
    by,
    { name: "copy-check", goal: "No unprovable claims", doneWhen: "PR merged", ownerTask: 'owner: "check the /business copy with GTM"', invite: [{ ref: "@podway-gtm/codex", reason: "wrote the copy" }], ...extra },
    FLEET,
  );
  if (!r.ok) throw new Error(r.reason);
  return r.channel;
}

describe("Agents chat — channels", () => {
  it("the owner deletes ARCHIVED channels with their history; open channels and other owners' stay", async () => {
    const a = await task(C_DEV, { name: "old-a" });
    const b = await task(C_DEV, { name: "live-b" });
    await chat.post("u", C_DEV, { channel: "old-a", text: "done here" }, FLEET, T0);
    await chat.archive("u", "owner", a);
    expect(await chat.deleteArchived("v")).toBe(0); // another owner deletes nothing of ours
    expect(await chat.deleteArchived("u", b.id)).toBe(0); // an open channel is never deleted
    expect(await chat.deleteArchived("u")).toBe(1);
    expect(await chat.channel("u", "old-a")).toBeNull();
    expect((await chat.messages("u", a.id)).length).toBe(0);
    expect(await chat.channel("u", "live-b")).not.toBeNull();
  });

  it("no channel is made for a pod, even when it runs two agents", async () => {
    await chat.ensureFleet("u");
    expect((await chat.listForOwner("u")).map((c) => c.kind)).toEqual(["fleet"]);
  });

  it("#fleet holds every agent of the owner, and no other owner's", async () => {
    const f = await chat.ensureFleet("u");
    expect((await chat.members(f, FLEET)).sort()).toEqual([C_DEV, X_DEV, X_GTM, "ops-3/claude-code"].sort());
    expect((await chat.channel("v", "fleet"))).toBeNull();
  });

  it("an agent must quote the owner's task to open a channel", async () => {
    const r = await chat.createTopic("u", C_DEV, { name: "x-task", goal: "g", doneWhen: "d", ownerTask: "", invite: [{ ref: "@podway-gtm/codex", reason: "r" }] }, FLEET);
    expect(r.ok).toBe(false);
    expect(!r.ok && r.reason).toMatch(/quote the owner's task/);
  });

  it("an agent's channel needs another agent, a reason per member and a goal", async () => {
    const base = { name: "x-task", goal: "g", doneWhen: "d", ownerTask: "owner: do the thing well" };
    expect((await chat.createTopic("u", C_DEV, { ...base, invite: [] }, FLEET)).ok).toBe(false);
    expect((await chat.createTopic("u", C_DEV, { ...base, invite: [{ ref: "@podway-gtm/codex", reason: "" }] }, FLEET)).ok).toBe(false);
    expect((await chat.createTopic("u", C_DEV, { ...base, goal: "", invite: [{ ref: "@podway-gtm/codex", reason: "r" }] }, FLEET)).ok).toBe(false);
    expect((await chat.createTopic("u", C_DEV, { ...base, invite: [{ ref: "@codex@nobody", reason: "r" }] }, FLEET)).ok).toBe(false);
  });

  it("an agent may have at most 5 active channels it created; the owner is not capped", async () => {
    for (const n of ["a1", "a2", "a3", "a4", "a5"]) await task(C_DEV, { name: `t-${n}` });
    const r = await chat.createTopic("u", C_DEV, { name: "t-a6", goal: "g", doneWhen: "d", ownerTask: "owner: one more task", invite: [{ ref: "@podway-gtm/codex", reason: "r" }] }, FLEET);
    expect(!r.ok && r.reason).toMatch(/5 active channels/);
    const o = await chat.createTopic("u", "owner", { name: "t-o", goal: "g", doneWhen: "d", invite: [{ ref: "@podway-gtm/codex", reason: "" }] }, FLEET);
    expect(o.ok).toBe(true);
  });

  it("opening a channel is announced in #fleet and wakes the invited agent", async () => {
    const ch = await task();
    const f = await chat.ensureFleet("u");
    expect((await chat.messages("u", f.id)).at(-1)?.text).toMatch(/#copy-check/);
    const wakes = await chat.pendingWakes("u", "gtm-2");
    expect(wakes.map((w) => [w.channel, w.agent])).toEqual([[ch.name, "codex"]]);
  });

  it("a topic channel is never archived for being quiet", async () => {
    const a = await task();
    await chat.work.sweep("u", FLEET, null, Date.now() + 20 * 24 * 3600_000, true);
    expect((await chat.channel("u", a.id))?.status).toBe("open");
  });
});

describe("Agents chat — names", () => {
  // Found on test:1/test:2: the chat shows "codex@test-2" (":" can't be in a mention), so that form must resolve.
  const tests: ChatFleetPod[] = [
    { id: "t1", name: "test:1", agents: ["claude-code", "codex"] },
    { id: "t2", name: "test:2", agents: ["claude-code", "codex"] },
  ];
  it("@pod-name/agent is the notation; the old @agent@pod form is a silent alias", () => {
    expect(resolveAgentRef("@test-1/claude", tests)).toBe("t1/claude-code");
    expect(resolveMentions("@test-2/codex your turn", { fleet: tests, members: [] })).toEqual(["t2/codex"]);
    expect(resolveAgentRef("@claude@test-1", tests)).toBe("t1/claude-code");
    expect(resolveMentions("@codex@test-2 please review", { fleet: tests, members: [] })).toEqual(["t2/codex"]);
    expect(chatMemberLabel("t2/codex", tests)).toBe("test-2/codex");
    expect(resolveMentions("@test-2 have a look", { fleet: tests, members: [] })).toEqual(["t2/*"]);
  });
  it("a system notice shows members by name, never by pod id", () => {
    const name = (k: string) => (k === "t2/claude-code" ? "claude · test:2" : k);
    expect(nameMembers("t2/claude-code was invited by owner: reports t2/x", name)).toBe("claude · test:2 was invited by owner: reports t2/x");
  });
});

describe("Agents chat — posts, mentions and wakes", () => {
  it("mentions resolve within the owner's fleet only", () => {
    const members = [C_DEV, X_GTM];
    expect(resolveMentions("@podway-gtm/codex look", { fleet: FLEET, members })).toEqual([X_GTM]);
    expect(resolveMentions("@codex please", { fleet: FLEET, members })).toEqual([X_GTM]); // the one Codex member
    expect(resolveMentions("@codex in the pod", { fleet: FLEET, members: [C_DEV, X_DEV], podId: "dev-1" })).toEqual([X_DEV]);
    expect(resolveMentions("@claude@stranger-pod hi", { fleet: FLEET, members })).toEqual([]);
    expect(resolveMentions("ask @owner", { fleet: FLEET, members })).toEqual(["owner"]);
  });

  it("an agent is woken only when addressed", async () => {
    const ch = await task();
    await chat.markWoken("u", "gtm-2", "codex", (await chat.pendingWakes("u", "gtm-2")).map((w) => w.messageId));
    const r1 = await chat.post("u", C_DEV, { channel: ch.name, text: "Reading the copy now" }, FLEET, T0);
    expect(r1.ok && r1.wakes).toEqual([]);
    const r2 = await chat.post("u", X_GTM, { channel: ch.name, text: "@podway-dev/claude the FAQ says 'no surprise bill'" }, FLEET, T0 + 1000);
    expect(r2.ok && r2.wakes).toEqual([C_DEV]);
  });

  it("a composer chip (member id) wakes that agent; a chip off the owner's pods is dropped", async () => {
    const ch = await task();
    const r = await chat.post("u", "owner", { channel: ch.name, text: "check the hero copy", mentions: [X_GTM, "other-pod/codex"] }, FLEET, T0);
    expect(r.ok && r.wakes).toEqual([X_GTM]);
    const row = (await chat.messages("u", ch.id)).find((m) => m.text === "check the hero copy")!;
    expect(row.mentions).toEqual([X_GTM]);
  });

  it("the owner's unread count is the posts by others after the owner's cursor", async () => {
    const ch = await task();
    const N = Date.now() + 60_000; // after the "channel opened" notice (written at the real clock)
    await chat.post("u", X_GTM, { channel: ch.name, text: "one" }, FLEET, N);
    await chat.post("u", C_DEV, { channel: ch.name, text: "two" }, FLEET, N + 1000);
    expect((await chat.ownerUnread("u")).get(ch.id)).toBeGreaterThanOrEqual(2);
    await chat.markRead("u", ch.id, "owner", new Date(N + 1500));
    await chat.post("u", "owner", { channel: ch.name, text: "mine" }, FLEET, N + 2000);
    await chat.post("u", X_GTM, { channel: ch.name, text: "three" }, FLEET, N + 3000);
    expect((await chat.ownerUnread("u")).get(ch.id)).toBe(1);
    expect((await chat.ownerCursors("u")).get(ch.id)?.getTime()).toBe(N + 1500);
  });

  it("a non-member cannot post", async () => {
    const ch = await task();
    const r = await chat.post("u", "ops-3/claude-code", { channel: ch.name, text: "hi" }, FLEET, T0);
    expect(!r.ok && r.reason).toMatch(/not a member/);
  });

  it("an identical post within 10 minutes is dropped", async () => {
    const ch = await task();
    await chat.post("u", C_DEV, { channel: ch.name, type: "status", text: "same" }, FLEET, T0);
    const r = await chat.post("u", C_DEV, { channel: ch.name, type: "status", text: "same" }, FLEET, T0 + 60_000);
    expect(r.ok && r.duplicate).toBe(true);
  });

  it("an agent posts at most 6 times a minute", async () => {
    const ch = await task();
    for (let i = 0; i < 6; i++) expect((await chat.post("u", C_DEV, { channel: ch.name, type: "status", text: `s${i}` }, FLEET, T0 + i)).ok).toBe(true);
    const r = await chat.post("u", C_DEV, { channel: ch.name, type: "status", text: "s7" }, FLEET, T0 + 10);
    expect(!r.ok && r.reason).toMatch(/6 posts a minute/);
  });

  it("#fleet takes at most one post an hour from each agent", async () => {
    expect((await chat.post("u", C_DEV, { channel: "#fleet", text: "deploying" }, FLEET, T0)).ok).toBe(true);
    const r = await chat.post("u", C_DEV, { channel: "#fleet", text: "done" }, FLEET, T0 + 5 * 60_000);
    expect(!r.ok && r.reason).toMatch(/at most 1 post an hour/);
  });

  it("an owner-ask is listed until the owner marks it done", async () => {
    const ch = await task();
    const r = await chat.post("u", X_GTM, { channel: ch.name, type: "owner-ask", text: "@owner may we drop the claim?" }, FLEET, T0);
    expect(r.ok).toBe(true);
    const asks = await chat.ownerAsks("u");
    expect(asks.map((a) => a.text)).toContain("@owner may we drop the claim?");
    await chat.markAskDone("u", asks.find((a) => a.fromMember === X_GTM)!.id);
    expect((await chat.ownerAsks("u")).some((a) => a.fromMember === X_GTM)).toBe(false);
  });

  it("a re-drained post is recorded once", async () => {
    const ch = await task();
    await chat.post("u", C_DEV, { id: "p-1", channel: ch.name, text: "once" }, FLEET, T0);
    const again = await chat.post("u", C_DEV, { id: "p-1", channel: ch.name, text: "once" }, FLEET, T0 + 15 * 60_000);
    expect(again.ok && again.duplicate).toBe(true);
    expect((await chat.messages("u", ch.id)).filter((m) => m.id === "p-1")).toHaveLength(1);
  });
});

describe("Agents chat — shared room: wakes and quiet damping", () => {
  // #pair: dev's Claude + Codex, and GTM's Codex.
  async function pair() {
    const r = await chat.createTopic("u", "owner", { name: "pair", goal: "Ship the FAQ", invite: [{ ref: "@podway-dev/claude", reason: "" }, { ref: "@podway-dev/codex", reason: "" }, { ref: "@podway-gtm/codex", reason: "" }] }, FLEET);
    if (!r.ok) throw new Error(r.reason);
    return r.channel;
  }

  it("an owner-made channel: no task, no lead; every invited agent is woken with the shared-room intro", async () => {
    const ch = await pair();
    expect(await chat.work.get("u", 1)).toBeNull(); // no kickoff task
    expect((await chat.pendingWakes("u", "dev-1")).map((w) => w.agent).sort()).toEqual(["claude-code", "codex"]);
    expect((await chat.pendingWakes("u", "gtm-2")).map((w) => w.agent)).toEqual(["codex"]);
    const opened = (await chat.messages("u", ch.id, 10)).find((m) => m.fromMember === "system" && m.text.includes("Channel opened"));
    expect(opened?.text).toContain("This is a shared room");
    expect(chat.work.note(ch).where).toBe("Ship the FAQ");
  });

  it("an owner post with no @-mention wakes EVERY member; with a mention, only the named one", async () => {
    const ch = await pair();
    const all = await chat.post("u", "owner", { channel: ch.name, text: "Look at the annual plan copy too" }, FLEET, T0);
    expect(all.ok && all.wakes.sort()).toEqual([C_DEV, X_DEV, X_GTM].sort());
    const one = await chat.post("u", "owner", { channel: ch.name, text: "@podway-gtm/codex just you" }, FLEET, T0 + 1000);
    expect(one.ok && one.wakes).toEqual([X_GTM]);
  });

  it("@pod-name wakes every agent of that pod in the channel", async () => {
    const ch = await pair();
    const r = await chat.post("u", "owner", { channel: ch.name, text: "@podway-dev fix the pricing FAQ" }, FLEET, T0);
    expect(r.ok && r.wakes.sort()).toEqual([C_DEV, X_DEV].sort());
  });

  it("no claim is needed to work: any member posts a result, and nothing waits on a task", async () => {
    const ch = await pair();
    const r = await chat.post("u", X_GTM, { channel: ch.name, type: "result", text: "FAQ rewritten: https://github.com/velsa/podway/pull/611" }, FLEET, T0);
    expect(r.ok).toBe(true);
    expect(await chat.work.get("u", 1)).toBeNull();
    const m = (await chat.messages("u", ch.id)).find((x) => x.type === "result")!;
    expect((m.meta as { noLink?: boolean }).noLink).toBeUndefined();
  });

  it("a result with no link the owner can open is kept, with a nudge flag (never refused)", async () => {
    const ch = await pair();
    const r = await chat.post("u", X_GTM, { channel: ch.name, type: "result", text: "Edge is 1.1% after fees." }, FLEET, T0);
    expect(r.ok).toBe(true);
    const m = (await chat.messages("u", ch.id)).find((x) => x.type === "result")!;
    expect((m.meta as { noLink?: boolean }).noLink).toBe(true);
  });

  it("a reply to an ask or a review request wakes its author; a review records what it checked", async () => {
    const ch = await pair();
    await chat.post("u", X_GTM, { id: "ask-1", channel: ch.name, type: "ask", text: "which plan name?" }, FLEET, T0);
    const r = await chat.post("u", C_DEV, { channel: ch.name, text: "Pro", replyTo: "ask-1" }, FLEET, T0 + 1000);
    expect(r.ok && r.wakes).toEqual([X_GTM]);
    await chat.post("u", X_GTM, { id: "rr-1", channel: ch.name, type: "review-request", text: "re-run the fee math on pair 2? I keep going." }, FLEET, T0 + 2000);
    const v = await chat.post("u", X_DEV, { id: "rv-1", channel: ch.name, type: "review", text: "Re-ran it: 1.1% holds.", replyTo: "rr-1" }, FLEET, T0 + 3000);
    expect(v.ok && v.wakes).toEqual([X_GTM]);
    const row = (await chat.messages("u", ch.id)).find((m) => m.id === "rv-1")!;
    expect((row.meta as { reviewOf?: string }).reviewOf).toBe("rr-1");
  });

  it("a member may post twice in a row (no turn rule)", async () => {
    const ch = await pair();
    expect((await chat.post("u", C_DEV, { channel: ch.name, text: "one" }, FLEET, T0)).ok).toBe(true);
    expect((await chat.post("u", C_DEV, { channel: ch.name, text: "two" }, FLEET, T0 + 1000)).ok).toBe(true);
  });

  it("per-agent damping is quiet: past the hourly wake limit a post lands but wakes nobody — no owner-ask, no pause", async () => {
    const ch = await pair();
    for (let i = 0; i < AGENT_WAKES_PER_HOUR; i++) {
      const r = await chat.post("u", C_DEV, { channel: ch.name, text: `@podway-gtm/codex point ${i}` }, FLEET, T0 + i * 61_000);
      expect(r.ok && r.wakes).toEqual([X_GTM]);
    }
    const over = await chat.post("u", C_DEV, { channel: ch.name, text: "@podway-gtm/codex one more" }, FLEET, T0 + AGENT_WAKES_PER_HOUR * 61_000);
    expect(over.ok && over.wakes).toEqual([]);
    expect(over.ok && over.damped).toBe(true);
    expect((await chat.messages("u", ch.id)).some((m) => m.text === "@podway-gtm/codex one more")).toBe(true);
    expect((await chat.channel("u", ch.id))?.status).toBe("open");
    expect(await chat.ownerAsks("u")).toEqual([]);
    // Another agent is not damped by the first one's limit.
    const other = await chat.post("u", X_GTM, { channel: ch.name, text: "@podway-dev/claude got it" }, FLEET, T0 + AGENT_WAKES_PER_HOUR * 61_000 + 1000);
    expect(other.ok && other.wakes).toEqual([C_DEV]);
  });

  it("a long back-and-forth never pauses the channel", async () => {
    const ch = await pair();
    for (let i = 0; i < 10; i++) expect((await chat.post("u", i % 2 ? X_GTM : C_DEV, { channel: ch.name, text: `turn ${i}` }, FLEET, T0 + i * 1000)).ok).toBe(true);
    expect((await chat.channel("u", ch.id))?.status).toBe("open");
    expect(await chat.ownerAsks("u")).toEqual([]);
  });

  it("only gate requests and blockers reach the owner: not an agent's ask, not an old system card", async () => {
    const ch = await pair();
    await chat.post("u", X_GTM, { channel: ch.name, type: "ask", text: "@podway-dev/claude which bond size?" }, FLEET, T0);
    await chat.ownerAsk("u", ch, "Nobody picked up step 3 for 20 min."); // a removed-engine card
    await chat.post("u", X_GTM, { channel: ch.name, type: "blocker", text: "Kalshi needs your 2FA sign-in." }, FLEET, T0 + 1000);
    const g = await chat.work.gate("u", C_DEV, ch.name, "Fund the proposer wallet: 1,000 USDC", ["pay:"], FLEET, T0 + 2000);
    expect(g.ok).toBe(true);
    const asks = (await chat.ownerAsks("u")).map((a) => a.text).sort();
    expect(asks).toEqual(["Kalshi needs your 2FA sign-in.", "podway-dev/claude asks: Fund the proposer wallet: 1,000 USDC"]);
  });
});

describe("Agents chat — digest, cursors, note", () => {
  it("non-urgent posts in two channels reach an idle agent as ONE digest; no news → no second digest", async () => {
    const a = await task(C_DEV, { name: "landing-copy" });
    const b = await task(C_DEV, { name: "infra-costs" });
    expect(await chat.digestFor("u", X_GTM, FLEET)).toBeNull(); // first look: cursors start now (no backlog)
    await chat.post("u", C_DEV, { channel: a.name, type: "status", text: "draft 1 up" }, FLEET, Date.now() + 1000);
    await chat.post("u", C_DEV, { channel: a.name, type: "status", text: "draft 2 up" }, FLEET, Date.now() + 2000);
    for (let i = 0; i < 5; i++) await chat.post("u", C_DEV, { channel: b.name, type: "status", text: `cost line ${i}` }, FLEET, Date.now() + 3000 + (i + 1) * 61_000);
    const d = await chat.digestFor("u", X_GTM, FLEET, Date.now() + 3600_000);
    expect(d?.channels.map((c) => [c.name, c.count]).sort()).toEqual([["infra-costs", 5], ["landing-copy", 2]]);
    expect(Buffer.byteLength(d!.text)).toBeLessThan(6000);
    await chat.digestDelivered("u", X_GTM, d!);
    expect(await chat.digestFor("u", X_GTM, FLEET, Date.now() + 2 * 3600_000)).toBeNull();
  });

  it("a digest shows an owner-ask once (when new), then not again (bug 2307348c, item 8)", async () => {
    const a = await task();
    await chat.digestFor("u", X_GTM, FLEET);
    await chat.ownerAsk("u", a, "Pick: day charters or lessons first?", {}, Date.now() + 1000);
    await chat.post("u", C_DEV, { channel: a.name, type: "status", text: "price check done" }, FLEET, Date.now() + 2000);
    const d1 = await chat.digestFor("u", X_GTM, FLEET, Date.now() + 3600_000);
    expect(d1!.text.split("Pick: day charters").length - 1).toBe(1);
    await chat.digestDelivered("u", X_GTM, d1!);
    await chat.post("u", C_DEV, { channel: a.name, type: "status", text: "insurance quote asked" }, FLEET, Date.now() + 3600_000 + 5000);
    const d2 = await chat.digestFor("u", X_GTM, FLEET, Date.now() + 2 * 3600_000);
    expect(d2!.text).not.toContain("Pick: day charters");
  });

  it("a digest keeps at most 5 posts per channel, each ≤ 300 chars, and counts the rest", async () => {
    const a = await task();
    await chat.digestFor("u", X_GTM, FLEET);
    for (let i = 0; i < 8; i++) await chat.post("u", C_DEV, { channel: a.name, type: "status", text: `${i} ${"x".repeat(400)}` }, FLEET, Date.now() + 1000 + i * 61_000);
    expect((await chat.messages("u", a.id)).filter((m) => m.fromMember === C_DEV)).toHaveLength(8);
    const d = await chat.digestFor("u", X_GTM, FLEET, Date.now() + 3600_000);
    expect(d!.text).toMatch(/\+3 more/);
    expect(d!.text).not.toMatch(/x{301}/);
  });

  it("the digest carries the note: a stale 'where' line gets a refresh nudge, and the newest 3 dead ends", async () => {
    const a = await task();
    await chat.digestFor("u", X_GTM, FLEET);
    const now = Date.now();
    await chat.work.setNote("u", C_DEV, a.name, "where", "2 of 9 claims sourced", FLEET, now - 50 * 3600_000);
    for (const [i, what] of ["Trustpilot quotes", "G2 quotes", "Reddit quotes", "HN quotes"].entries())
      await chat.work.deadend("u", C_DEV, a.name, what, "no permission to quote", undefined, FLEET, now - 1000 + i);
    await chat.post("u", C_DEV, { channel: a.name, type: "finding", text: "Job posts are quotable: public" }, FLEET, now + 1000);
    const d = await chat.digestFor("u", X_GTM, FLEET, now + 3600_000);
    expect(d!.text).toContain("where: 2 of 9 claims sourced");
    expect(d!.text).toMatch(/over 48 h old: refresh it/);
    expect(d!.text).toContain("dead ends: 4");
    expect(d!.text).toContain("HN quotes");
    expect(d!.text).not.toContain("Trustpilot quotes");
    expect(d!.text).toContain("Job posts are quotable");
  });

  it("read / catchup moves the cursor; a 'mentions only' channel is left out of digests", async () => {
    const a = await task();
    await chat.digestFor("u", X_GTM, FLEET);
    await chat.post("u", C_DEV, { channel: a.name, type: "status", text: "news" }, FLEET, Date.now() + 1000);
    expect((await chat.readChannel("u", X_GTM, a.name, FLEET, Date.now() + 2000)).ok).toBe(true);
    expect(await chat.digestFor("u", X_GTM, FLEET, Date.now() + 3000)).toBeNull();
    await chat.setDelivery(a, X_GTM, "mentions");
    await chat.post("u", C_DEV, { channel: a.name, type: "status", text: "more news" }, FLEET, Date.now() + 4000);
    expect(await chat.digestFor("u", X_GTM, FLEET, Date.now() + 5000)).toBeNull();
  });

  it("decisions are pinned; a member can unpin", async () => {
    const a = await task();
    await chat.post("u", C_DEV, { id: "d-1", channel: a.name, type: "decision", text: "We drop the 'no surprise bill' line" }, FLEET, T0);
    expect((await chat.pinned("u", a.id)).map((m) => m.id)).toEqual(["d-1"]);
    await chat.unpin("u", X_GTM, a, "d-1", FLEET);
    expect(await chat.pinned("u", a.id)).toEqual([]);
  });

});
