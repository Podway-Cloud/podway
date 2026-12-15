import { and, desc, eq, gt, lt, or, sql } from "@podway/db";
import { chatChannels, chatMessages, chatResourceClaims, chatTasks, user, type Database } from "@podway/db";
import type { AgentsChat, ChannelRow, ChatFleetPod, Refused } from "./agents-chat.js";
import { chatMemberLabel, ownerDay, resolveAgentRef } from "./agents-chat.js";

/**
 * The shared room (openspec agents-shared-room, 2026-11-06). The channel is NOT a control system: agents keep
 * their own loop and task list on their own pods, and the room only holds what they share — the state-of-the-goal
 * note, dead ends, gate requests the owner approves, locks on real shared resources, standing events and
 * recurring reminders, and the owner's daily note. Nothing here stops an agent or pings the owner except a gate
 * request (the agent keeps working while it waits) and a blocker post.
 */

export type TaskRow = typeof chatTasks.$inferSelect;
type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];

/** The parts of the note an agent or the owner edits; dead ends are appended with their own command. */
export const NOTE_PARTS = ["where", "working", "results"] as const;
export type NotePart = (typeof NOTE_PARTS)[number];
export interface DeadEnd {
  what: string;
  why: string;
  link?: string;
  by: string;
  at: string;
}
export interface ChatNote {
  where?: string;
  whereAt?: string;
  /** One line per agent (member key → line); "plan" = the hint carried over from the old plan engine. */
  working?: Record<string, string>;
  results?: string;
  deadEnds?: DeadEnd[];
  /** One card per workstream, kept by the agents (owner, 2026-11-08): the owner's Progress tab. */
  cards?: Record<string, Card>;
  /** member key → ISO time: no wakes or digests for that agent here until then (the owner still wakes it). */
  quiet?: Record<string, string>;
}
export const CARD_STATUS = ["on-track", "at-risk", "blocked", "done"] as const;
export type CardStatus = (typeof CARD_STATUS)[number];
export interface Card {
  status: CardStatus;
  /** The one number vs its bar, e.g. "403 of 300 decisions". */
  metric?: string;
  /** "<date> <who>", e.g. "Mon 9 Nov 08:15 — claude measures". */
  next?: string;
  /** What the owner must do, or "nothing". */
  owner?: string;
  by: string;
  at: string;
}
const CARD_NAME_RE = /^[\p{L}\p{N}][\p{L}\p{N} ._'&()/-]{0,47}$/u;
const MAX_CARDS = 12;
/** Resources a lock may name: shared things only. Ordinary work needs no lock. */
export const LOCK_PREFIXES = ["deploy:", "db:", "pay:", "send:", "migrate:"] as const;
/** A lock on these needs a gate the owner approved for the same agent in the last 24 h. */
export const GATE_GUARDS = ["deploy:", "migrate:", "send:", "pay:"] as const;
export const LOCK_DEFAULT_MIN = 60;
export const LOCK_MAX_MIN = 240;
export const NOTE_STALE_MS = 48 * 3600_000;
export const DAILY_HOUR = 8;
const DAY_MS = 24 * 3600_000;
const KEY_RE = /^[a-z0-9_-]{1,32}$/;
const RES_RE = /^[A-Za-z0-9._:/-]{1,80}$/;
const MAX_DEADENDS = 100;

export interface Charter {
  goalType?: string;
  doneWhen?: string;
  coordinator?: string;
  standIn?: string;
  scopes?: { agent: string; does: string }[];
  gates?: string[];
  runbook?: { type: string; handler: string; fallback?: string; urgent?: boolean }[];
  clock?: string;
  draftedBy?: string;
  draftedAt?: string;
}

/** The charter as people read it: member keys shown as "pod-name/agent". */
export function nameCharter(raw: unknown, label: (m: string) => string): unknown {
  const c = raw as Charter;
  const l = (m?: string) => (m ? label(m) : m);
  return {
    ...c,
    ...(c.coordinator ? { coordinator: l(c.coordinator) } : {}),
    ...(c.standIn ? { standIn: l(c.standIn) } : {}),
    ...(c.draftedBy ? { draftedBy: c.draftedBy === "owner" ? "you" : l(c.draftedBy) } : {}),
    ...(c.scopes ? { scopes: c.scopes.map((x) => ({ ...x, agent: l(x.agent) })) } : {}),
    ...(c.runbook ? { runbook: c.runbook.map((r) => ({ ...r, handler: l(r.handler), ...(r.fallback ? { fallback: l(r.fallback) } : {}) })) } : {}),
  };
}

// ---- clocks --------------------------------------------------------------------------------------

const DOW: Record<string, number> = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };
/** "daily 09:00" | "weekly mon 09:00" | "monthly 1 09:00" | a 5-field cron line → 5 cron fields, or null. */
export function clockToCron(clock: string): string[] | null {
  const c = clock.trim().toLowerCase();
  const hm = (s: string | undefined) => (s && /^\d{1,2}:\d{2}$/.test(s) ? s.split(":").map(Number) : null);
  let m: RegExpMatchArray | null;
  if ((m = c.match(/^daily\s+(\S+)$/)) && hm(m[1])) return [`${hm(m[1])![1]}`, `${hm(m[1])![0]}`, "*", "*", "*"];
  if ((m = c.match(/^weekly\s+([a-z]{3})\s+(\S+)$/)) && DOW[m[1]!] != null && hm(m[2])) return [`${hm(m[2])![1]}`, `${hm(m[2])![0]}`, "*", "*", `${DOW[m[1]!]}`];
  if ((m = c.match(/^monthly\s+(\d{1,2})\s+(\S+)$/)) && hm(m[2])) return [`${hm(m[2])![1]}`, `${hm(m[2])![0]}`, m[1]!, "*", "*"];
  const f = c.split(/\s+/);
  return f.length === 5 && f.every((x) => /^[\d*,/-]+$/.test(x)) ? f : null;
}
function cronField(f: string, v: number): boolean {
  return f.split(",").some((part) => {
    const [range, step] = part.split("/");
    const st = step ? Number(step) : 1;
    const [a, b] = range === "*" ? [0, 99] : range!.includes("-") ? range!.split("-").map(Number) : [Number(range), step ? 99 : Number(range)];
    return v >= a! && v <= b! && (v - (range === "*" ? 0 : a!)) % st === 0;
  });
}
/** The owner-local minute parts for a UTC instant. */
function localParts(tz: string | null | undefined, at: number): { min: number; hour: number; dom: number; mon: number; dow: number } {
  let p: Record<string, string>;
  try {
    p = Object.fromEntries(
      new Intl.DateTimeFormat("en-US", { timeZone: tz || "UTC", hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", weekday: "short" })
        .formatToParts(new Date(at))
        .map((x) => [x.type, x.value]),
    );
  } catch {
    return localParts("UTC", at);
  }
  const dow = DOW[(p.weekday ?? "").toLowerCase().slice(0, 3)] ?? 0;
  return { min: Number(p.minute), hour: Number(p.hour), dom: Number(p.day), mon: Number(p.month), dow };
}
export function cronMatches(cron: string[], tz: string | null | undefined, at: number): boolean {
  const t = localParts(tz, at);
  return cronField(cron[0]!, t.min) && cronField(cron[1]!, t.hour) && cronField(cron[2]!, t.dom) && cronField(cron[3]!, t.mon) && cronField(cron[4]!, t.dow);
}

/** The owner's daily note email (the gateway wires its mailer; absent → channel only, e.g. self-host). */
export type ChatMailer = (to: string, subject: string, content: { name?: string | null; heading: string; paragraphs: string[]; footer: string }) => Promise<void>;

export class ChatWork {
  /** Per owner: the last sweep, so the reconcile loop runs it at most every 30 s. */
  private readonly swept = new Map<string, number>();
  constructor(
    private readonly db: Database,
    private readonly chat: AgentsChat,
    private readonly mail?: ChatMailer,
  ) {}

  async get(ownerId: string, id: number): Promise<TaskRow | null> {
    if (!Number.isInteger(id)) return null;
    return (await this.db.select().from(chatTasks).where(and(eq(chatTasks.ownerId, ownerId), eq(chatTasks.id, id))).limit(1))[0] ?? null;
  }

  private async topic(ownerId: string, by: string, chRef: string, fleet: ChatFleetPod[]): Promise<ChannelRow | Refused> {
    const ch = await this.chat.channel(ownerId, chRef);
    if (!ch || ch.kind !== "topic" || ch.status === "archived") return { ok: false, reason: `no open topic channel ${chRef}` };
    if (by !== "owner" && !(await this.chat.members(ch, fleet)).includes(by)) return { ok: false, reason: `you are not a member of #${ch.name}` };
    return ch;
  }

  // ---- the state-of-the-goal note ---------------------------------------------------------------

  note(ch: ChannelRow): ChatNote {
    return (ch.note ?? {}) as ChatNote;
  }

  /**
   * `podway chat note #ch --part where|working|results "…"` (or the owner in Channel info). Each part is edited
   * on its own and the last write wins; "working" is one line per agent (the owner's edit replaces them all).
   * Every edit leaves a hidden line with the change, so nothing is lost.
   */
  async setNote(ownerId: string, by: string, chRef: string, part: string, text: string, fleet: ChatFleetPod[], now = Date.now()): Promise<{ ok: true } | Refused> {
    if (!(NOTE_PARTS as readonly string[]).includes(part)) return { ok: false, reason: `part is ${NOTE_PARTS.join(" | ")} (dead ends: podway chat deadend)` };
    const ch = await this.topic(ownerId, by, chRef, fleet);
    if ("ok" in ch) return ch;
    const t = text.trim().slice(0, 2000);
    const note = this.note(ch);
    let before: string;
    if (part === "working") {
      const w = { ...(note.working ?? {}) };
      if (by === "owner") {
        before = Object.values(w).join(" · ");
        note.working = t ? { owner: t } : {};
      } else {
        before = w[by] ?? "";
        if (t) w[by] = t;
        else delete w[by];
        delete w.plan; // the carried-over hint goes once an agent writes its own line
        note.working = w;
      }
    } else if (part === "where") {
      before = note.where ?? "";
      note.where = t || undefined;
      note.whereAt = new Date(now).toISOString();
    } else {
      before = note.results ?? "";
      note.results = t || undefined;
    }
    await this.db.update(chatChannels).set({ note: note as Record<string, unknown> }).where(eq(chatChannels.id, ch.id));
    const who = by === "owner" ? "the owner" : chatMemberLabel(by, fleet);
    await this.chat.notice(ownerId, ch, `Note · ${part} edited by ${who}: ${before ? `"${before.slice(0, 160)}" → ` : ""}"${t.slice(0, 300)}"`, [], { plumbing: true, note: part });
    return { ok: true };
  }

  /**
   * `podway chat card #ch "<name>" --status on-track|at-risk|blocked|done [--metric …] [--next …] [--owner …]`
   * (or `--remove`). The agents keep their own cards; only the format is checked, never the work.
   */
  async setCard(
    ownerId: string,
    by: string,
    chRef: string,
    name: string,
    f: { status?: string; metric?: string; next?: string; owner?: string; remove?: boolean },
    fleet: ChatFleetPod[],
    now = Date.now(),
  ): Promise<{ ok: true } | Refused> {
    const n = name.trim();
    if (!CARD_NAME_RE.test(n)) return { ok: false, reason: 'a card name is 1–48 letters/digits, e.g. "Prediction bot"' };
    const ch = await this.topic(ownerId, by, chRef, fleet);
    if ("ok" in ch) return ch;
    const note = this.note(ch);
    const cards = { ...(note.cards ?? {}) };
    if (f.remove) {
      delete cards[n];
    } else {
      const status = (f.status ?? cards[n]?.status ?? "") as CardStatus;
      if (!(CARD_STATUS as readonly string[]).includes(status)) return { ok: false, reason: `--status is ${CARD_STATUS.join(" | ")}` };
      if (!cards[n] && Object.keys(cards).length >= MAX_CARDS) return { ok: false, reason: `at most ${MAX_CARDS} cards per channel — remove a done one first (--remove)` };
      const clip = (v: string | undefined, old: string | undefined) => (v === undefined ? old : v.trim().slice(0, 120) || undefined);
      cards[n] = { status, metric: clip(f.metric, cards[n]?.metric), next: clip(f.next, cards[n]?.next), owner: clip(f.owner, cards[n]?.owner), by, at: new Date(now).toISOString() };
    }
    note.cards = cards;
    await this.db.update(chatChannels).set({ note: note as Record<string, unknown> }).where(eq(chatChannels.id, ch.id));
    await this.chat.notice(ownerId, ch, `Card · ${n} ${f.remove ? "removed" : `→ ${cards[n]!.status}`} (${chatMemberLabel(by, fleet)})`, [], { plumbing: true, card: n });
    return { ok: true };
  }

  /** `podway chat quiet #ch --until <time>`: no wakes or digests for this agent here until then (empty = clear). */
  async setQuiet(ownerId: string, by: string, chRef: string, until: string, fleet: ChatFleetPod[], now = Date.now()): Promise<{ ok: true; until: string | null } | Refused> {
    const ch = await this.topic(ownerId, by, chRef, fleet);
    if ("ok" in ch) return ch;
    const t = until.trim() ? Date.parse(until.trim()) : NaN;
    if (until.trim() && (!Number.isFinite(t) || t <= now)) return { ok: false, reason: '--until is a future time, e.g. "2026-11-09T08:15Z"' };
    const note = this.note(ch);
    const quiet = { ...(note.quiet ?? {}) };
    if (Number.isFinite(t)) quiet[by] = new Date(Math.min(t, now + 14 * DAY_MS)).toISOString();
    else delete quiet[by];
    note.quiet = quiet;
    await this.db.update(chatChannels).set({ note: note as Record<string, unknown> }).where(eq(chatChannels.id, ch.id));
    return { ok: true, until: quiet[by] ?? null };
  }

  /** `podway chat deadend #ch "<what>" --why "…" [--link …]`: tried, failed, why — so nobody repeats it. */
  async deadend(ownerId: string, by: string, chRef: string, what: string, why: string, link: string | undefined, fleet: ChatFleetPod[], now = Date.now()): Promise<{ ok: true } | Refused> {
    const w = what.trim().slice(0, 300);
    const y = why.trim().slice(0, 500);
    if (!w || !y) return { ok: false, reason: 'usage: podway chat deadend #channel "what was tried" --why "why it failed" [--link URL]' };
    const ch = await this.topic(ownerId, by, chRef, fleet);
    if ("ok" in ch) return ch;
    const note = this.note(ch);
    const l = link?.trim().slice(0, 300);
    note.deadEnds = [...(note.deadEnds ?? []), { what: w, why: y, ...(l ? { link: l } : {}), by, at: new Date(now).toISOString() }].slice(-MAX_DEADENDS);
    await this.db.update(chatChannels).set({ note: note as Record<string, unknown> }).where(eq(chatChannels.id, ch.id));
    await this.chat.notice(ownerId, ch, `Dead end (${chatMemberLabel(by, fleet)}): ${w} — ${y}`, [], { plumbing: true, deadend: true });
    return { ok: true };
  }

  // ---- gate requests ----------------------------------------------------------------------------

  /**
   * `podway chat gate #ch "<what>" --guards pay:` — ask the owner before money moves, a deploy, a migration or an
   * outward send. It never blocks: the agent keeps working on other things, and the approval (or "not now")
   * wakes it. The same open request from the same agent is not asked twice.
   */
  async gate(ownerId: string, by: string, chRef: string, what: string, guards: string[], fleet: ChatFleetPod[], now = Date.now()): Promise<{ ok: true; id: number } | Refused> {
    const w = what.trim().replace(/\s+/g, " ").slice(0, 300);
    if (!w) return { ok: false, reason: 'usage: podway chat gate #channel "what you want to do" --guards pay:|deploy:|migrate:|send:' };
    const bad = guards.find((g) => !(GATE_GUARDS as readonly string[]).includes(g));
    if (bad) return { ok: false, reason: `unknown guard "${bad}" (${GATE_GUARDS.join(", ")})` };
    const ch = await this.topic(ownerId, by, chRef, fleet);
    if ("ok" in ch) return ch;
    const same = await this.db
      .select({ id: chatTasks.id })
      .from(chatTasks)
      .where(and(eq(chatTasks.ownerId, ownerId), eq(chatTasks.channelId, ch.id), eq(chatTasks.kind, "gate"), eq(chatTasks.status, "open"), eq(chatTasks.holder, by), eq(chatTasks.title, w)))
      .limit(1);
    if (same[0]) return { ok: true, id: same[0].id };
    const [row] = await this.db
      .insert(chatTasks)
      .values({ ownerId, channelId: ch.id, kind: "gate", title: w, holder: by, resources: guards, status: "open", createdBy: by, createdAt: new Date(now) })
      .returning({ id: chatTasks.id });
    await this.chat.ownerAsk(ownerId, ch, `${by === "owner" ? "You" : chatMemberLabel(by, fleet)} asks: ${w}`, { gate: row!.id }, now);
    return { ok: true, id: row!.id };
  }

  /** The owner's click on a gate card: approved (`ok`) or "not now". Either way the asker is woken. */
  async decideGate(ownerId: string, id: number, approved: boolean, now = Date.now()): Promise<{ ok: true } | Refused> {
    const t = await this.get(ownerId, id);
    if (!t || t.kind !== "gate") return { ok: false, reason: `no gate ${id}` };
    if (t.status !== "open") return { ok: false, reason: `gate ${id} is already decided` };
    await this.db
      .update(chatTasks)
      .set({ status: approved ? "done" : "dropped", result: approved ? "approved by the owner" : "not now", updatedAt: new Date(now) })
      .where(eq(chatTasks.id, id));
    const ch = (await this.chat.channel(ownerId, t.channelId))!;
    await this.chat.closeAsks(ownerId, ch.id, "gate", id);
    await this.chat.notice(ownerId, ch, `The owner ${approved ? "approved" : "said not now to"}: ${t.title}`, t.holder && t.holder !== "owner" ? [t.holder] : [], { gate: id, plumbing: true });
    return { ok: true };
  }

  // ---- locks on shared resources ----------------------------------------------------------------

  /**
   * `podway chat lock #ch deploy:podway-web [--minutes N]`: two agents must not deploy (or write a prod DB, or pay)
   * at once. Only shared resources take a lock; a guarded one needs a gate the owner approved for this agent. A
   * lock past its time is released silently.
   */
  async lock(ownerId: string, by: string, chRef: string, key: string, minutes: number | undefined, fleet: ChatFleetPod[], now = Date.now()): Promise<{ ok: true; until: Date } | Refused> {
    if (!RES_RE.test(key) || !LOCK_PREFIXES.some((p) => key.startsWith(p))) {
      return { ok: false, reason: `locks are only for shared things (${LOCK_PREFIXES.join(" ")}…); ordinary work needs no lock` };
    }
    const ch = await this.topic(ownerId, by, chRef, fleet);
    if ("ok" in ch) return ch;
    const guard = GATE_GUARDS.find((g) => key.startsWith(g));
    if (guard) {
      const ok = await this.db
        .select({ id: chatTasks.id })
        .from(chatTasks)
        .where(
          and(
            eq(chatTasks.ownerId, ownerId), eq(chatTasks.kind, "gate"), eq(chatTasks.status, "done"), eq(chatTasks.holder, by),
            gt(chatTasks.updatedAt, new Date(now - DAY_MS)), sql`${chatTasks.resources} @> ${JSON.stringify([guard])}::jsonb`,
          ),
        )
        .limit(1);
      if (!ok.length) return { ok: false, reason: `${guard} needs the owner's OK first: podway chat gate #${ch.name} "what you want to do" --guards ${guard} (keep working meanwhile)` };
    }
    const until = new Date(now + Math.max(1, Math.min(minutes ?? LOCK_DEFAULT_MIN, LOCK_MAX_MIN)) * 60_000);
    const got = await this.db
      .transaction(async (tx: Tx) => {
        const [t] = await tx
          .insert(chatTasks)
          .values({ ownerId, channelId: ch.id, kind: "lock", title: key, holder: by, resources: [key], status: "claimed", leaseUntil: until, createdBy: by, createdAt: new Date(now) })
          .returning({ id: chatTasks.id });
        const row = await tx
          .insert(chatResourceClaims)
          .values({ ownerId, key, taskId: t!.id, epoch: 1, leaseUntil: until })
          .onConflictDoUpdate({ target: [chatResourceClaims.ownerId, chatResourceClaims.key], set: { taskId: t!.id, epoch: 1, leaseUntil: until }, setWhere: lt(chatResourceClaims.leaseUntil, new Date(now)) })
          .returning({ key: chatResourceClaims.key });
        if (!row.length) tx.rollback();
        return true;
      })
      .catch(() => false);
    if (got) return { ok: true, until };
    const cur = await this.db
      .select({ holder: chatTasks.holder, until: chatResourceClaims.leaseUntil })
      .from(chatResourceClaims)
      .innerJoin(chatTasks, eq(chatTasks.id, chatResourceClaims.taskId))
      .where(and(eq(chatResourceClaims.ownerId, ownerId), eq(chatResourceClaims.key, key)))
      .limit(1);
    const who = cur[0]?.holder ? chatMemberLabel(cur[0].holder, fleet) : "another agent";
    return { ok: false, reason: `${key} is locked by ${who}${cur[0] ? ` until ${cur[0].until.toISOString().slice(11, 16)} UTC` : ""}; do something else and try later` };
  }

  async unlock(ownerId: string, by: string, key: string): Promise<{ ok: true } | Refused> {
    const cur = await this.db
      .select({ taskId: chatResourceClaims.taskId, holder: chatTasks.holder })
      .from(chatResourceClaims)
      .innerJoin(chatTasks, eq(chatTasks.id, chatResourceClaims.taskId))
      .where(and(eq(chatResourceClaims.ownerId, ownerId), eq(chatResourceClaims.key, key)))
      .limit(1);
    if (!cur[0]) return { ok: true };
    if (cur[0].holder !== by) return { ok: false, reason: `${key} is not your lock` };
    await this.db.delete(chatResourceClaims).where(and(eq(chatResourceClaims.ownerId, ownerId), eq(chatResourceClaims.key, key)));
    await this.db.update(chatTasks).set({ status: "done", leaseUntil: null }).where(eq(chatTasks.id, cur[0].taskId));
    return { ok: true };
  }

  // ---- the optional charter ---------------------------------------------------------------------

  /** An optional document anyone in the channel may write. It never blocks anything and nobody approves it. */
  async setCharter(ownerId: string, by: string, chRef: string, raw: unknown, fleet: ChatFleetPod[]): Promise<{ ok: true } | Refused> {
    const ch = await this.topic(ownerId, by, chRef, fleet);
    if ("ok" in ch) return ch;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, reason: "the charter is a JSON object" };
    if (JSON.stringify(raw).length > 8000) return { ok: false, reason: "the charter is over 8 KB; keep it short" };
    // Agent refs ("@pod-name/agent") are stored as member keys, so a handler or coordinator can be woken.
    const key = (r: unknown) => (typeof r === "string" ? (resolveAgentRef(r, fleet) ?? r) : r);
    const c = raw as Charter;
    const charter = {
      ...(raw as Record<string, unknown>),
      ...(c.coordinator ? { coordinator: key(c.coordinator) } : {}),
      ...(c.standIn ? { standIn: key(c.standIn) } : {}),
      ...(Array.isArray(c.scopes) ? { scopes: c.scopes.map((x) => ({ ...x, agent: key(x.agent) })) } : {}),
      ...(Array.isArray(c.runbook) ? { runbook: c.runbook.map((r) => ({ ...r, handler: key(r.handler), ...(r.fallback ? { fallback: key(r.fallback) } : {}) })) } : {}),
      draftedBy: by,
      draftedAt: new Date().toISOString(),
    };
    await this.db.update(chatChannels).set({ charter }).where(eq(chatChannels.id, ch.id));
    await this.chat.notice(ownerId, ch, `The charter was updated by ${by === "owner" ? "the owner" : chatMemberLabel(by, fleet)}.`, [], { plumbing: true });
    return { ok: true };
  }

  // ---- standing channels: events ----------------------------------------------------------------

  /**
   * `podway chat event #ch <type> <key> "<text>"`: a post that wakes the charter runbook's handler for that type
   * (nobody when there is none — it waits for the digests). The same type+key within 24 h folds into the first
   * post with a count and wakes nobody.
   */
  async event(ownerId: string, chRef: string, type: string, key: string, text: string, fleet: ChatFleetPod[], now = Date.now()): Promise<{ ok: true; joined: boolean; wakes: string[] } | Refused> {
    const ch = await this.chat.channel(ownerId, chRef);
    if (!ch || ch.kind !== "topic" || ch.status === "archived") return { ok: false, reason: `no open topic channel ${chRef}` };
    if (!KEY_RE.test(type) || !/^[A-Za-z0-9._:-]{1,80}$/.test(key)) return { ok: false, reason: "event type is a-z0-9-_ (≤ 32); key is ≤ 80 plain characters" };
    const eventKey = `${type}:${key}`;
    const prior = await this.db
      .select()
      .from(chatMessages)
      .where(and(eq(chatMessages.ownerId, ownerId), eq(chatMessages.channelId, ch.id), sql`${chatMessages.meta}->>'eventKey' = ${eventKey}`, gt(chatMessages.createdAt, new Date(now - DAY_MS))))
      .orderBy(desc(chatMessages.createdAt))
      .limit(1);
    if (prior[0]) {
      const count = Number((prior[0].meta as { count?: number }).count ?? 1) + 1;
      await this.db
        .update(chatMessages)
        .set({ meta: { ...(prior[0].meta as Record<string, unknown>), count }, text: `${prior[0].text.replace(/ \(×\d+\)$/, "")} (×${count})` })
        .where(and(eq(chatMessages.ownerId, ownerId), eq(chatMessages.id, prior[0].id)));
      return { ok: true, joined: true, wakes: [] };
    }
    const members = await this.chat.members(ch, fleet);
    const handler = ((ch.charter ?? {}) as Charter).runbook?.find((r) => r.type === type)?.handler;
    const wakes = handler && members.includes(handler) ? [handler] : [];
    await this.chat.notice(ownerId, ch, `Event ${type} ${key}: ${text.replace(/\s+/g, " ").slice(0, 300)}`, wakes, { eventKey, count: 1 });
    return { ok: true, joined: false, wakes };
  }

  // ---- the sweep ----------------------------------------------------------------------------------

  /**
   * Time-driven, quiet, at most every 30 s per owner: locks past their time are released silently; a recurring
   * clock posts its reminder; the owner's daily note goes out at 08:00 owner time. Nothing here asks the owner.
   */
  async sweep(ownerId: string, fleet: ChatFleetPod[], tz: string | null, now = Date.now(), force = false): Promise<void> {
    if (!force && now - (this.swept.get(ownerId) ?? 0) < 30_000) return;
    this.swept.set(ownerId, now);
    const nowD = new Date(now);
    const expired = await this.db
      .delete(chatResourceClaims)
      .where(and(eq(chatResourceClaims.ownerId, ownerId), lt(chatResourceClaims.leaseUntil, nowD)))
      .returning({ taskId: chatResourceClaims.taskId });
    for (const e of expired) await this.db.update(chatTasks).set({ status: "done", leaseUntil: null }).where(and(eq(chatTasks.id, e.taskId), eq(chatTasks.kind, "lock")));
    await this.db
      .update(chatTasks)
      .set({ status: "done", leaseUntil: null })
      .where(and(eq(chatTasks.ownerId, ownerId), eq(chatTasks.kind, "lock"), eq(chatTasks.status, "claimed"), lt(chatTasks.leaseUntil, nowD)));

    const channels = await this.db
      .select()
      .from(chatChannels)
      .where(and(eq(chatChannels.ownerId, ownerId), eq(chatChannels.kind, "topic"), or(eq(chatChannels.status, "open"), eq(chatChannels.status, "paused"))));
    const daily = localParts(tz, now).hour >= DAILY_HOUR ? ownerDay(tz, now) : null;
    for (const ch of channels) {
      const clock = ((ch.charter ?? {}) as Charter).clock;
      if (clock) await this.tickClock(ownerId, ch, clock, fleet, tz, now);
      if (daily && ch.dailyDay !== daily) await this.dailyNote(ownerId, ch, daily, fleet, now);
    }
  }

  /** A recurring reminder for every clock minute since the last tick (catches up a missed poll, ≤ 1 day). */
  private async tickClock(ownerId: string, ch: ChannelRow, clock: string, fleet: ChatFleetPod[], tz: string | null, now: number): Promise<void> {
    const cron = clockToCron(clock);
    if (!cron) return;
    const minute = Math.floor(now / 60_000) * 60_000;
    const last = ch.clockTick ? Date.parse(`${ch.clockTick}Z`) : NaN;
    const from = Number.isFinite(last) ? Math.max(last + 60_000, minute - DAY_MS) : minute;
    let fired = false;
    for (let t = from; t <= minute; t += 60_000) if (cronMatches(cron, tz, t)) fired = true;
    await this.db.update(chatChannels).set({ clockTick: new Date(minute).toISOString().slice(0, 16) }).where(eq(chatChannels.id, ch.id));
    if (!fired) return;
    const who = ((ch.charter ?? {}) as Charter).coordinator;
    const members = await this.chat.members(ch, fleet);
    await this.chat.notice(ownerId, ch, `Reminder: the recurring run is due (${clock}).`, who && members.includes(who) ? [who] : members);
  }

  /** The 5-line daily note — posted by the system (no turn), in the channel and by email. */
  async dailyNote(ownerId: string, ch: ChannelRow, day: string, fleet: ChatFleetPod[], now = Date.now()): Promise<string | null> {
    await this.db.update(chatChannels).set({ dailyDay: day }).where(eq(chatChannels.id, ch.id));
    const since = new Date(now - DAY_MS);
    const recent = await this.db
      .select({ type: chatMessages.type, from: chatMessages.fromMember })
      .from(chatMessages)
      .where(and(eq(chatMessages.ownerId, ownerId), eq(chatMessages.channelId, ch.id), gt(chatMessages.createdAt, since)));
    const note = this.note(ch);
    const deadToday = (note.deadEnds ?? []).filter((d) => Date.parse(d.at) > since.getTime()).length;
    const needs = (await this.chat.ownerAsks(ownerId)).filter((a) => a.channelId === ch.id);
    const agentPosts = recent.filter((m) => m.from !== "system" && m.from !== "owner").length;
    if (!agentPosts && !deadToday && !needs.length) return null; // a quiet day sends nothing
    const results = recent.filter((m) => m.type === "result").length;
    const checked = recent.filter((m) => m.type === "review").length;
    const findings = recent.filter((m) => m.type === "finding").length;
    const age = note.whereAt ? Math.round((now - Date.parse(note.whereAt)) / 3600_000) : null;
    const working = Object.entries(note.working ?? {})
      .filter(([k]) => k !== "plan")
      .map(([k, v]) => `${k === "owner" ? "you" : chatMemberLabel(k, fleet).split("/").pop()} — ${v.slice(0, 80)}`)
      .sort()
      .join(" · ");
    const gates = needs.filter((a) => a.type === "owner-ask").length;
    const blockers = needs.length - gates;
    const dayName = new Date(now).toLocaleDateString("en-US", { weekday: "short" });
    const lines = [
      `#${ch.name} · ${dayName}`,
      `Where: ${note.where ? note.where.slice(0, 200) : ch.goal ?? "—"}${age != null ? ` (note updated ${age} h ago)` : ""}`,
      `Done today: ${results} result${results === 1 ? "" : "s"}; ${checked} checked; ${findings} finding${findings === 1 ? "" : "s"}; ${deadToday} dead end${deadToday === 1 ? "" : "s"} added`,
      `Working on: ${working || "—"}`,
      `Needs you: ${needs.length ? [gates && `${gates} gate${gates === 1 ? "" : "s"}`, blockers && `${blockers} blocker${blockers === 1 ? "" : "s"}`].filter(Boolean).join(", ") : "nothing"}`,
    ];
    const text = lines.join("\n");
    const id = await this.chat.notice(ownerId, ch, text, [], { daily: day });
    if (this.mail) {
      const o = (await this.db.select({ email: user.email, name: user.name }).from(user).where(eq(user.id, ownerId)).limit(1))[0];
      if (o?.email) await this.mail(o.email, `#${ch.name}: daily note`, { name: o.name, heading: `#${ch.name}`, paragraphs: lines.slice(1), footer: "Your agents post this once a day. Open Agents chat to read more." }).catch(() => undefined);
    }
    return id;
  }
}
