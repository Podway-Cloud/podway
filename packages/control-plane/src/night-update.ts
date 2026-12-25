/**
 * Night auto-update (owner, 2026-10-13): for an account that turned on "Update idle pods automatically at
 * night", run the SAME idle bulk update the dashboard button runs (PodService.updateIdlePods — its rules
 * decide eligibility, not this file) once a night between 03:00 and 05:00 in the owner's timezone, then
 * email one summary: what updated, what was skipped and why. Default ON since 2026-10-15 (user.night_update_off).
 *
 * Pure of I/O: every side effect is a dependency. The box is protected by updateIdlePods' own
 * concurrency cap, the per-box gate, tonight's per-box cap and `mayStart` (the owner's window). Owners are read
 * one after another; the email goes out when the owner's batch has ENDED, so it names what really updated.
 * The "ran tonight" mark is durable (user.night_update_ran_on, via markRan): a gateway deploy inside the
 * window re-sent the summary on 2026-11-15 when it lived only in memory. The in-memory map is a fast path.
 */
import type { WatchEmail } from "./app-watch.js";

export interface NightOwner {
  id: string;
  /** IANA timezone, set when the owner turned the setting on. */
  tz: string;
  name: string | null;
  email: string | null;
  /** Persisted local date (YYYY-MM-DD) of the last run (user.night_update_ran_on); wins after a restart. */
  ranOn?: string | null;
}

/** A pod that is behind the pinned image (the summary's universe). */
export interface BehindPod {
  id: string;
  name: string | null;
  status: string;
  autoUpdate: string;
  t3Control: boolean;
  /** Why updates are held (a running job, `podway hold`), or absent when not held. */
  hold?: string | null;
}

export interface NightUpdateDeps {
  listOwners: () => Promise<NightOwner[]>;
  /** Persist "ran on <local date>" BEFORE the work. Returns false when that date was already recorded
   * (another gateway machine claimed it, e.g. during a rolling deploy) → skip. Absent = memory only. */
  markRan?: (ownerId: string, date: string) => Promise<boolean>;
  behindPods: (ownerId: string) => Promise<BehindPod[]>;
  /** PodService.updateIdlePods for this owner. `night` = their local date (the cap's key); `mayStart` = still
   * inside their window. `waiting` = eligible but over the cap; `done` = the ids that really updated. */
  updateIdle: (
    ownerId: string,
    run: { night: string; mayStart: () => boolean },
  ) => Promise<{ started: string[]; waiting: string[]; done: Promise<string[]> }>;
  /** Ask the agents of the pods tonight's run could not update to get ready (PodService
   * .askBusyPodsToGetReady); `skip` = the ids updateIdle started or left waiting. Absent = old behavior. */
  askReady?: (ownerId: string, skip: string[]) => Promise<string[]>;
  /** Names of pods updated since `sinceMs` because their agent said ready (for the email). */
  readyUpdatedSince?: (ownerId: string, sinceMs: number) => Promise<string[]>;
  sendEmail: (to: string, subject: string, content: WatchEmail) => Promise<void>;
  appUrl: string;
  now?: () => Date;
}

export const NIGHT_START_HOUR = 3;
export const NIGHT_END_HOUR = 5;

const inWindow = (hour: number) => hour >= NIGHT_START_HOUR && hour < NIGHT_END_HOUR;

/** The owner's local date (YYYY-MM-DD) and hour, or null for an unknown timezone. */
export function localDateHour(now: Date, tz: string): { date: string; hour: number } | null {
  try {
    const p = Object.fromEntries(
      new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" })
        .formatToParts(now)
        .map((x) => [x.type, x.value]),
    );
    return { date: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour) };
  } catch {
    return null;
  }
}

/** "a", "a and b", "a, b and c" — pod names in **bold** (the email layout renders it). */
function nameList(n: string[]): string {
  const b = n.map((x) => `**${x}**`);
  return b.length < 2 ? (b[0] ?? "") : `${b.slice(0, -1).join(", ")} and ${b[b.length - 1]}`;
}

function names(ps: BehindPod[]): string {
  return nameList(ps.map((p) => p.name ?? p.id));
}

/** The summary, one plain sentence per reason (owner, 2026-10-16: no per-pod repeats, no retry
 * promise for pods that are never retried). null = nothing worth an email. */
export interface SummaryOpts {
  /** Busy pods' agents were asked to get ready (askReady wired). */
  asked?: boolean;
  /** Names of pods updated since the last email because their agent said ready. */
  readyUpdated?: string[];
  /** Pods that were eligible but did not update: over the cap, night over, busy box, or a failed try. */
  waiting?: ReadonlySet<string>;
}

export function nightSummary(
  behind: BehindPod[],
  started: Set<string>,
  opts: SummaryOpts = {},
): { subject: string; paragraphs: string[] } | null {
  const updated = behind.filter((p) => started.has(p.id));
  const left = behind.filter((p) => !started.has(p.id) && opts.waiting?.has(p.id));
  const rest = behind.filter((p) => !started.has(p.id) && !left.includes(p));
  const off = rest.filter((p) => p.autoUpdate === "off");
  const t3 = rest.filter((p) => p.autoUpdate !== "off" && p.t3Control);
  const down = rest.filter((p) => p.autoUpdate !== "off" && !p.t3Control && p.status !== "running");
  const held = rest.filter((p) => p.hold && !off.includes(p) && !t3.includes(p) && !down.includes(p));
  const busy = rest.filter((p) => !off.includes(p) && !t3.includes(p) && !down.includes(p) && !held.includes(p));
  const ready = opts.readyUpdated ?? [];
  // Only an update or a retry is news. Pods we never touch (off, suspended, T3) would otherwise mail
  // the same lines every night. Neither is a pod that only waits for its turn.
  if (!updated.length && !busy.length && !ready.length && !held.length) return null;
  const one = (n: number, a: string, b: string) => (n === 1 ? a : b);
  const paragraphs: string[] = [];
  if (updated.length) paragraphs.push(`We updated ${names(updated)} to the latest version overnight.`);
  if (ready.length) {
    paragraphs.push(
      `Since yesterday, ${nameList(ready)} ${updated.length ? "also " : ""}updated when ${one(ready.length, "its agent was", "their agents were")} ready.`,
    );
  }
  if (busy.length) {
    const all = !updated.length && !ready.length && busy.length === behind.length;
    paragraphs.push(
      opts.asked
        ? all
          ? "All your pods were busy, so we asked their agents to get ready. Each one updates at its next safe point."
          : `${names(busy)} ${one(busy.length, "was", "were")} busy, so we asked ${one(busy.length, "its agent", "their agents")} to get ready. ${one(busy.length, "It updates", "Each one updates")} at its next safe point.`
        : all
          ? "All your pods were busy, so we didn't update any. We'll try again tonight."
          : `${names(busy)} ${one(busy.length, "was", "were")} busy, so we left ${one(busy.length, "it", "them")} alone. We'll try again tonight.`,
    );
  }
  if (left.length) paragraphs.push(`${names(left)} ${one(left.length, "is", "are")} still waiting for the update. We'll try again tonight.`);
  // One line per held pod: the reason is the point (what kept it from updating).
  for (const p of held) paragraphs.push(`**${p.name ?? p.id}** had a job running (${p.hold!.replace(/\*/g, "")}), so we left it alone. We'll try again tonight.`);
  if (t3.length) paragraphs.push(`${names(t3)} ${one(t3.length, "is", "are")} being driven by T3 Code, so we skipped ${one(t3.length, "it", "them")}.`);
  if (down.length) paragraphs.push(`${names(down)} ${one(down.length, "isn't", "aren't")} running, so we skipped ${one(down.length, "it", "them")}.`);
  if (off.length) {
    paragraphs.push(
      `${names(off)} ${one(off.length, "has", "have")} auto-update turned off, so ${one(off.length, "it's", "they're")} yours to update when it suits you.`,
    );
  }
  const n = updated.length + ready.length;
  const subject = !n
    ? "Your pods were busy last night"
    : updated.length
      ? n === 1
        ? "One of your pods updated overnight"
        : `${n} of your pods updated overnight`
      : n === 1
        ? "One of your pods updated"
        : `${n} of your pods updated`;
  return { subject, paragraphs };
}

export class NightUpdateService {
  private readonly ranOn = new Map<string, string>(); // ownerId → local date of the last run

  private sweeping = false;

  constructor(private readonly deps: NightUpdateDeps) {}

  /** One pass (call every ~15 min; a pass still running is never doubled). Returns the owners that ran. */
  async sweep(): Promise<string[]> {
    if (this.sweeping) return [];
    this.sweeping = true;
    try {
      return await this.pass();
    } finally {
      this.sweeping = false;
    }
  }

  private async pass(): Promise<string[]> {
    const clock = this.deps.now ?? (() => new Date());
    const ran: string[] = [];
    for (const o of await this.deps.listOwners()) {
      const now = clock(); // per owner: a long pass must not run anyone after their window
      const local = localDateHour(now, o.tz);
      if (!local || !inWindow(local.hour)) continue;
      if (o.ranOn === local.date || this.ranOn.get(o.id) === local.date) continue;
      this.ranOn.set(o.id, local.date);
      // A failed write still runs (the in-memory mark guards this process), like before persistence.
      if (this.deps.markRan && !(await this.deps.markRan(o.id, local.date).catch(() => true))) continue;
      ran.push(o.id);
      const behind = await this.deps.behindPods(o.id).catch(() => []);
      if (behind.length === 0) {
        // Nothing behind now, but pods may have updated during the day when their agent was ready.
        const readyUpdated = (await this.deps.readyUpdatedSince?.(o.id, now.getTime() - 24 * 3600_000).catch(() => [])) ?? [];
        if (readyUpdated.length) await this.email(o, [], new Set(), { asked: true, readyUpdated });
        continue;
      }
      const mayStart = () => inWindow(localDateHour(clock(), o.tz)!.hour);
      const run = await this.deps.updateIdle(o.id, { night: local.date, mayStart }).catch(() => ({ started: [], waiting: [], done: Promise.resolve([]) }));
      const picked = [...run.started, ...run.waiting];
      const asked = this.deps.askReady !== undefined;
      if (asked) await this.deps.askReady!(o.id, picked).catch(() => []);
      const readyUpdated = (await this.deps.readyUpdatedSince?.(o.id, now.getTime() - 24 * 3600_000).catch(() => [])) ?? [];
      // Not awaited: this owner's updates may take an hour, and the next owner must not wait for them.
      void run.done
        .catch(() => [] as string[])
        .then((updated) => this.email(o, behind, new Set(updated), { asked, readyUpdated, waiting: new Set(picked) }));
    }
    return ran;
  }

  private async email(o: NightOwner, behind: BehindPod[], started: Set<string>, opts: SummaryOpts = {}): Promise<void> {
    const summary = nightSummary(behind, started, opts);
    if (!o.email || !summary) return;
    await this.deps
      .sendEmail(o.email, summary.subject, {
        name: (o.name ?? "").trim().split(/\s+/)[0] || null, // "Hi Vels", not the full name
        heading: summary.subject,
        paragraphs: summary.paragraphs,
        button: { label: "Open your pods", url: `${this.deps.appUrl}/dashboard` },
        footer: "Night updates are on for your account. You can turn them off in Settings.",
      })
      .catch(() => undefined);
  }
}
