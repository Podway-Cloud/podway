import { execFile } from "node:child_process";
import { appendFileSync, chownSync, existsSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createLogger, type Logger } from "@podway/shared/log";
import { sessionStateFromDisk, agentWindowTarget, agentPaneRef } from "./signals.js";
import { devShell } from "./startup-supervisor.js";
import { mkdirOwned } from "./owned-fs.js";
import { claudeBin } from "./boot.js";
import type { UpdateHold } from "./update-holds.js";

/**
 * In-pod scheduler for the operations-bot playbook (morning-ops-robot).
 *
 * The bot runs multiple named JOBS (a morning brief, a watch, a routine), each on
 * its own schedule — daily times OR a repeating interval. In the 24/7 model a
 * "run" is a turn INJECTED into the live agent session (not a headless `claude -p`
 * — that would spawn competing `--continue` transcripts in ~/work), gated on the
 * agent being idle. Reuses the greeter's type-then-Enter path.
 *
 * Run lifecycle is tracked in an append-only event log (ops-runs.jsonl): the
 * scheduler appends `started`; the agent appends `succeeded`/`failed` (via the
 * dashboard's /api/runs) once the routine finishes. A DEAD-MAN check surfaces a
 * run that started but never reported back — because a job that silently dies is
 * worse than one that fails loudly. (The EXTERNAL dead-man — a whole pod dying —
 * is a platform concern; a pod can't alert about its own death.)
 *
 * All durable state is on the persistent volume (~/.podway, outside the git tree): the user-owned
 * jobs config, our scheduling bookkeeping, and the run log.
 */

const DEFAULT_INTERVAL_MS = 30_000;
/** A run that started but hasn't reported a terminal event in this long is
 * presumed stalled (dead-man). Generous — real routines can be slow. */
const DEFAULT_STALL_GRACE_MS = 30 * 60_000;
/** A due job deferred this long ONLY because the agent is busy is typed in anyway: Claude queues it as
 * the next message. A pod that never goes idle (a turn waiting on background agents) starved every
 * job for 19 h (podway GTM, 2026-10-13). Never applies while the agent waits on the owner. */
const BUSY_FORCE_MS = 30 * 60_000;

export type JobMode = "brief" | "watch" | "routine";
/** What a run IS (schedule-job-kinds): `exec` = a shell command pod-agent runs itself (no AI, no chat);
 * `agent` = a headless agent run with a prompt file (no chat); `chat` = a turn typed into the main
 * session (the original, and the default for jobs without a kind). */
export type JobKind = "exec" | "agent" | "chat";
/** Background runs (exec/agent) never wait for the main session. Defaults: script 10 min, agent 30 min. */
const EXEC_TIMEOUT_MS = 10 * 60_000;
const AGENT_TIMEOUT_MS = 30 * 60_000;
const AGENT_PREAMBLE =
  "You are a scheduled background job on this pod, not the main session. Only read, or write under your " +
  "own ~/ops folder; changes to code or the database belong in a chat job. Do the task below, then end with " +
  "ONE summary line for the owner; write exactly OK as the last line if nothing needs the owner.\n\n";

export interface JobSchedule {
  /** OR one moment (ISO timestamp): the job fires once, then is removed from the jobs file. */
  at?: string;
  /** Daily local times ("HH:MM"). */
  times?: string[];
  /** OR a repeating interval in minutes (watch jobs). */
  everyMinutes?: number;
  /** IANA timezone for `times` (defaults UTC). */
  timezone?: string;
  /** Restrict `times` to these weekdays (0=Sun..6=Sat, in `timezone`). Absent = every
   * day. Lets a daily-time job be weekly (e.g. `[1]` = Mondays only). */
  days?: number[];
}

export interface OpsJob {
  id: string;
  name: string;
  /** A human title for the chat line ("⏰ <title> — podway job start"). Optional: jobTitle() derives one. */
  title?: string;
  mode: JobMode;
  schedule: JobSchedule;
  enabled: boolean;
  /** Free-text description of what to do when the job runs. Carried verbatim into the
   * injected turn so a generic pod's agent knows the task without a dashboard. Optional
   * for back-compat (the operations-bot playbook keeps its behavior via its rules). */
  instructions?: string;
  kind?: JobKind;
  /** exec jobs: the shell command (run with `bash -lc` as the pod user, cwd ~/work or ~). */
  exec?: string;
  /** agent jobs: the prompt file (absolute or ~-relative). */
  promptFile?: string;
}

interface JobsConfig {
  jobs: OpsJob[];
}

/** Per-job scheduling bookkeeping + which stalls we've already alerted (so a
 * dead-man fires once, not every tick). Separate from the user's jobs config. */
interface SchedulerState {
  jobs: Record<string, { ranDates?: Record<string, string[]>; lastRunAt?: string }>;
  stallAlerted?: string[];
  /** When the current run of busy-only deferrals began (ISO). Cleared when a job fires. */
  busySince?: string;
  /** When a due job was first held back, for ANY reason (busy, a question open). Cleared when a job
   * fires or nothing is due. /healthz reports its age as `jobsOverdueMs` (fleet health alerts). */
  deferredSince?: string;
  /** The ONE owner-facing line for the current hold ("Morning brief is waiting: Claude has an open question").
   * /healthz turns it into the `job-held` issue after JOB_HELD_MS (podway ops, 2026-12-02: a morning brief sat
   * 3 h behind an AskUserQuestion with only a "jobs overdue" ping to ops and nothing that named it). */
  deferredWhy?: string;
}

/** Why a chat job can't be typed in, in the owner's words. Status/waitingFor are Claude's own session state. */
function heldReason(s: { status?: string; waitingFor?: string }): string {
  if (s.waitingFor === "input needed") return "Claude has an open question";
  if (s.waitingFor) return `Claude is waiting on you (${s.waitingFor})`;
  if (s.status === "waiting") return "Claude is waiting on you";
  return "Claude is busy with another task";
}

interface RunEvent {
  runId: string;
  jobId: string;
  jobName?: string;
  /** chat runs: the title the chat line showed (one-shot jobs are gone from the jobs file by then). */
  jobTitle?: string;
  /** `attention` = an exec job exited ATTENTION_EXIT: it ran fine and has news for the agent (not a failure). */
  event: "started" | "succeeded" | "failed" | "attention";
  at: string;
  summary?: string;
  kind?: JobKind;
  /** started events: minutes after the scheduled slot (the lateness `podway schedule list` shows). */
  lateMin?: number;
  /** terminal events of background runs: the run's log file. */
  log?: string;
}

export interface SchedulerOptions {
  /** tmux session to inject the run turn into (the pod's main session). */
  sessionName: string;
  /** User-authored jobs (JSON: JobsConfig). */
  jobsPath: string;
  /** Our scheduling bookkeeping (JSON: SchedulerState). */
  statePath: string;
  /** Append-only run event log (JSONL: RunEvent). */
  runsLogPath: string;
  uid?: number;
  gid?: number;
  logger?: Logger;
  intervalMs?: number;
  stallGraceMs?: number;
  /** Epoch ms of the current pod boot. A run that started before this was interrupted by
   * a restart, not stalled — so it must not trip the dead-man. Defaults to the real boot
   * time from os.uptime(); injectable for tests. */
  bootTimeMs?: number;
  // --- injection points (tests) ---
  now?: () => Date;
  inject?: (text: string) => Promise<boolean>;
  status?: () => { status?: string; waitingFor?: string } | Promise<{ status?: string; waitingFor?: string }>;
  /** Is the main session's agent signed in? Chat jobs PARK while it is not (no agent can take the turn, so
   * they are "waiting for an agent", not overdue). Defaults to true. */
  agentSignedIn?: () => boolean;
  /** Is there an agent at all? false = nobody connected one and its window is a plain shell: agent and chat
   * jobs park, notices wait, nothing is typed. An EXPIRED login still counts. Defaults to true. */
  agentConnected?: () => boolean;
  /** Build the turn that starts a job run (override in tests). */
  runTrigger?: (job: OpsJob, runId: string) => string;
  /** Build the turn that flags a stalled run. */
  stallTrigger?: (run: { jobId: string; runId: string; startedAt: string }) => string;
  /** Generate a run id (override in tests for determinism). */
  makeRunId?: (jobId: string) => string;
  /** The pod user's home (cwd + log root for background runs). Defaults to the parent of jobsPath's dir. */
  home?: string;
  /** Shell that runs a headless agent reading its prompt from stdin (boot.ts headlessCommandForAgent). */
  agentCommand?: () => string;
  /** Run one exec/agent job to completion (override in tests). */
  runBackground?: (job: OpsJob, runId: string) => Promise<BackgroundResult>;
}

export interface BackgroundResult {
  ok: boolean;
  /** exec: the output tail on failure, the first output line on ATTENTION_EXIT; agent: the last line of its answer. */
  summary: string;
  /** The process exit code, when it exited non-zero on its own. */
  code?: number;
  log?: string;
}

/** Per-scheduler in-memory state (keyed by statePath): runs in flight + one-line notices for the agent.
 * ponytail: notices are in memory — a pod-agent restart drops an undelivered one (the run log keeps it). */
type InFlight = Map<string, UpdateHold>; // jobId → the update hold this run holds (update-hold)
/** A queued notice. ONE per job: a newer notice for the same job replaces the text and keeps `at` (when the
 * first one was queued). A question box held the session 12 h and ~40 stale fail/works-again lines then
 * dripped in one per turn (crypto sail club, 2026-11-30). `failed` = the latest one is a failure. */
type Notice = { job?: string; text: string; at: number; n: number; failed: boolean; attention?: boolean };
/** `failing`: jobId → the (digit-normalised) error that opened the current failing streak. */
const live = new Map<string, { inFlight: InFlight; agentBusy: boolean; notices: Notice[]; failing: Map<string, string>; compactedAt?: number }>();
function liveFor(statePath: string) {
  let l = live.get(statePath);
  if (!l) live.set(statePath, (l = { inFlight: new Map(), agentBusy: false, notices: [], failing: new Map() }));
  return l;
}
function queueNotice(l: ReturnType<typeof liveFor>, n: Omit<Notice, "n">): void {
  // Attention notices coalesce only with attention notices: a 🔔 must never overwrite a held failure (or vice versa).
  const q = n.job ? l.notices.find((x) => x.job === n.job && !x.attention === !n.attention) : undefined;
  if (q) Object.assign(q, { text: n.text, failed: n.failed, n: q.n + 1 });
  else l.notices.push({ ...n, n: 1 });
}
/** A notice held past this is typed with when it happened — a late line must not read as news. */
const HELD_NOTE_MS = 5 * 60_000;
function noticeText(q: Notice, nowMs: number): string {
  const held = nowMs - q.at;
  if (held < HELD_NOTE_MS && q.n === 1) return q.text;
  const age = held < 90 * 60_000 ? `${Math.round(held / 60_000)} min` : `${Math.round(held / 3_600_000)} h`;
  const more = q.n > 1 ? `; latest of ${q.n} updates` : "";
  return `${q.text} [held ${age}, since ${new Date(q.at).toISOString().slice(11, 16)}Z${more} — the session was busy or waiting on you]`;
}

/** One-time re-audit (owner, 2026-10-14): a pod whose jobs predate job kinds gets ONE nudge to move them.
 * One line — the notice is typed into the session, and a newline would submit it half-typed. */
export const REAUDIT_NOTICE =
  "[podway] Scheduled jobs now come in three kinds — please re-audit yours once: run `podway schedule list`; " +
  "move jobs that need no judgement (a curl, a script, a check) to `--exec`; move AI jobs that don't need this chat " +
  "to `--prompt-file` (instructions in a file, they run in the background and post one line); fold hand-written " +
  "`podway startup` loops that only keep time into `--exec` jobs; keep `--do` only for jobs that need this " +
  "conversation. Recreate each job with `podway schedule add …`, then `podway schedule remove` the old one. Do not " +
  "change what a job does, and nothing that writes code or the database. When done, tell the owner in one short " +
  "list what you moved and why.";
const REAUDIT_MARKER = "jobs-reaudit-v1";
const reauditMarker = (statePath: string) => path.join(path.dirname(statePath), REAUDIT_MARKER);
function markReaudited(opts: { statePath: string; uid?: number; gid?: number }): void {
  try {
    writeFileSync(reauditMarker(opts.statePath), `${new Date().toISOString()}\n`);
    chownBestEffort(reauditMarker(opts.statePath), opts.uid, opts.gid);
  } catch {
    /* best-effort: the worst case is one more nudge after a restart */
  }
}

function kindOf(job: OpsJob): JobKind {
  return job.kind ?? "chat";
}

/** Minutes after the scheduled slot this run starts (same-day slots; interval = since it fell due). */
export function lateMinutes(job: OpsJob, markTime: string | undefined, lastRunAt: string | undefined, now: Date): number {
  let ms = 0;
  if (job.schedule?.at) ms = now.getTime() - Date.parse(job.schedule.at);
  else if (markTime) {
    const [h, m] = localParts(now, job.schedule.timezone).hhmm.split(":").map(Number);
    const [sh, sm] = markTime.split(":").map(Number);
    ms = ((h * 60 + m) - (sh * 60 + sm)) * 60_000;
  } else if (lastRunAt && job.schedule?.everyMinutes) {
    ms = now.getTime() - Date.parse(lastRunAt) - job.schedule.everyMinutes * 60_000;
  }
  return Math.max(0, Math.round(ms / 60_000));
}

/** An exec job that exits with this (EX_TEMPFAIL) has news for the agent: a 🔔 notice, never a failure. Watchers
 * could only wake the agent by failing, so every normal event read "Script X failed" (bug e08a3f08, 2026-12-10). */
export const ATTENTION_EXIT = 75;
const isAttention = (job: OpsJob, r: BackgroundResult) => kindOf(job) === "exec" && r.code === ATTENTION_EXIT;

/** The one line a finished background run sends the main session, or null when there is nothing to say. */
export function noticeFor(job: OpsJob, r: BackgroundResult): string | null {
  const flat = (t: string, n: number) => t.replace(/\s+/g, " ").trim().slice(0, n);
  const log = r.log ? ` Log: ${r.log}` : "";
  if (isAttention(job, r)) {
    const first = r.summary.split("\n").find((x) => x.trim()) ?? "";
    return `🔔 ${job.name}: ${flat(first, 200) || "needs attention"}${log}`;
  }
  if (kindOf(job) === "exec") return r.ok ? null : `[podway job] Script "${job.name}" failed: ${flat(r.summary, 200)}.${log}`;
  if (r.ok && r.summary.trim() === "OK") return null;
  return `[podway job] "${job.name}"${r.ok ? "" : " failed"}: ${flat(r.summary, 300)}${log}`;
}

// The scheduler injects these as raw text into the agent's prompt (tmux), so they can't get the
// Claude client's own envelope styling — but a clean, tagged block reads far better than the old
// run-on paragraph. Keep the load-bearing tokens (job name, runId, the `podway schedule done`
// commands, "Dead-man") — the dashboard/tests and the agent both key on them.
// ONE line (schedule-job-kinds): the 40-line pasted block filled owners' chats (ogo.co.il, 2026-10-14). The
// instructions are copied to the run's own file when it fires — a one-shot job is gone from the jobs file
// by the time the agent reads them (test:1, 2026-10-14).
function chatRunFile(job: OpsJob, runId: string): string {
  return `.podway/jobs/runs/${job.id}/${runId}.md`;
}
/** A readable job title: the owner's --title, else the name ("agreements-daily" → "Agreements daily"), else
 * (a machine name like "reply-0c8d15") the first words of the --do text. Shell-safe: the line is typed. */
export function jobTitle(job: OpsJob): string {
  const clean = (t: string) => t.replace(/[`$"'\\\n\r\t]/g, " ").replace(/\s+/g, " ").trim();
  if (job.title && clean(job.title)) return clean(job.title);
  const words = clean(job.name.replace(/[-_]+/g, " "));
  const machine = !words || /\b(?=[a-z]*\d)[0-9a-f]{5,}\b/i.test(words) || /\b\d{6,}\b/.test(words);
  const text = machine && job.instructions ? clean(job.instructions).split(" ").slice(0, 6).join(" ") : words || job.id;
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** The ONE short line typed into the chat for a --do job (owner, 2026-11-12: the old line with the run id,
 * a file path and two commands read as noise). Everything the agent needs comes from `podway job start`. */
export function jobLine(job: OpsJob): string {
  const tail = " — podway job start";
  const max = 70 - 2 - tail.length; // "⏰ " + title + tail ≤ 70
  let t = jobTitle(job);
  if (t.length > max) t = `${t.slice(0, max - 1).trimEnd()}…`;
  return `⏰ ${t}${tail}`;
}

function defaultRunTrigger(job: OpsJob, _runId: string): string {
  return jobLine(job);
}

function defaultStallTrigger(run: { jobId: string; runId: string; startedAt: string }): string {
  return (
    `<podway-scheduled-job-stalled job="${run.jobId}" run="${run.runId}" started="${run.startedAt}">\n` +
    `Dead-man: this run started but never reported back.\n` +
    `If it already finished, just close it:   podway schedule done ${run.runId}\n` +
    `If it's stuck, finish or abandon it, then: podway schedule done ${run.runId} fail\n` +
    `Then report the failure per your environment's scheduled-run rules.\n` +
    `</podway-scheduled-job-stalled>`
  );
}

/** Local "YYYY-MM-DD" and "HH:MM" for a moment in an IANA timezone. Falls back to
 * UTC on an invalid zone (never throw the scheduler down over a typo). */
export function localParts(
  now: Date,
  timezone?: string,
): { date: string; hhmm: string; weekday: number } {
  const tz = timezone || "UTC";
  const fmt = (opts: Intl.DateTimeFormatOptions): string => {
    try {
      return new Intl.DateTimeFormat("en-CA", { timeZone: tz, ...opts }).format(now);
    } catch {
      return new Intl.DateTimeFormat("en-CA", { timeZone: "UTC", ...opts }).format(now);
    }
  };
  const date = fmt({ year: "numeric", month: "2-digit", day: "2-digit" });
  const hhmm = fmt({ hour: "2-digit", minute: "2-digit", hour12: false }).replace(/^24:/, "00:");
  // Weekday (0=Sun..6=Sat) of the LOCAL calendar date: getUTCDay of that date at UTC
  // midnight is stable regardless of time-of-day, so it needs no locale-name mapping.
  const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
  return { date, hhmm, weekday };
}

function isTime(t: string): boolean {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(t);
}

function readJson<T>(file: string, fallback: T): T {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as T;
  } catch {
    return fallback;
  }
}

function writeJson(file: string, value: unknown, uid?: number, gid?: number): void {
  mkdirOwned(path.dirname(file), uid, gid);
  writeFileSync(file, JSON.stringify(value, null, 2));
  chownBestEffort(file, uid, gid);
}

function chownBestEffort(file: string, uid?: number, gid?: number): void {
  if (uid === undefined) return;
  try {
    chownSync(file, uid, gid ?? uid);
  } catch {
    /* best-effort */
  }
}

function readRunEvents(file: string): RunEvent[] {
  try {
    return readFileSync(file, "utf8")
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((l) => {
        try {
          return JSON.parse(l) as RunEvent;
        } catch {
          return null;
        }
      })
      .filter((e): e is RunEvent => e !== null);
  } catch {
    return [];
  }
}

/** The run log keeps the last RUNS_PER_JOB runs of each job. Every-minute `--exec` jobs grew it to 21.5 MB /
 * 90k lines in three weeks and `podway job start` hung on it (crypto sail club, 2026-11-17). */
export const RUNS_PER_JOB = 20;
const COMPACT_OVER_BYTES = 1024 * 1024;
const COMPACT_EVERY_MS = 3_600_000;

/**
 * Rewrite the run log with only the last `keepPerJob` runs of each job (all events of a kept run, in order),
 * atomically (temp file + rename). The newest run of every job is always kept, so `podway schedule list`
 * never loses a job's last run. Returns false when there is nothing to read.
 */
export function compactRunLog(file: string, uid?: number, gid?: number, keepPerJob = RUNS_PER_JOB): boolean {
  let buf: Buffer;
  try {
    buf = readFileSync(file);
  } catch {
    return false;
  }
  const end = buf.lastIndexOf(10) + 1; // a half-written last line is carried over below, not parsed
  const lines = buf.subarray(0, end).toString("utf8").split("\n").filter(Boolean);
  const events = lines.map((l) => {
    try {
      return JSON.parse(l) as RunEvent;
    } catch {
      return null;
    }
  });
  const runsByJob = new Map<string, string[]>();
  for (const e of events) {
    if (e?.event !== "started") continue;
    const runs = runsByJob.get(e.jobId) ?? [];
    runs.push(e.runId);
    runsByJob.set(e.jobId, runs);
  }
  const keep = new Set([...runsByJob.values()].flatMap((r) => r.slice(-keepPerJob)));
  const tmp = `${file}.compact-${process.pid}`;
  writeFileSync(tmp, lines.filter((_, i) => keep.has(events[i]?.runId ?? "")).map((l) => l + "\n").join(""));
  // ponytail: an append landing between this re-read and the rename is lost (microseconds; the CLI's
  // `podway job done` is the only other writer). A shared flock closes it if that ever shows up.
  try {
    const tail = readFileSync(file).subarray(end);
    if (tail.length > 0) appendFileSync(tmp, tail);
  } catch {
    /* the file vanished: the compacted copy still stands */
  }
  chownBestEffort(tmp, uid, gid);
  renameSync(tmp, file);
  return true;
}

/** Compact the run log once it passes 1 MB, at most hourly (the first tick after an update fixes a huge one). */
function maybeCompactRunLog(opts: SchedulerOptions, l: { compactedAt?: number }, nowMs: number, log: Logger): void {
  if (l.compactedAt !== undefined && nowMs - l.compactedAt < COMPACT_EVERY_MS) return;
  try {
    if (statSync(opts.runsLogPath).size <= COMPACT_OVER_BYTES) return;
    l.compactedAt = nowMs;
    const before = statSync(opts.runsLogPath).size;
    compactRunLog(opts.runsLogPath, opts.uid, opts.gid);
    log.info("ops_runs_compacted", { before, after: statSync(opts.runsLogPath).size });
  } catch {
    /* no log yet, or unreadable: the scheduler runs on */
  }
}

/** Reduce the event log to per-run state (last write wins for the terminal event). */
export function reduceRuns(events: RunEvent[]): Map<string, { jobId: string; startedAt?: string; terminal?: boolean; kind?: JobKind }> {
  const runs = new Map<string, { jobId: string; startedAt?: string; terminal?: boolean; kind?: JobKind }>();
  for (const e of events) {
    const cur = runs.get(e.runId) ?? { jobId: e.jobId };
    if (e.event === "started") {
      cur.startedAt = e.at;
      cur.kind = e.kind;
    }
    else cur.terminal = true;
    runs.set(e.runId, cur);
  }
  return runs;
}

/** Jobs due to run now, given the schedule + what's already run. */
export function dueJobs(
  jobs: OpsJob[],
  state: SchedulerState,
  now: Date,
): Array<{ job: OpsJob; markTime?: string }> {
  const out: Array<{ job: OpsJob; markTime?: string }> = [];
  for (const job of jobs) {
    if (!job.enabled) continue;
    const js = state.jobs[job.id] ?? {};
    const { at, times, everyMinutes, timezone, days } = job.schedule ?? {};
    if (typeof at === "string") {
      if (!js.lastRunAt && now.getTime() >= Date.parse(at)) out.push({ job });
    } else if (Array.isArray(times) && times.length > 0) {
      const { date, hhmm, weekday } = localParts(now, timezone);
      // Weekday restriction (absent = every day): skip on days not listed.
      if (Array.isArray(days) && days.length > 0 && !days.includes(weekday)) continue;
      const ranToday = new Set(js.ranDates?.[date] ?? []);
      const due = times.filter(isTime).filter((t) => t <= hhmm && !ranToday.has(t)).sort();
      if (due.length > 0) out.push({ job, markTime: due[0] });
    } else if (typeof everyMinutes === "number" && everyMinutes > 0) {
      const last = js.lastRunAt ? Date.parse(js.lastRunAt) : NaN;
      if (Number.isNaN(last) || now.getTime() - last >= everyMinutes * 60_000) out.push({ job });
    }
  }
  return out;
}

/** Record that a job just ran (per-day time, or interval timestamp). */
function markRan(state: SchedulerState, job: OpsJob, markTime: string | undefined, now: Date): void {
  const js = state.jobs[job.id] ?? {};
  if (markTime) {
    const { date } = localParts(now, job.schedule.timezone);
    const ranDates = js.ranDates ?? {};
    ranDates[date] = [...new Set([...(ranDates[date] ?? []), markTime])];
    js.ranDates = ranDates;
  } else {
    js.lastRunAt = now.toISOString();
  }
  state.jobs[job.id] = js;
}

export type TickResult =
  | { fired: false; reason: "no-config" | "no-jobs" | "none-due" | "deferred" | "parked" }
  | { fired: true; kind: "run"; jobId: string; runId: string }
  | { fired: true; kind: "stall"; runId: string }
  | { fired: true; kind: "notice" };

/**
 * One scheduler check. Fires at most one turn per tick (a job run, or — if none is
 * due — a dead-man stall alert), keeping the transcript clean. Pure w.r.t. its
 * injected now/inject/status; all durable state is on disk.
 */
export async function runSchedulerTick(opts: SchedulerOptions): Promise<TickResult> {
  const log = opts.logger ?? createLogger("pod-agent");
  const now = opts.now ?? (() => new Date());
  const inject = opts.inject ?? defaultInject(opts.sessionName, opts.uid, opts.gid);
  // Only the Claude in the window jobs are typed into: another window's dialog (a leftover sign-in) is not ours.
  const status =
    opts.status ?? (async () => sessionStateFromDisk(Date.now(), await agentPaneRef(opts.sessionName, { uid: opts.uid, gid: opts.gid })));
  const runTrigger = opts.runTrigger ?? defaultRunTrigger;
  const stallTrigger = opts.stallTrigger ?? defaultStallTrigger;
  const graceMs = opts.stallGraceMs ?? DEFAULT_STALL_GRACE_MS;
  const makeRunId = opts.makeRunId ?? ((jobId: string) => `${jobId}-${now().getTime()}`);

  const cfg = existsSync(opts.jobsPath) ? readJson<JobsConfig>(opts.jobsPath, { jobs: [] }) : { jobs: [] };
  const jobs = Array.isArray(cfg.jobs) ? cfg.jobs : [];
  const l = liveFor(opts.statePath);
  maybeCompactRunLog(opts, l, now().getTime(), log);
  // Re-audit once: a pod with chat jobs from before job kinds gets the nudge; a pod without any is marked
  // done, so a job it adds later (with the new rules in front of it) never triggers it.
  if (!existsSync(reauditMarker(opts.statePath)) && !l.notices.some((q) => q.text === REAUDIT_NOTICE)) {
    if (jobs.some((j) => kindOf(j) === "chat")) queueNotice(l, { text: REAUDIT_NOTICE, at: now().getTime(), failed: false });
    else markReaudited(opts);
  }
  if (!existsSync(opts.jobsPath)) return { fired: false, reason: "no-config" };
  if (jobs.length === 0 && l.notices.length === 0) return { fired: false, reason: "no-jobs" };

  const state = readJson<SchedulerState>(opts.statePath, { jobs: {} });
  // A daily slot that passed BEFORE the job existed is not "missed": without this, a job added at
  // 19:41 with --at 00:50 fired at once (2026-09-27). Seed a never-seen job's already-passed slots
  // for today as ran. Catch-up after a restart is unaffected — that job already has state.
  let seeded = false;
  for (const job of jobs) {
    const times = job.schedule?.times;
    if (state.jobs[job.id] || !Array.isArray(times) || times.length === 0) continue;
    const { date, hhmm } = localParts(now(), job.schedule.timezone);
    state.jobs[job.id] = { ranDates: { [date]: times.filter(isTime).filter((t) => t < hhmm) } };
    seeded = true;
  }
  if (seeded) writeJson(opts.statePath, state, opts.uid, opts.gid);
  const due = dueJobs(jobs, state, now());
  const runBg = opts.runBackground ?? defaultRunBackground(opts);
  const dropOneShot = (job: OpsJob) => {
    if (typeof job.schedule?.at !== "string") return;
    // One-shot: done after firing. Re-read so a job the CLI added this tick is not lost.
    const latest = readJson<JobsConfig>(opts.jobsPath, { jobs: [] });
    writeJson(opts.jobsPath, { ...latest, jobs: (latest.jobs ?? []).filter((j) => j.id !== job.id) }, opts.uid, opts.gid);
  };

  const hasAgent = opts.agentConnected?.() ?? true;
  // 0) Background jobs (exec/agent) start ON TIME — they never wait for the main session and never use
  //    the busy fallback below. One run per job at a time; one agent run at a time per pod.
  for (const { job, markTime } of due.filter((d) => kindOf(d.job) !== "chat")) {
    const kind = kindOf(job);
    if (l.inFlight.has(job.id) || (kind === "agent" && (l.agentBusy || !hasAgent))) continue;
    const runId = makeRunId(job.id);
    const lateMin = lateMinutes(job, markTime, state.jobs[job.id]?.lastRunAt, now());
    markRan(state, job, markTime, now());
    writeJson(opts.statePath, state, opts.uid, opts.gid);
    dropOneShot(job);
    appendEvent(opts, { runId, jobId: job.id, jobName: job.name, event: "started", at: now().toISOString(), kind, lateMin });
    const startedMs = now().getTime();
    l.inFlight.set(job.id, {
      reason: job.name,
      since: new Date(startedMs).toISOString(),
      until: new Date(startedMs + (kind === "agent" ? AGENT_TIMEOUT_MS : EXEC_TIMEOUT_MS)).toISOString(),
    });
    if (kind === "agent") l.agentBusy = true;
    log.info("ops_run_background", { jobId: job.id, runId, kind, lateMin });
    void runBg(job, runId)
      .catch((e): BackgroundResult => ({ ok: false, summary: String(e) }))
      .then((res) => {
        // A runner that resolves with nothing (a stubbed or crashed runner) is a failed run, never a crash here.
        const r: BackgroundResult = res ?? { ok: false, summary: "no result from the runner" };
        l.inFlight.delete(job.id);
        if (kind === "agent") l.agentBusy = false;
        appendEvent(opts, {
          runId, jobId: job.id, jobName: job.name, at: now().toISOString(),
          event: isAttention(job, r) ? "attention" : r.ok ? "succeeded" : "failed",
          summary: r.summary.slice(0, 500), log: r.log, kind,
        });
        // A script that keeps failing with the same error says so ONCE, then once when it works again — not every
        // run (a failing every-minute check queued a notice per run on test:1, 2026-10-14). A NEW error, or an
        // attention exit, inside a streak is news and always notifies (bug e08a3f08: the streak swallowed events).
        const attention = isAttention(job, r);
        let n = noticeFor(job, r);
        if (kind === "exec") {
          const was = l.failing.get(job.id);
          if (r.ok || attention) l.failing.delete(job.id);
          else {
            const err = r.summary.replace(/\d+/g, "#"); // ponytail: digits only; other churn in the tail still re-alerts
            if (was === err) n = null;
            l.failing.set(job.id, err);
          }
          if (r.ok && was !== undefined) n = `[podway job] Script "${job.name}" works again.`;
        }
        if (n) queueNotice(l, { job: job.id, text: n, at: now().getTime(), failed: !r.ok && !attention, attention });
        log.info("ops_run_background_done", { jobId: job.id, runId, ok: r.ok, notice: Boolean(n) });
      });
  }
  const chatDue = due.filter((d) => kindOf(d.job) === "chat");

  // Only inject when the agent can take a turn. busy/shell = working. ANY waitingFor (or status
  // "waiting") means the CLI is waiting on the OWNER — a question box ("input needed"), a sandbox
  // request, a dialog — and typed keys go to that UI. Matching only /dialog/ let a run be typed into
  // an open AskUserQuestion: the run was lost and its newlines picked the "(Recommended)" options,
  // answering the owner's questions (merges, live-data writes) for them (afisha crawler, 2026-10-06).
  const s = await status();
  const canInject =
    hasAgent &&
    !(s.status === "busy" || s.status === "shell" || s.status === "waiting") &&
    !(typeof s.waitingFor === "string" && s.waitingFor.length > 0);

  // A finished background run's one-line notice, when the agent can take it (never the busy fallback).
  if (l.notices.length > 0 && canInject) {
    const q = l.notices.shift()!;
    const notice = q.text;
    await inject(noticeText(q, now().getTime()));
    if (notice === REAUDIT_NOTICE) markReaudited(opts);
    log.info("ops_notice_sent", { reaudit: notice === REAUDIT_NOTICE });
    return { fired: true, kind: "notice" };
  }

  // 1) Fire the earliest-due chat job (one per tick).
  // No agent signed in (an app pod nobody connected Claude/Codex to): park — it stays due and fires once an
  // agent signs in that day. Not "held back": it must not age into a jobs-overdue alert (2026-11-30, a
  // dozen app pods flagged at once for their Monday "Weekly app report").
  if (chatDue.length > 0 && !(opts.agentSignedIn?.() ?? true)) {
    if (state.busySince || state.deferredSince) {
      delete state.busySince;
      delete state.deferredSince;
      delete state.deferredWhy;
      writeJson(opts.statePath, state, opts.uid, opts.gid);
    }
    log.info("ops_run_parked", { due: chatDue.map((d) => d.job.id) });
    return { fired: false, reason: "parked" };
  }
  if (chatDue.length > 0) {
    // Busy (working), not waiting on the owner: after BUSY_FORCE_MS, type it in as a queued message.
    const busyOnly = (s.status === "busy" || s.status === "shell") && !s.waitingFor;
    if (!canInject && busyOnly) {
      state.busySince ??= now().toISOString();
      writeJson(opts.statePath, state, opts.uid, opts.gid);
    }
    const forced = !canInject && busyOnly && now().getTime() - Date.parse(state.busySince!) >= BUSY_FORCE_MS;
    if (!canInject && !forced) {
      const more = chatDue.length > 1 ? ` (and ${chatDue.length - 1} more)` : "";
      const why = `${jobTitle(chatDue[0].job)}${more} is waiting: ${heldReason(s)}`;
      if (!state.deferredSince || state.deferredWhy !== why) {
        state.deferredSince ??= now().toISOString();
        state.deferredWhy = why;
        writeJson(opts.statePath, state, opts.uid, opts.gid);
      }
      log.info("ops_run_deferred", { due: chatDue.map((d) => d.job.id), status: s.status });
      return { fired: false, reason: "deferred" };
    }
    delete state.busySince;
    delete state.deferredSince;
    delete state.deferredWhy;
    if (forced) log.info("ops_run_forced_busy", { jobId: chatDue[0].job.id });
    const { job, markTime } = chatDue[0];
    const runId = makeRunId(job.id);
    const lateMin = lateMinutes(job, markTime, state.jobs[job.id]?.lastRunAt, now());
    try {
      const f = path.join(opts.home ?? path.dirname(path.dirname(opts.jobsPath)), chatRunFile(job, runId));
      mkdirOwned(path.dirname(f), opts.uid, opts.gid);
      writeFileSync(f, job.instructions?.trim() || "Run it per its definition in ~/.podway/ops-jobs.json.");
      chownBestEffort(f, opts.uid, opts.gid);
    } catch {
      /* the trigger still names the job */
    }
    await inject(runTrigger(job, runId));
    markRan(state, job, markTime, now());
    writeJson(opts.statePath, state, opts.uid, opts.gid);
    dropOneShot(job);
    appendEvent(opts, { runId, jobId: job.id, jobName: job.name, jobTitle: jobTitle(job), event: "started", at: now().toISOString(), kind: "chat", lateMin });
    log.info("ops_run_injected", { jobId: job.id, runId, mode: job.mode });
    return { fired: true, kind: "run", jobId: job.id, runId };
  }

  if (state.busySince || state.deferredSince) {
    delete state.busySince; // nothing due: a later job starts a fresh 30-min clock
    delete state.deferredSince;
    delete state.deferredWhy;
    writeJson(opts.statePath, state, opts.uid, opts.gid);
  }

  // 2) No job due → dead-man: a run that started but never reported back.
  const runs = reduceRuns(readRunEvents(opts.runsLogPath));
  const alerted = new Set(state.stallAlerted ?? []);
  // A run that started BEFORE the current boot was interrupted by a pod restart, not
  // silently hung — the agent was killed mid-run and never got to append its terminal
  // event. That is an expected lifecycle event (and an idempotent job's next scheduled
  // run catches up), so it must NOT trip the dead-man. Close it out silently — mark it
  // handled so we stop re-checking it, but inject nothing. Without this, EVERY in-flight
  // run trips a false "never reported back" alarm 30 min after any restart.
  const bootTimeMs = opts.bootTimeMs ?? Date.now() - Math.floor(os.uptime() * 1000);
  for (const [runId, r] of runs) {
    // Background runs close themselves (their runner always writes the terminal event, timeout included).
    if (r.terminal || alerted.has(runId) || !r.startedAt || r.kind === "exec" || r.kind === "agent") continue;
    if (Date.parse(r.startedAt) < bootTimeMs) {
      alerted.add(runId);
      state.stallAlerted = [...alerted];
      writeJson(opts.statePath, state, opts.uid, opts.gid);
      log.info("ops_run_interrupted", { jobId: r.jobId, runId, startedAt: r.startedAt });
      continue;
    }
    if (now().getTime() - Date.parse(r.startedAt) < graceMs) continue;
    if (!canInject) return { fired: false, reason: "deferred" };
    await inject(stallTrigger({ jobId: r.jobId, runId, startedAt: r.startedAt }));
    state.stallAlerted = [...alerted, runId];
    writeJson(opts.statePath, state, opts.uid, opts.gid);
    log.info("ops_run_stalled", { jobId: r.jobId, runId });
    return { fired: true, kind: "stall", runId };
  }

  return { fired: false, reason: "none-due" };
}

function appendEvent(opts: SchedulerOptions, event: RunEvent): void {
  try {
    mkdirOwned(path.dirname(opts.runsLogPath), opts.uid, opts.gid);
    appendFileSync(opts.runsLogPath, JSON.stringify(event) + "\n");
    chownBestEffort(opts.runsLogPath, opts.uid, opts.gid);
  } catch {
    /* observability only */
  }
}

/** Runs an exec/agent job with `bash -lc` as the pod user, logs to ~/.podway/jobs/runs/<job>/<run>.log. */
function defaultRunBackground(opts: SchedulerOptions) {
  const home = opts.home ?? path.dirname(path.dirname(opts.jobsPath));
  return (job: OpsJob, runId: string): Promise<BackgroundResult> =>
    new Promise((resolve) => {
      const dir = path.join(home, ".podway", "jobs", "runs", job.id);
      const logFile = path.join(dir, `${runId}.log`);
      const agent = kindOf(job) === "agent";
      let input = "";
      if (agent) {
        const file = (job.promptFile ?? "").replace(/^~(?=\/|$)/, home);
        try {
          input = AGENT_PREAMBLE + readFileSync(file, "utf8");
        } catch {
          resolve({ ok: false, summary: `prompt file not readable: ${job.promptFile}` });
          return;
        }
      }
      const cmd = agent ? (opts.agentCommand?.() ?? `env -u ANTHROPIC_API_KEY ${claudeBin()} -p --no-session-persistence`) : job.exec ?? "false";
      const [bin, args] = devShell(`cd ~/work 2>/dev/null || cd ~; ${cmd}`, opts.uid, opts.gid);
      const child = execFile(
        bin,
        args,
        {
          cwd: home, maxBuffer: 8 * 1024 * 1024, killSignal: "SIGKILL",
          timeout: agent ? AGENT_TIMEOUT_MS : EXEC_TIMEOUT_MS,
          env: { ...process.env, HOME: home, USER: "dev", LOGNAME: "dev" },
        },
        (err, stdout, stderr) => {
          const out = `${stdout}${stderr ? `\n[stderr]\n${stderr}` : ""}`;
          try {
            mkdirOwned(dir, opts.uid, opts.gid);
            writeFileSync(logFile, out);
            chownBestEffort(logFile, opts.uid, opts.gid);
          } catch {
            /* the run event still records the result */
          }
          const lines = (agent ? stdout : out).split("\n").map((x) => x.trim()).filter(Boolean);
          const e = err as (NodeJS.ErrnoException & { killed?: boolean; code?: number | string }) | null;
          const why = e?.killed ? "timed out" : e ? `exit ${e.code}` : "";
          const code = typeof e?.code === "number" ? e.code : undefined;
          if (!agent && code === ATTENTION_EXIT) {
            resolve({ ok: false, code, summary: stdout.split("\n").find((x) => x.trim()) ?? lines[0] ?? "", log: logFile });
            return;
          }
          const summary = agent ? (lines.at(-1) ?? why) : [why, lines.slice(-2).join(" | ")].filter(Boolean).join(": ");
          resolve({ ok: !e, code, summary: e && agent ? `${why}: ${summary}` : summary, log: logFile });
        },
      );
      if (agent) child.stdin?.end(input);
      else child.stdin?.end();
    });
}

function defaultInject(sessionName: string, uid?: number, gid?: number) {
  const tmux = (args: string[]): Promise<string> =>
    new Promise((resolve) => {
      execFile("tmux", args, { maxBuffer: 1024 * 1024, uid, gid }, (err, stdout) =>
        resolve(err ? "" : stdout),
      );
    });
  return async (text: string): Promise<boolean> => {
    // Inject into the AGENT's window, not the active one — a scheduled job must
    // reach the agent even if the user has switched to a shell tab (cheap-tabs).
    const target = await agentWindowTarget(sessionName, { uid, gid });
    // Never stack a second job line on one still waiting in the box (the pile-up the owner saw with pod
    // wakes, 2026-11-12): submit the waiting one instead of typing another.
    const pane = await tmux(["capture-pane", "-p", "-t", target]);
    const draft = [pane.slice(pane.lastIndexOf("❯") + 1), pane.slice(pane.lastIndexOf("›") + 1)].sort((a, b) => a.length - b.length)[0] ?? "";
    if ((pane.includes("❯") || pane.includes("›")) && draft.includes("podway job start")) {
      await tmux(["send-keys", "-t", target, "Enter"]);
      return true;
    }
    await tmux(["send-keys", "-t", target, "-l", text]);
    await new Promise((r) => setTimeout(r, 400));
    await tmux(["send-keys", "-t", target, "Enter"]);
    return true;
  };
}

/**
 * Start the scheduler loop. Returns a stop function. Safe to start unconditionally:
 * with no jobs config each tick no-ops, so only the ops-bot playbook — which writes
 * one — actually schedules runs.
 */
export function startScheduler(opts: SchedulerOptions): () => void {
  const log = opts.logger ?? createLogger("pod-agent");
  const intervalMs = opts.intervalMs ?? DEFAULT_INTERVAL_MS;
  let running = false;

  const tick = async (): Promise<void> => {
    if (running) return;
    running = true;
    try {
      await runSchedulerTick(opts);
    } catch (e) {
      log.warn("ops_scheduler_tick_failed", { err: e });
    } finally {
      running = false;
    }
  };

  const timer = setInterval(() => void tick(), intervalMs);
  timer.unref?.();
  void tick();
  return () => clearInterval(timer);
}

/** A background run in flight holds updates (update-hold): an update restart would kill it. */
export function runningJobHolds(statePath: string): UpdateHold[] {
  return [...(live.get(statePath)?.inFlight.values() ?? [])];
}

/** Age (ms) of the oldest job-failure notice still waiting to be typed into the session, or null. /healthz
 * turns it into the `job-alert-held` issue (cockpit + ops Telegram) — the out-of-band path for a failure
 * the agent can't see because it is busy or stopped at a question. */
export function jobAlertHeldMs(statePath: string, nowMs = Date.now()): number | null {
  const ats = (live.get(statePath)?.notices ?? []).filter((q) => q.failed).map((q) => q.at);
  return ats.length ? Math.max(0, nowMs - Math.min(...ats)) : null;
}

/** The current chat-job hold: its age and the one-line reason, or null. /healthz → the `job-held` issue. */
export function jobHeld(statePath: string, nowMs = Date.now()): { ms: number; why: string } | null {
  const st = readJson<SchedulerState>(statePath, { jobs: {} });
  const t = st.deferredSince ? Date.parse(st.deferredSince) : NaN;
  return Number.isNaN(t) || !st.deferredWhy ? null : { ms: Math.max(0, nowMs - t), why: st.deferredWhy };
}

/** How long a due job has been held back (ms), or null (nothing overdue / no scheduler state). */
export function jobsOverdueMs(statePath: string, nowMs = Date.now()): number | null {
  const since = readJson<SchedulerState>(statePath, { jobs: {} }).deferredSince;
  const t = since ? Date.parse(since) : NaN;
  return Number.isNaN(t) ? null : Math.max(0, nowMs - t);
}
