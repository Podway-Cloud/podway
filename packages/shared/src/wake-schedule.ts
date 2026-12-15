/**
 * Wake schedule + unanswered-question handling for "Agentic behavior" (owner, 2026-12-03).
 *
 * Shared by the dashboard (dialog, summary, worked example) and the pod-agent (autopilot.ts decides
 * every 30 s whether to send "next?"), so the example the owner reads IS the rule the pod follows.
 *
 *  steps     minutes. steps[0] = idle before the first "next?"; steps[i] = wait after wake i before the
 *            next. Your next message starts again from steps[0].
 *  afterLast "repeat" keeps waiting steps[last] between wakes; "stop" stops until you write.
 *  days      0=Sun … 6=Sat on which "next?" may be sent (local to `tz`).
 *  quiet     local "HH:MM" window with no "next?" (may cross midnight). A wake that falls due inside
 *            quiet hours or on a day off is sent at the next allowed minute instead.
 *
 * Absent from the pod spec = the pre-2026-12 behaviour, which DEFAULT_SCHEDULE reproduces exactly
 * (idle 20 min, then 20, 40, 80, 160 min, then every 4 h; every day; no quiet hours).
 */

export interface WakeSchedule {
  steps: number[];
  afterLast: "repeat" | "stop";
  days: number[];
  quiet: { from: string; to: string } | null;
  tz: string;
}

export type QuestionsMode = "wait" | "asks" | "pick";
export interface QuestionsSetting {
  /** wait = leave it for the owner; asks = move to the asks list; pick = pick "(Recommended)", else asks. */
  mode: QuestionsMode;
  pickAfterMin: number;
  asksAfterMin: number;
}

const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6];

export const DEFAULT_SCHEDULE: WakeSchedule = { steps: [20, 20, 40, 80, 160, 240], afterLast: "repeat", days: ALL_DAYS, quiet: null, tz: "UTC" };
export const DEFAULT_QUESTIONS: QuestionsSetting = { mode: "wait", pickAfterMin: 10, asksAfterMin: 20 };

/** Quick picks on the schedule screen. Steady is today's default, unchanged. */
export const WAKE_PRESETS: { id: string; label: string; blurb: string; schedule: Omit<WakeSchedule, "tz"> }[] = [
  {
    id: "steady",
    label: "Steady",
    blurb: "Every day, around the clock. Waits longer each time, then every 4 h.",
    schedule: { steps: [20, 20, 40, 80, 160, 240], afterLast: "repeat", days: ALL_DAYS, quiet: null },
  },
  {
    id: "gentle",
    label: "Gentle",
    blurb: "Every day, not at night. Three nudges (1 h, 2 h, 4 h), then waits for you.",
    schedule: { steps: [60, 120, 240], afterLast: "stop", days: ALL_DAYS, quiet: { from: "22:00", to: "08:00" } },
  },
  {
    id: "weekdays",
    label: "Weekdays",
    blurb: "Mon–Fri, not at night. 20 min, 1 h, then every 4 h.",
    schedule: { steps: [20, 60, 240], afterLast: "repeat", days: [1, 2, 3, 4, 5], quiet: { from: "22:00", to: "08:00" } },
  },
];

export const STEP_CHOICES = [5, 10, 15, 20, 30, 40, 60, 80, 120, 160, 180, 240, 360, 480, 720, 1440];
export const QUESTION_DELAYS = [5, 10, 15, 20, 30, 60, 120];
export const MAX_STEPS = 8;

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

function validTz(tz: unknown): tz is string {
  if (typeof tz !== "string" || !tz || tz.length > 64) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

const clampMin = (n: unknown, fallback: number) =>
  typeof n === "number" && Number.isFinite(n) ? Math.min(1440, Math.max(1, Math.round(n))) : fallback;

/** Parse untrusted input (form, DB, pod spec). Absent/garbage → undefined, so callers keep the legacy path. */
export function normalizeSchedule(x: unknown): WakeSchedule | undefined {
  if (!x || typeof x !== "object") return undefined;
  const o = x as Record<string, unknown>;
  const steps = Array.isArray(o.steps) ? o.steps.slice(0, MAX_STEPS).map((n) => clampMin(n, 20)) : [];
  if (!steps.length) return undefined;
  const days = Array.isArray(o.days)
    ? [...new Set(o.days.filter((d): d is number => Number.isInteger(d) && d >= 0 && d <= 6))].sort()
    : ALL_DAYS;
  const q = o.quiet as { from?: unknown; to?: unknown } | null | undefined;
  const quiet =
    q && typeof q.from === "string" && typeof q.to === "string" && HHMM.test(q.from) && HHMM.test(q.to) && q.from !== q.to
      ? { from: q.from, to: q.to }
      : null;
  return { steps, afterLast: o.afterLast === "stop" ? "stop" : "repeat", days, quiet, tz: validTz(o.tz) ? o.tz : "UTC" };
}

export function normalizeQuestions(x: unknown): QuestionsSetting | undefined {
  if (!x || typeof x !== "object") return undefined;
  const o = x as Record<string, unknown>;
  if (o.mode !== "wait" && o.mode !== "asks" && o.mode !== "pick") return undefined;
  return { mode: o.mode, pickAfterMin: clampMin(o.pickAfterMin, 10), asksAfterMin: clampMin(o.asksAfterMin, 20) };
}

/** What the dialog shows for a pod that has never saved the new setting (old flags → the closest mode). */
export function questionsFromLegacy(l: { wake: boolean; autopick: boolean }): QuestionsSetting {
  return { ...DEFAULT_QUESTIONS, mode: l.autopick ? "pick" : l.wake ? "asks" : "wait" };
}

// ---------------------------------------------------------------- time math

const fmtCache = new Map<string, Intl.DateTimeFormat>();
function localParts(ms: number, tz: string): { dow: number; min: number } {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
    fmtCache.set(tz, f);
  }
  const p = Object.fromEntries(f.formatToParts(ms).map((x) => [x.type, x.value]));
  return { dow: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(p.weekday!), min: Number(p.hour) * 60 + Number(p.minute) };
}
const toMin = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

/** Why "next?" may not be sent at `ms`, or null when it may. */
export function blockedAt(s: WakeSchedule, ms: number): "day off" | "quiet hours" | null {
  const { dow, min } = localParts(ms, s.tz);
  if (!s.days.includes(dow)) return "day off";
  if (s.quiet) {
    const a = toMin(s.quiet.from), b = toMin(s.quiet.to);
    if (a < b ? min >= a && min < b : min >= a || min < b) return "quiet hours";
  }
  return null;
}

/** Minutes to wait before wake number `n` (0-based, counted since the owner last wrote); null = stopped. */
export function waitBeforeWake(s: WakeSchedule, n: number): number | null {
  if (n < s.steps.length) return s.steps[n]!;
  return s.afterLast === "repeat" ? s.steps[s.steps.length - 1]! : null;
}

/** First minute ≥ ms at which "next?" may be sent (within 8 days; null = never, e.g. no days). */
export function nextAllowed(s: WakeSchedule, ms: number): number | null {
  const start = Math.ceil(ms / 60_000) * 60_000;
  for (let t = start; t < start + 8 * 1440 * 60_000; t += 60_000) if (!blockedAt(s, t)) return t;
  return null;
}

/** The wakes an owner-silent, otherwise idle pod gets from `idleFrom`: when each fell due and when it was sent. */
export function simulateWakes(s: WakeSchedule, idleFrom: number, count = 4): { due: number; at: number }[] {
  const out: { due: number; at: number }[] = [];
  let last = idleFrom;
  for (let n = 0; n < count; n++) {
    const wait = waitBeforeWake(s, n);
    if (wait === null) break;
    const due = last + wait * 60_000;
    const at = nextAllowed(s, due);
    if (at === null) break;
    out.push({ due, at });
    last = at;
  }
  return out;
}

// ---------------------------------------------------------------- words

export const DAY_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export function formatDuration(min: number): string {
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60), m = min % 60;
  return m ? `${h} h ${m} min` : `${h} h`;
}

export function formatDays(days: number[]): string {
  if (days.length === 7) return "Every day";
  if (!days.length) return "No days";
  const key = days.join(",");
  if (key === "1,2,3,4,5") return "Mon–Fri";
  if (key === "0,6") return "Sat–Sun";
  // Monday-first order reads naturally.
  return [...days].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7)).map((d) => DAY_SHORT[d]).join(", ");
}

/** The two summary lines under "Wake to work", e.g. ["Mon–Fri · not 22:00–08:00", "20 min → 1 h → 4 h, then every 4 h"]. */
export function summarizeSchedule(s: WakeSchedule): [string, string] {
  const when = formatDays(s.days) + (s.quiet ? ` · not ${s.quiet.from}–${s.quiet.to}` : "");
  const last = s.steps[s.steps.length - 1]!;
  const tail = s.afterLast === "repeat" ? `, then every ${formatDuration(last)}` : ", then waits for you";
  return [when, s.steps.map(formatDuration).join(" → ") + tail];
}

function clock(ms: number, tz: string): string {
  const { dow, min } = localParts(ms, tz);
  return `${DAY_SHORT[dow]} ${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;
}

/** Friday 18:00 in `tz`, at or after `now` (15-min scan: every real UTC offset is a multiple of 15 min). */
export function nextFriday18(tz: string, now: number): number {
  const q = 15 * 60_000;
  for (let t = Math.ceil(now / q) * q; t < now + 8 * 1440 * 60_000; t += q) {
    const p = localParts(t, tz);
    if (p.dow === 5 && p.min === 18 * 60) return t;
  }
  return now;
}

/** The worked example on the schedule screen, computed from the same rule the pod runs. */
export function describeExample(s: WakeSchedule, now = Date.now()): { title: string; body: string } {
  const start = nextFriday18(s.tz, now);
  const wakes = simulateWakes(s, start, 4);
  const parts = wakes.map((w) => {
    const why = w.at !== w.due ? blockedAt(s, w.due) : null;
    return why ? `${clock(w.at, s.tz)} (${clock(w.due, s.tz)} is ${why === "day off" ? "a day off" : "in quiet hours"})` : clock(w.at, s.tz);
  });
  let body = wakes.length ? `“next?” at ${parts.join(", ")}` : "No “next?” is ever sent: pick at least one day.";
  if (wakes.length && wakes.length < 4) body += ", then it waits for your next message";
  return { title: `Example: idle from ${clock(start, s.tz)}`, body: body + "." };
}
