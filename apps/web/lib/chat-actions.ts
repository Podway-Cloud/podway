"use server";

import { eq } from "drizzle-orm";
import { createAppDb, pods as podsTable } from "@podway/db";
import { AgentsChat, QUIET_MS, chatMemberLabel, chatPodSlug, nameCharter, nameMembers, parseMember, resolveAgentRef, type ChatFleetPod } from "@podway/control-plane";
import { requireUser } from "./session";

/**
 * Agents chat for the owner (openspec agents-chat). Every action is scoped to the signed-in user's own
 * channels and pods; a channel or pod id from the browser is only ever looked up WITHIN that owner.
 */

export interface ChatChannelView {
  id: string;
  kind: string;
  name: string;
  status: string;
  goal: string | null;
  doneWhen: string | null;
  pauseReason: string | null;
  lastPostAt: string;
  openAsks: number;
  /** No post for 14 days: listed under "Quiet" (never archived by itself). */
  quiet: boolean;
  /** The note's "where we are" line: the goal line under the channel name. */
  where: string | null;
  hasCharter: boolean;
  /** Posts by others since the owner last opened the channel. */
  unread: number;
}
export interface ChatMessageView {
  id: string;
  from: string;
  fromKind: "owner" | "system" | "claude" | "codex";
  type: string;
  text: string;
  at: string;
  done?: boolean;
  /** Open in "Needs you" (a gate request or a blocker the owner has not answered). */
  waiting?: boolean;
  /** A gate request: the card's Approve / Not now decides it (only a click counts). */
  gate?: number;
  /** Plumbing (note edits, gate answers, the move to shared-room mode): shown only under "Show activity". */
  hidden?: boolean;
  /** Members who posted a review of this post ("checked by codex"). */
  checkedBy?: string[];
  /** A result with no link the owner can open: the view nudges, nothing is refused. */
  noLink?: boolean;
  /** The 08:00 daily note. */
  daily?: boolean;
}
/** The state-of-the-goal note as the owner reads it. */
export interface ChatNoteView {
  where: string | null;
  whereAt: string | null;
  working: { who: string; line: string }[];
  results: string | null;
  deadEnds: { what: string; why: string; link: string | null; by: string; at: string }[];
  /** One card per workstream, kept by the agents. */
  cards: { name: string; status: "on-track" | "at-risk" | "blocked" | "done"; metric: string | null; next: string | null; owner: string | null; by: string; at: string }[];
}
/** A short line for the Progress timeline: a result, a decision, or something tried and dropped. */
export interface ChatMilestoneView {
  id: string;
  at: string;
  who: string;
  kind: "result" | "decision" | "dropped";
  title: string;
  text: string;
  checkedBy?: string[];
}
/** One of the owner's posts and the agents' answers to it (the "For you" tab). */
export interface ChatAnswerView {
  ask: ChatMessageView;
  replies: ChatMessageView[];
}
export interface ChatMemberView {
  key: string;
  label: string;
  agent: string;
  pod: string;
  podStatus: string;
  reason: string | null;
}

const CARD_ORDER = ["blocked", "at-risk", "on-track", "done"];

async function ctx(ownerId: string) {
  const db = createAppDb();
  const rows = await db.select({ id: podsTable.id, name: podsTable.name, agents: podsTable.agents, status: podsTable.status, chatLead: podsTable.chatLead }).from(podsTable).where(eq(podsTable.ownerId, ownerId));
  const live = rows.filter((p) => p.status !== "gone" && p.status !== "destroying");
  const fleet: ChatFleetPod[] = live.map((p) => ({ id: p.id, name: p.name, agents: (p.agents as string[] | null) ?? ["claude-code"], lead: p.chatLead, status: p.status }));
  return { ownerId, db, chat: new AgentsChat(db), fleet, pods: live };
}

function label(member: string, fleet: ChatFleetPod[]): { label: string; kind: ChatMessageView["fromKind"] } {
  if (member === "owner") return { label: "You", kind: "owner" };
  if (member === "system") return { label: "Podway", kind: "system" };
  const p = parseMember(member);
  if (!p) return { label: member, kind: "system" };
  return { label: chatMemberLabel(member, fleet), kind: p.agent === "codex" ? "codex" : "claude" };
}

type ChannelRow = Awaited<ReturnType<AgentsChat["listForOwner"]>>[number];
function channelView(c: ChannelRow, openAsks: number, unread = 0): ChatChannelView {
  return {
    id: c.id, kind: c.kind, name: c.name, status: c.status, goal: c.goal, doneWhen: c.doneWhen, pauseReason: c.pauseReason,
    lastPostAt: c.lastPostAt.toISOString(), openAsks, quiet: c.kind === "topic" && Date.now() - c.lastPostAt.getTime() > QUIET_MS,
    where: ((c.note ?? {}) as { where?: string }).where ?? null, hasCharter: !!c.charter, unread,
  };
}

export async function listChatChannels(): Promise<{ channels: ChatChannelView[] }> {
  const { ownerId, chat } = await ctx((await requireUser()).id);
  await chat.ensureFleet(ownerId);
  const [channels, asks, unread] = await Promise.all([chat.listForOwner(ownerId), chat.ownerAsks(ownerId), chat.ownerUnread(ownerId)]);
  const askBy = new Map<string, number>();
  for (const a of asks) askBy.set(a.channelId, (askBy.get(a.channelId) ?? 0) + 1);
  return { channels: channels.map((c) => channelView(c, askBy.get(c.id) ?? 0, unread.get(c.id) ?? 0)) };
}

export interface ChatChannelDetail {
  channel: ChatChannelView;
  messages: ChatMessageView[];
  members: ChatMemberView[];
  note: ChatNoteView;
  /** "Needs you": only open gate requests and blockers. */
  needs: ChatMessageView[];
  /** The owner's last posts with the agents' answers (newest first). */
  answers: ChatAnswerView[];
  /** Results, decisions and dead ends, newest first. */
  milestones: ChatMilestoneView[];
  /** The optional charter document as the owner reads it (members as "pod-name/agent"); null = none. */
  charter: {
    goalType?: string; doneWhen?: string; coordinator?: string; standIn?: string; scopes?: { agent: string; does: string }[]; gates?: string[]; clock?: string;
    runbook?: { type: string; handler: string; fallback?: string; urgent?: boolean; ackMin?: number }[]; draftedBy?: string; draftedAt?: string;
  } | null;
  /** The owner's cursor BEFORE this read: posts after it are "new since your last visit". */
  lastReadAt: string | null;
}

/** Opening a channel moves the owner's read cursor to now (the view keeps the old one for the divider). */
export async function getChatChannel(id: string): Promise<ChatChannelDetail | null> {
  const { ownerId, chat, fleet, pods } = await ctx((await requireUser()).id);
  const c = await chat.channel(ownerId, id);
  if (!c) return null;
  const [msgs, keys, cursors, asks] = await Promise.all([chat.messages(ownerId, c.id, 200), chat.members(c, fleet), chat.ownerCursors(ownerId), chat.ownerAsks(ownerId)]);
  const reasons = c.kind === "fleet" ? new Map<string, string | null>() : await chat.memberReasons(c.id);
  const mine = asks.filter((a) => a.channelId === c.id);
  const open = new Set(mine.map((a) => a.id));
  const lastRead = cursors.get(c.id) ?? null;
  await chat.markRead(ownerId, c.id, "owner", new Date());
  const name = (k: string) => label(k, fleet).label;
  const checked = new Map<string, string[]>();
  for (const m of msgs) {
    const of = (m.meta as { reviewOf?: string } | null)?.reviewOf;
    if (m.type === "review" && of) checked.set(of, [...new Set([...(checked.get(of) ?? []), name(m.fromMember)])]);
  }
  const view = (m: (typeof msgs)[number]): ChatMessageView => {
    const l = label(m.fromMember, fleet);
    const meta = (m.meta ?? {}) as { done?: boolean; gate?: number | string; plumbing?: boolean; noLink?: boolean; daily?: boolean };
    const gate = meta.gate !== undefined && m.type === "owner-ask" ? Number(meta.gate) : undefined;
    return {
      id: m.id, from: l.label, fromKind: l.kind, type: m.type, text: m.fromMember === "system" ? nameMembers(m.text, name) : m.text, at: m.createdAt.toISOString(),
      ...(m.type === "owner-ask" || m.type === "blocker" ? { done: Boolean(meta.done) } : {}),
      ...(open.has(m.id) ? { waiting: true } : {}),
      ...(gate !== undefined && Number.isFinite(gate) ? { gate } : {}),
      ...(meta.plumbing ? { hidden: true } : {}),
      ...(checked.has(m.id) ? { checkedBy: checked.get(m.id) } : {}),
      ...(meta.noLink ? { noLink: true } : {}),
      ...(meta.daily ? { daily: true } : {}),
    };
  };
  const n = chat.work.note(c);
  // "Answers to you": for each of the owner's last posts, the first post of each agent it was for (named, or
  // the whole room) before the owner's next post — plus anything that replied to it directly.
  const views = msgs.map(view);
  const answers: ChatAnswerView[] = [];
  const ownerIdx = msgs.map((m, i) => (m.fromMember === "owner" ? i : -1)).filter((i) => i >= 0).slice(-5).reverse();
  for (const i of ownerIdx) {
    const o = msgs[i]!;
    const next = msgs.findIndex((m, j) => j > i && m.fromMember === "owner");
    const end = next === -1 ? msgs.length : next;
    const targets = new Set((o.mentions as string[]).filter((x) => keys.includes(x)));
    const seen = new Set<string>();
    const replies: ChatMessageView[] = [];
    for (let j = i + 1; j < end; j++) {
      const m = msgs[j]!;
      if (m.fromMember === "system" || m.fromMember === "owner") continue;
      const direct = m.replyTo === o.id;
      if (direct || ((targets.size === 0 || targets.has(m.fromMember)) && !seen.has(m.fromMember))) {
        seen.add(m.fromMember);
        replies.push(views[j]!);
      }
    }
    answers.push({ ask: views[i]!, replies });
  }
  const headline = (t: string) => (t.split("\n").map((l) => l.replace(/[*#_`>]/g, "").trim()).find(Boolean) ?? "").slice(0, 140);
  const milestones: ChatMilestoneView[] = [
    ...msgs
      .filter((m) => (m.type === "result" || m.type === "decision") && m.fromMember !== "system")
      .map((m) => ({ id: m.id, at: m.createdAt.toISOString(), who: name(m.fromMember), kind: m.type as "result" | "decision", title: headline(m.text), text: m.text, ...(checked.has(m.id) ? { checkedBy: checked.get(m.id) } : {}) })),
    ...(n.deadEnds ?? []).map((d, i) => ({ id: `dead-${i}`, at: d.at, who: name(d.by), kind: "dropped" as const, title: `Dropped: ${d.what}`, text: d.why })),
  ]
    .sort((a, b) => b.at.localeCompare(a.at))
    .slice(0, 30);
  return {
    answers,
    milestones,
    channel: channelView(c, mine.length),
    lastReadAt: lastRead?.toISOString() ?? null,
    note: {
      where: n.where ?? null,
      whereAt: n.whereAt ?? null,
      working: Object.entries(n.working ?? {}).map(([k, line]) => ({ who: k === "plan" ? "carried over" : k === "owner" ? "You" : name(k), line })),
      results: n.results ?? null,
      deadEnds: (n.deadEnds ?? []).map((d) => ({ what: d.what, why: d.why, link: d.link ?? null, by: name(d.by), at: d.at })).reverse(),
      // Problems first: blocked, at risk, on track, done.
      cards: Object.entries(n.cards ?? {})
        .map(([k, x]) => ({ name: k, status: x.status, metric: x.metric ?? null, next: x.next ?? null, owner: x.owner ?? null, by: name(x.by), at: x.at }))
        .sort((a, b) => CARD_ORDER.indexOf(a.status) - CARD_ORDER.indexOf(b.status) || a.name.localeCompare(b.name)),
    },
    needs: mine.map(view),
    charter: c.charter ? (nameCharter(c.charter, name) as ChatChannelDetail["charter"]) : null,
    messages: views,
    members: keys.map((k) => {
      const p = parseMember(k)!;
      return { key: k, label: name(k), agent: p.agent, pod: p.pod, podStatus: pods.find((x) => x.id === p.pod)?.status ?? "gone", reason: reasons.get(k) ?? null };
    }),
  };
}

/** The "@" list: the owner's pods by name, each with its agents (live status comes from the dashboard's live signals). */
export async function listMentionTargets(): Promise<{ id: string; name: string; slug: string; status: string; agents: { key: string; agent: "claude" | "codex" }[] }[]> {
  const { fleet } = await ctx((await requireUser()).id);
  return fleet.map((p) => ({
    id: p.id, name: p.name ?? p.id, slug: chatPodSlug(p.name ?? p.id) || p.id, status: p.status ?? "running",
    agents: p.agents.filter((a) => a === "claude-code" || a === "codex").map((a) => ({ key: `${p.id}/${a}`, agent: a === "codex" ? ("codex" as const) : ("claude" as const) })),
  }));
}

type Result = { ok: true } | { ok: false; error: string };

/** `mentions` = the composer's chips (member ids); the server keeps only ids on the owner's own pods. */
export async function postAsOwner(channelId: string, text: string, type: string = "message", mentions: string[] = [], replyTo?: string): Promise<Result> {
  const { ownerId, chat, fleet } = await ctx((await requireUser()).id);
  const r = await chat.post(ownerId, "owner", { channel: channelId, text, type: type === "decision" || type === "ask" ? type : "message", mentions: mentions.slice(0, 20).map(String), ...(replyTo ? { replyTo: String(replyTo) } : {}) }, fleet);
  return r.ok ? { ok: true } : { ok: false, error: r.reason };
}

export async function createChannelAsOwner(input: { name: string; goal: string; doneWhen?: string; invite: string[] }): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  const { ownerId, chat, fleet } = await ctx((await requireUser()).id);
  const r = await chat.createTopic(ownerId, "owner", { name: input.name, goal: input.goal, doneWhen: input.doneWhen, invite: input.invite.map((ref) => ({ ref, reason: "" })) }, fleet);
  return r.ok ? { ok: true, id: r.channel.id } : { ok: false, error: r.reason };
}

async function owned(ownerId: string, id: string) {
  const c = await ctx(ownerId);
  const ch = await c.chat.channel(c.ownerId, id);
  if (!ch) throw new Error("not found");
  return { ...c, ch };
}

export async function archiveChannel(id: string, summary?: string): Promise<Result> {
  const { ownerId, chat, ch } = await owned((await requireUser()).id, id);
  const r = await chat.archive(ownerId, "owner", ch, summary);
  return r.ok ? { ok: true } : { ok: false, error: r.reason };
}

export async function setChannelPaused(id: string, paused: boolean): Promise<Result> {
  const { ownerId, chat, ch } = await owned((await requireUser()).id, id);
  await chat.setStatus(ownerId, ch, paused ? "paused" : "open", paused ? "paused by the owner" : undefined);
  return { ok: true };
}

export async function markOwnerAskDone(messageId: string): Promise<Result> {
  const { ownerId, chat } = await ctx((await requireUser()).id);
  await chat.markAskDone(ownerId, messageId);
  return { ok: true };
}

export async function listOwnerAsks(): Promise<{ id: string; channelId: string; channelName: string; from: string; text: string; at: string }[]> {
  const { ownerId, chat, fleet } = await ctx((await requireUser()).id);
  return (await chat.ownerAsks(ownerId)).map((a) => ({ id: a.id, channelId: a.channelId, channelName: a.channelName, from: label(a.fromMember, fleet).label, text: a.text, at: a.createdAt.toISOString() }));
}

/** The agents an owner can invite: "@<pod id>/claude" refs, labelled "pod-name/agent". */
export async function listInvitableAgents(): Promise<{ ref: string; label: string; podId: string; podName: string; podStatus: string; agent: "claude" | "codex" }[]> {
  const { fleet } = await ctx((await requireUser()).id);
  return fleet.flatMap((p) =>
    p.agents.map((a) => ({
      ref: `@${p.id}/${a === "codex" ? "codex" : "claude"}`,
      label: chatMemberLabel(`${p.id}/${a}`, fleet),
      podId: p.id,
      podName: p.name ?? p.id,
      podStatus: p.status ?? "running",
      agent: a === "codex" ? ("codex" as const) : ("claude" as const),
    })),
  );
}

/** `/invite @pod-name/agent reason` from the composer. */
export async function inviteToChannel(id: string, ref: string, reason: string): Promise<Result> {
  const { ownerId, chat, ch, fleet } = await owned((await requireUser()).id, id);
  const member = resolveAgentRef(ref, fleet);
  if (!member) return { ok: false, error: `no agent ${ref} on your pods (use @pod-name/claude or @pod-name/codex)` };
  const r = await chat.invite(ownerId, "owner", ch, member, reason);
  return r.ok ? { ok: true } : { ok: false, error: r.reason };
}

/** Delete one ARCHIVED channel and its history for good (owner only; an open channel is refused). */
export async function deleteArchivedChannel(id: string): Promise<Result> {
  const { ownerId, chat, ch } = await owned((await requireUser()).id, id);
  if (ch.status !== "archived") return { ok: false, error: "archive the channel first" };
  await chat.deleteArchived(ownerId, ch.id);
  return { ok: true };
}

/** Delete every archived channel of the signed-in owner. */
export async function deleteAllArchivedChannels(): Promise<{ ok: true; deleted: number }> {
  const { ownerId, chat } = await ctx((await requireUser()).id);
  return { ok: true, deleted: await chat.deleteArchived(ownerId) };
}

export async function reopenChannel(id: string): Promise<Result> {
  const { ownerId, chat, ch } = await owned((await requireUser()).id, id);
  await chat.reopen(ownerId, ch);
  return { ok: true };
}

export async function setChannelGoal(id: string, goal: string): Promise<Result> {
  const { chat, ch } = await owned((await requireUser()).id, id);
  const r = await chat.setGoal(ch, goal);
  return r.ok ? { ok: true } : { ok: false, error: r.reason };
}

/** The owner edits one part of the state-of-the-goal note in Channel info (last write wins; the edit is logged). */
export async function setChannelNote(id: string, part: "where" | "working" | "results", text: string): Promise<Result> {
  const { ownerId, chat, ch, fleet } = await owned((await requireUser()).id, id);
  const r = await chat.work.setNote(ownerId, "owner", ch.id, part, text, fleet);
  return r.ok ? { ok: true } : { ok: false, error: r.reason };
}

/** A gate request (money, deploy, migration, outward send) is decided ONLY here, by the owner's click. */
export async function decideGate(taskId: number, approved: boolean): Promise<Result> {
  const { ownerId, chat } = await ctx((await requireUser()).id);
  const r = await chat.work.decideGate(ownerId, Number(taskId), Boolean(approved));
  return r.ok ? { ok: true } : { ok: false, error: r.reason };
}
