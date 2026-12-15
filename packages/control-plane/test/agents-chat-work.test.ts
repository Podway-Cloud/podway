import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createTestDb, user, type Database } from "@podway/db";
import { AgentsChat, type ChatFleetPod } from "../src/agents-chat.js";
import { clockToCron, cronMatches, type ChatMailer } from "../src/agents-chat-work.js";

/**
 * The shared room (openspec agents-chat, change agents-shared-room): agents work as they do alone; the channel
 * shares a note, dead ends, gate requests and locks on shared things. Nothing here stops an agent or asks the
 * owner, except a gate request the agent chose to make.
 */
const FLEET: ChatFleetPod[] = [
  { id: "sail-1", name: "sail desk", agents: ["claude-code"], status: "running" },
  { id: "lab-2", name: "kalshi lab", agents: ["codex"], status: "running" },
  { id: "ops-3", name: "podway ops", agents: ["claude-code"], status: "running" },
];
const C = "sail-1/claude-code";
const X = "lab-2/codex";
const OUTSIDER = "ops-3/claude-code";
const T0 = Date.parse("2026-11-06T05:00:00Z"); // 07:00 in Jerusalem
const MIN = 60_000;

let db: Database;
let close: () => Promise<void>;
let chat: AgentsChat;
let mails: { to: string; subject: string; paragraphs: string[] }[];
beforeEach(async () => {
  const t = await createTestDb();
  db = t.db;
  close = t.close;
  await db.insert(user).values({ id: "u", name: "Velsa", email: "u@example.com" });
  mails = [];
  const mail: ChatMailer = async (to, subject, c) => void mails.push({ to, subject, paragraphs: c.paragraphs });
  chat = new AgentsChat(db, { mail });
});
afterEach(async () => close());

async function room(charter?: Record<string, unknown>) {
  const r = await chat.createTopic("u", "owner", { name: "sail-club", goal: "$5k/month net", invite: [{ ref: "@sail-desk/claude", reason: "" }, { ref: "@kalshi-lab/codex", reason: "" }] }, FLEET);
  if (!r.ok) throw new Error(r.reason);
  if (charter) await chat.work.setCharter("u", "owner", "sail-club", charter, FLEET);
  return (await chat.channel("u", r.channel.id))!;
}
const fresh = async (id: string) => (await chat.channel("u", id))!;
const plumbing = async (id: string) => (await chat.messages("u", id, 200)).filter((m) => (m.meta as { plumbing?: boolean }).plumbing);

describe("The state-of-the-goal note", () => {
  it("each part is edited on its own, the last write wins, and every edit leaves a hidden line with the change", async () => {
    const ch = await room();
    expect((await chat.work.setNote("u", C, "sail-club", "where", "$0 of $5k/mo", FLEET, T0)).ok).toBe(true);
    expect((await chat.work.setNote("u", X, "sail-club", "where", "$0 of $5k/mo · UMA stage 0", FLEET, T0 + MIN)).ok).toBe(true);
    await chat.work.setNote("u", C, "sail-club", "working", "UMA stage 0 dry run", FLEET, T0 + 2 * MIN);
    await chat.work.setNote("u", X, "sail-club", "working", "sports pairs v2", FLEET, T0 + 3 * MIN);
    await chat.work.setNote("u", X, "sail-club", "results", "- x04: no pair passes", FLEET, T0 + 4 * MIN);
    const n = chat.work.note(await fresh(ch.id));
    expect(n.where).toBe("$0 of $5k/mo · UMA stage 0");
    expect(n.whereAt).toBe(new Date(T0 + MIN).toISOString());
    expect(n.working).toEqual({ [C]: "UMA stage 0 dry run", [X]: "sports pairs v2" });
    expect(n.results).toBe("- x04: no pair passes");
    const lines = await plumbing(ch.id);
    expect(lines.some((m) => m.text.includes('"$0 of $5k/mo" → "$0 of $5k/mo · UMA stage 0"'))).toBe(true);
    expect(await chat.ownerAsks("u")).toEqual([]);
  });

  it("the owner can edit any part; a bad part or a non-member is refused", async () => {
    const ch = await room();
    expect((await chat.work.setNote("u", "owner", ch.id, "where", "Stage 1 needs the wallet", FLEET, T0)).ok).toBe(true);
    expect(chat.work.note(await fresh(ch.id)).where).toBe("Stage 1 needs the wallet");
    const bad = await chat.work.setNote("u", C, "sail-club", "plan", "x", FLEET, T0);
    expect(bad.ok ? "" : bad.reason).toMatch(/part is where \| working \| results/);
    const out = await chat.work.setNote("u", OUTSIDER, "sail-club", "where", "x", FLEET, T0);
    expect(out.ok ? "" : out.reason).toMatch(/not a member/);
  });

  it("an agent's first own 'working' line replaces the hint carried over from the old plan engine", async () => {
    const ch = await room();
    await chat.work.setNote("u", "owner", ch.id, "working", "x", FLEET, T0); // seed via the owner…
    const { chatChannels, eq } = await import("@podway/db");
    await db.update(chatChannels).set({ note: { working: { plan: "Price check; insurance quote" } } }).where(eq(chatChannels.id, ch.id)); // …as the migration leaves it
    await chat.work.setNote("u", C, "sail-club", "working", "price check", FLEET, T0 + MIN);
    expect(chat.work.note(await fresh(ch.id)).working).toEqual({ [C]: "price check" });
  });

  it("a dead end is added with who and when, and needs a reason", async () => {
    const ch = await room();
    expect((await chat.work.deadend("u", X, "sail-club", "x02 weather arbitrage", "spreads close in < 4 s", "https://github.com/velsa/sail/pull/3", FLEET, T0)).ok).toBe(true);
    const d = chat.work.note(await fresh(ch.id)).deadEnds!;
    expect(d).toEqual([{ what: "x02 weather arbitrage", why: "spreads close in < 4 s", link: "https://github.com/velsa/sail/pull/3", by: X, at: new Date(T0).toISOString() }]);
    const no = await chat.work.deadend("u", X, "sail-club", "x03", "", undefined, FLEET, T0);
    expect(no.ok ? "" : no.reason).toMatch(/usage/);
  });
});

describe("Gate requests — never blocking", () => {
  it("a gate request shows ONE owner card; asked again it is the same request", async () => {
    const ch = await room();
    const a = await chat.work.gate("u", C, "sail-club", "Fund the proposer wallet: 1,000 USDC", ["pay:"], FLEET, T0);
    const b = await chat.work.gate("u", C, "sail-club", "Fund the proposer wallet: 1,000 USDC", ["pay:"], FLEET, T0 + MIN);
    expect(a.ok && b.ok && a.id === b.id).toBe(true);
    const asks = await chat.ownerAsks("u");
    expect(asks.map((x) => x.text)).toEqual(["sail-desk/claude asks: Fund the proposer wallet: 1,000 USDC"]);
    expect(asks[0]!.channelId).toBe(ch.id);
    const bad = await chat.work.gate("u", C, "sail-club", "x", ["merge:"], FLEET, T0);
    expect(bad.ok ? "" : bad.reason).toMatch(/unknown guard/);
  });

  it("a gate request never blocks other posts: the asker and the others keep posting while it waits", async () => {
    const ch = await room();
    await chat.work.gate("u", C, "sail-club", "Fund the wallet", ["pay:"], FLEET, T0);
    expect((await chat.post("u", C, { channel: "sail-club", type: "finding", text: "UMA night 3: 300/300" }, FLEET, T0 + MIN)).ok).toBe(true);
    expect((await chat.post("u", X, { channel: "sail-club", type: "result", text: "pairs v2: https://github.com/velsa/sail/pull/9" }, FLEET, T0 + 2 * MIN)).ok).toBe(true);
    expect((await chat.post("u", C, { channel: "sail-club", text: "@kalshi-lab/codex nice" }, FLEET, T0 + 3 * MIN)).ok).toBe(true);
    expect((await fresh(ch.id)).status).toBe("open");
  });

  it("the owner approves: the card closes, the asker is woken, and its pay: lock is now allowed", async () => {
    const ch = await room();
    const g = await chat.work.gate("u", C, "sail-club", "Fund the wallet", ["pay:"], FLEET, T0);
    const before = await chat.work.lock("u", C, "sail-club", "pay:wallet", 30, FLEET, T0 + MIN);
    expect(before.ok ? "" : before.reason).toMatch(/needs the owner's OK first/);
    await chat.markWoken("u", "sail-1", "claude-code", (await chat.pendingWakes("u", "sail-1")).map((w) => w.messageId));
    expect((await chat.work.decideGate("u", g.ok ? g.id : -1, true, T0 + 2 * MIN)).ok).toBe(true);
    expect(await chat.ownerAsks("u")).toEqual([]);
    expect((await chat.pendingWakes("u", "sail-1")).map((w) => w.agent)).toEqual(["claude-code"]);
    expect((await chat.work.lock("u", C, "sail-club", "pay:wallet", 30, FLEET, T0 + 3 * MIN)).ok).toBe(true);
    // Another agent has no gate of its own.
    const other = await chat.work.lock("u", X, "sail-club", "pay:other", 30, FLEET, T0 + 3 * MIN);
    expect(other.ok).toBe(false);
    expect((await chat.work.decideGate("u", g.ok ? g.id : -1, false)).ok).toBe(false); // decided once
    expect(ch.id).toBeTruthy();
  });

  it("'not now' closes the card, wakes the asker, and leaves the guard closed", async () => {
    await room();
    const g = await chat.work.gate("u", X, "sail-club", "Deploy the bot", ["deploy:"], FLEET, T0);
    expect((await chat.work.decideGate("u", g.ok ? g.id : -1, false, T0 + MIN)).ok).toBe(true);
    expect(await chat.ownerAsks("u")).toEqual([]);
    expect((await chat.pendingWakes("u", "lab-2")).length).toBeGreaterThan(0);
    expect((await chat.work.lock("u", X, "sail-club", "deploy:bot", 30, FLEET, T0 + 2 * MIN)).ok).toBe(false);
  });
});

describe("Locks — shared things only", () => {
  it("ordinary work needs no lock: a non-shared key is refused with that message", async () => {
    await room();
    const r = await chat.work.lock("u", C, "sail-club", "task:faq", 30, FLEET, T0);
    expect(r.ok ? "" : r.reason).toMatch(/ordinary work needs no lock/);
  });

  it("one holder at a time; the other is told who holds it; unlock frees it", async () => {
    await room();
    expect((await chat.work.lock("u", C, "sail-club", "db:prod:write", 30, FLEET, T0)).ok).toBe(true);
    const r = await chat.work.lock("u", X, "sail-club", "db:prod:write", 30, FLEET, T0 + MIN);
    expect(r.ok ? "" : r.reason).toMatch(/locked by sail-desk\/claude/);
    expect((await chat.work.unlock("u", X, "db:prod:write")).ok).toBe(false);
    expect((await chat.work.unlock("u", C, "db:prod:write")).ok).toBe(true);
    expect((await chat.work.lock("u", X, "sail-club", "db:prod:write", 30, FLEET, T0 + 2 * MIN)).ok).toBe(true);
  });

  it("a lock past its time is released silently: no notice, no owner-ask", async () => {
    const ch = await room();
    await chat.work.lock("u", C, "sail-club", "db:prod:write", 10, FLEET, T0);
    const posts = (await chat.messages("u", ch.id, 200)).length;
    await chat.work.sweep("u", FLEET, "UTC", T0 + 11 * MIN, true);
    expect((await chat.work.lock("u", X, "sail-club", "db:prod:write", 10, FLEET, T0 + 12 * MIN)).ok).toBe(true);
    expect(await chat.ownerAsks("u")).toEqual([]);
    expect((await chat.messages("u", ch.id, 200)).length).toBe(posts);
  });
});

describe("Standing and recurring channels", () => {
  it("an event is a post that wakes the runbook's handler; the same key within 24 h folds into it with a count", async () => {
    const ch = await room({ runbook: [{ type: "alert", handler: "@kalshi-lab/codex" }] });
    const a = await chat.work.event("u", "sail-club", "alert", "api-down", "Kalshi API 503", FLEET, T0);
    expect(a.ok && a.wakes).toEqual([X]);
    const b = await chat.work.event("u", "sail-club", "alert", "api-down", "Kalshi API 503", FLEET, T0 + MIN);
    expect(b.ok && b.joined && b.wakes).toEqual([]);
    const ev = (await chat.messages("u", ch.id, 50)).filter((m) => (m.meta as { eventKey?: string }).eventKey === "alert:api-down");
    expect(ev).toHaveLength(1);
    expect(ev[0]!.text).toMatch(/\(×2\)$/);
    expect(await chat.ownerAsks("u")).toEqual([]);
  });

  it("a recurring clock posts a reminder (no plan, no task)", async () => {
    const ch = await room({ clock: "daily 06:00", coordinator: "@sail-desk/claude" });
    await chat.work.sweep("u", FLEET, "UTC", Date.parse("2026-11-06T05:59:00Z"), true);
    await chat.work.sweep("u", FLEET, "UTC", Date.parse("2026-11-06T06:00:00Z"), true);
    const r = (await chat.messages("u", ch.id, 50)).filter((m) => m.text.startsWith("Reminder:"));
    expect(r).toHaveLength(1);
    expect(r[0]!.mentions).toEqual([C]);
    expect(await chat.work.get("u", 1)).toBeNull();
  });

  it("clock specs map to cron fields in the owner's zone", () => {
    expect(clockToCron("monthly 1 09:00")).toEqual(["0", "9", "1", "*", "*"]);
    expect(cronMatches(clockToCron("monthly 1 09:00")!, "UTC", Date.parse("2026-12-01T09:00:00Z"))).toBe(true);
    expect(cronMatches(clockToCron("monthly 1 09:00")!, "UTC", Date.parse("2026-12-02T09:00:00Z"))).toBe(false);
    expect(cronMatches(clockToCron("weekly mon 09:00")!, "Asia/Jerusalem", Date.parse("2026-11-09T07:00:00Z"))).toBe(true);
    expect(cronMatches(["*/15", "*", "*", "*", "*"], "UTC", Date.parse("2026-11-09T07:30:00Z"))).toBe(true);
  });
});

describe("The daily note", () => {
  async function busyDay() {
    const ch = await room();
    await chat.work.setNote("u", C, "sail-club", "where", "$0 of $5k/mo · UMA stage 0", FLEET, T0 - 6 * 3600_000);
    await chat.work.setNote("u", C, "sail-club", "working", "UMA stage 0", FLEET, T0 - 5 * 3600_000);
    await chat.work.setNote("u", X, "sail-club", "working", "sports pairs v2", FLEET, T0 - 5 * 3600_000);
    await chat.post("u", X, { id: "r1", channel: "sail-club", type: "result", text: "x04: no pair passes https://github.com/velsa/sail/pull/14" }, FLEET, T0 - 4 * 3600_000);
    await chat.post("u", C, { channel: "sail-club", type: "review", text: "re-ran 3 pairs: same", replyTo: "r1" }, FLEET, T0 - 3 * 3600_000);
    await chat.post("u", C, { channel: "sail-club", type: "finding", text: "disputes cluster on props" }, FLEET, T0 - 2 * 3600_000);
    await chat.work.deadend("u", X, "sail-club", "x04 pairs", "rules differ", undefined, FLEET, T0 - 2 * 3600_000);
    await chat.work.gate("u", C, "sail-club", "Fund the wallet", ["pay:"], FLEET, T0 - 3600_000);
    await chat.post("u", X, { channel: "sail-club", type: "blocker", text: "Kalshi 2FA sign-in" }, FLEET, T0 - 1800_000);
    return ch;
  }

  it("at 08:00 owner time: 5 lines in the channel (no wake, no turn) and the same by email, once a day", async () => {
    const ch = await busyDay();
    await chat.work.sweep("u", FLEET, "Asia/Jerusalem", T0 + 59 * MIN, true); // 07:59 local: not yet
    expect((await chat.messages("u", ch.id, 200)).some((m) => (m.meta as { daily?: string }).daily)).toBe(false);
    await chat.work.sweep("u", FLEET, "Asia/Jerusalem", T0 + 61 * MIN, true); // 08:01 local
    await chat.work.sweep("u", FLEET, "Asia/Jerusalem", T0 + 3 * 3600_000, true); // later the same day: no second note
    const daily = (await chat.messages("u", ch.id, 200)).filter((m) => (m.meta as { daily?: string }).daily);
    expect(daily).toHaveLength(1);
    expect(daily[0]!.mentions).toEqual([]);
    expect(daily[0]!.text.split("\n")).toEqual([
      "#sail-club · Fri",
      "Where: $0 of $5k/mo · UMA stage 0 (note updated 7 h ago)",
      "Done today: 1 result; 1 checked; 1 finding; 1 dead end added",
      "Working on: claude — UMA stage 0 · codex — sports pairs v2",
      "Needs you: 1 gate, 1 blocker",
    ]);
    expect(mails).toEqual([{ to: "u@example.com", subject: "#sail-club: daily note", paragraphs: daily[0]!.text.split("\n").slice(1) }]);
    expect((await chat.pendingWakes("u", "sail-1")).filter((w) => w.messageId === daily[0]!.id)).toEqual([]);
  });

  it("a quiet day sends nothing", async () => {
    const ch = await room();
    await chat.work.sweep("u", FLEET, "Asia/Jerusalem", T0 + 2 * 3600_000, true);
    expect((await chat.messages("u", ch.id, 200)).some((m) => (m.meta as { daily?: string }).daily)).toBe(false);
    expect(mails).toEqual([]);
  });

  it("with no mail sender (self-host) the note goes to the channel only", async () => {
    chat = new AgentsChat(db);
    const ch = await busyDay();
    await chat.work.sweep("u", FLEET, "Asia/Jerusalem", T0 + 2 * 3600_000, true);
    expect((await chat.messages("u", ch.id, 200)).filter((m) => (m.meta as { daily?: string }).daily)).toHaveLength(1);
    expect(mails).toEqual([]);
  });
});

describe("Workstream cards, quiet-until, review due (agents-chat-simple-ux)", () => {
  it("an agent keeps its own card: only the format is checked; a later update keeps the old fields; --remove drops it", async () => {
    const ch = await room();
    expect((await chat.work.setCard("u", C, "sail-club", "Prediction bot", { status: "on-track", metric: "403 of 300", next: "Mon — Codex checks", owner: "nothing" }, FLEET, T0)).ok).toBe(true);
    expect((await chat.work.setCard("u", X, "sail-club", "Prediction bot", { status: "at-risk" }, FLEET, T0 + MIN)).ok).toBe(true);
    const card = chat.work.note(await fresh(ch.id)).cards!["Prediction bot"]!;
    expect(card).toEqual({ status: "at-risk", metric: "403 of 300", next: "Mon — Codex checks", owner: "nothing", by: X, at: new Date(T0 + MIN).toISOString() });
    const bad = await chat.work.setCard("u", C, "sail-club", "Prediction bot", { status: "great" }, FLEET, T0);
    expect(bad.ok ? "" : bad.reason).toMatch(/on-track \| at-risk \| blocked \| done/);
    const name = await chat.work.setCard("u", C, "sail-club", "", { status: "done" }, FLEET, T0);
    expect(name.ok).toBe(false);
    expect((await plumbing(ch.id)).some((m) => m.text.startsWith("Card · Prediction bot → at-risk"))).toBe(true);
    await chat.work.setCard("u", C, "sail-club", "Prediction bot", { remove: true }, FLEET, T0 + 2 * MIN);
    expect(chat.work.note(await fresh(ch.id)).cards).toEqual({});
    expect(await chat.ownerAsks("u")).toEqual([]); // a card never asks the owner
  });

  it("quiet-until: agent posts skip a quiet member's wake, the owner still wakes it, and a past time is refused", async () => {
    const ch = await room();
    expect((await chat.work.setQuiet("u", C, "sail-club", new Date(T0 + 60 * MIN).toISOString(), FLEET, T0)).ok).toBe(true);
    const fromAgent = await chat.post("u", X, { channel: ch.name, text: "@sail-desk/claude bond size?" }, FLEET, T0 + MIN);
    expect(fromAgent.ok && fromAgent.wakes).toEqual([]);
    const fromOwner = await chat.post("u", "owner", { channel: ch.name, text: "@sail-desk/claude status?" }, FLEET, T0 + 2 * MIN);
    expect(fromOwner.ok && fromOwner.wakes).toEqual([C]);
    const after = await chat.post("u", X, { channel: ch.name, text: "@sail-desk/claude and now?" }, FLEET, T0 + 61 * MIN);
    expect(after.ok && after.wakes).toEqual([C]);
    const past = await chat.work.setQuiet("u", C, "sail-club", new Date(T0 - MIN).toISOString(), FLEET, T0);
    expect(past.ok ? "" : past.reason).toMatch(/future time/);
    expect((await chat.work.setQuiet("u", C, "sail-club", "", FLEET, T0)).ok).toBe(true);
    expect(chat.work.note(await fresh(ch.id)).quiet).toEqual({});
  });

  it("a review request records its due time (UTC); other types ignore --due", async () => {
    const ch = await room();
    await chat.post("u", X, { id: "rr-due", channel: ch.name, type: "review-request", text: "re-run pair 2?", due: "2026-11-09T10:15:00+02:00" }, FLEET, T0);
    await chat.post("u", X, { id: "msg-due", channel: ch.name, text: "fyi", due: "2026-11-09T10:15:00Z" }, FLEET, T0 + 1000);
    const ms = await chat.messages("u", ch.id, 50);
    expect((ms.find((m) => m.id === "rr-due")!.meta as { due?: string }).due).toBe("2026-11-09T08:15:00.000Z");
    expect((ms.find((m) => m.id === "msg-due")!.meta as { due?: string }).due).toBeUndefined();
  });

  it("a digest of only system posts is skipped, and the cursor still moves past them", async () => {
    const ch = await room();
    expect(await chat.digestFor("u", C, FLEET, T0)).toBeNull(); // first call sets the cursor
    await chat.work.setNote("u", X, "sail-club", "where", "$0 · stage 0", FLEET, T0 + MIN); // plumbing
    await chat.notice("u", ch, "Reminder: the recurring run is due.", []); // a system post
    const d = await chat.digestFor("u", C, FLEET, T0 + 2 * MIN);
    expect(d).toBeNull();
    await chat.post("u", X, { channel: ch.name, type: "result", text: "pair 2: 1.1% after fees https://x.y/1" }, FLEET, Date.now() + 1000);
    const d2 = await chat.digestFor("u", C, FLEET, Date.now() + 2000);
    expect(d2?.text).toContain("pair 2: 1.1% after fees");
    expect(d2?.text).not.toContain("Reminder: the recurring run");
  });
});
