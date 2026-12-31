import path from "node:path";
import { access, readFile } from "node:fs/promises";
import { randomUUID, createHash, randomBytes } from "node:crypto";
import {
  resolveWithConfig,
  POD_TIERS,
  DEFAULT_POD_SIZE,
  isPodSize,
  resolveResources,
  ramGbForSize,
  ACCOUNT_RAM_GB,
  noCardRamGb,
  sanitizeRef,
  type PodSize,
  type AgentCli,
  type AgentAuth,
  type MetricsSnapshot,
  type BoxStats,
} from "@podway/shared";
import { SYNC_APP_KEYS } from "./app-secrets.js";
import type { FetchMemory } from "./fetch-memory.js";
import {
  AgentMessages,
  InvalidMessage,
  MSG_MAX_BODY,
  resolvePodRef,
  SYSTEM_SENDER,
  MSG_PAIR_CAP,
  MSG_RATE_WINDOW_MS,
  type PodRef,
} from "./agent-messages.js";
import { drainOutbox, drainJsonl, confirmDrain, exec as podExec, deliverMessages, remindOpenMessages, REMIND_EVERY_MS, pushFleetRoster, type OutboxLine } from "./agent-messaging.js";
import { AgentsChat, agentAlias, chatMemberLabel, nameMembers, memberKey, parseMember, resolveAgentRef, type ChatFleetPod } from "./agents-chat.js";
import { nameCharter } from "./agents-chat-work.js";
import { CHAT_OUTBOX, deliverChatWake, formatChatDigestTurn, podHasChatCli, pushChatDigest, pushChatFiles } from "./agents-chat-pod.js";
import { REPORTS_OUTBOX, type PodReports } from "./pod-reports.js";
import { classifyEvent, updateFailureMessage } from "./incidents.js";
import {
  advance as advanceOp,
  currentStepKey,
  finish as finishOp,
  newOperation,
  overdueStep,
  stepForProviderStage,
  type OperationKind,
  type OperationOutcome,
  type StepState,
} from "@podway/shared/pod-operation";
import {
  pickClaudeSettings,
  validateClaudeSettings,
  CLAUDE_SETTINGS_MERGE_PY,
  type ClaudeSettings,
} from "./claude-settings.js";
import { formatWarnDigest } from "./warn-digest.js";
import { OPS_ALERT_EVERY_MS } from "./ops-alert.js";
import { parseAppHealth } from "./app-watch.js";
import { createLogger, type Logger } from "@podway/shared/log";
import { agentJobOf, legacyAgentAuthState, type AgentAuthState, type PodAgentState, type PodIssue } from "@podway/shared";
import { agentJobNotices } from "./agent-job-notice.js";
import { freePodId } from "./billing.js";
import type {
  CreatePodInput,
  PodInfo,
  SandboxProvider,
  CodexPairing,
  DoctorReport,
  DiagnosticReport,
  DoctorMode,
  PodHealth,
  GithubRepo,
  CloneResult,
  GhDeviceStart,
  GhDevicePoll,
  BundleDelivery,
  BundleApplyResult,
} from "@podway/provider";
import { buildInitFiles } from "@podway/provider";
import { requestHandoff, writeResizeNote, writeT3HandoffNote, T3_HANDOFF_REQUEST } from "./handoff.js";
import type { PodStore } from "./store.js";
import type { SecretVault } from "./secret-vault.js";
import {
  ControlError,
  LIFECYCLE_POLICIES,
  type LifecyclePolicy,
  type PodEvent,
  type PodEventType,
  type PodRecord,
  type PodStatus,
  type FleetHealthRow,
  type FleetPodSignal,
  type PodLiveSignals,
  type UpdateHold,
} from "./types.js";
import { generateSlug } from "./slug.js";
import { AdmissionGate } from "./admission.js";
import { usageForPod, type PodUsage } from "./metrics.js";
import { UsageWatch, type UsageAlert } from "./usage-watch.js";
import { normalizeSchedule, normalizeQuestions } from "@podway/shared/wake-schedule";

/** Min gap between config-drift auto-refresh ATTEMPTS on one pod, so a persistently-failing refresh
 * doesn't exec on every reconcile sweep. A successful refresh updates config_hash and stops retrying
 * outright; this only bounds the failure case. */
const CONFIG_DRIFT_BACKOFF_MS = 10 * 60_000;
/** How long the drift sweep reuses a resolved `.claude` layer. The env tree is baked into the gateway
 * image, so in prod it only changes with a deploy (new process, empty cache); the TTL only bounds how
 * long a hand-edited env (local dev) goes unseen. Re-reading 30-60 files + YAML per running pod per
 * sweep was ~10-15% of the gateway's CPU (profile 2026-12-04). */
const CONFIG_PAYLOAD_TTL_MS = 10 * 60_000;


/** In-pod reader for the agent's newest activity — used for images that don't report `lastActivityMs`
 * on /healthz. Scans Claude transcripts (per-line `"timestamp"`) + Codex rollout mtimes (the SAME two
 * sources the new pod-agent reads natively) and prints MS SINCE the newest entry, computed with the
 * pod's own clock so there's no host/pod skew. Prints `-1` when there's no transcript at all. */
const AGENT_ACTIVITY_SCRIPT = [
  "now=$(date +%s%3N); newest=0",
  "for f in $(find /home/dev/.claude/projects -name '*.jsonl' 2>/dev/null); do",
  "  ts=$(tail -c 131072 \"$f\" 2>/dev/null | grep -ohE '\"timestamp\":\"[^\"]+\"' | tail -1 | sed -E 's/.*:\"//; s/\"$//')",
  "  [ -z \"$ts\" ] && continue",
  "  e=$(date -d \"$ts\" +%s%3N 2>/dev/null) || continue",
  "  [ \"$e\" -gt \"$newest\" ] && newest=$e",
  "done",
  "for f in $(find /home/dev/.codex/sessions -name 'rollout-*.jsonl' 2>/dev/null); do",
  "  m=$(( $(stat -c %Y \"$f\" 2>/dev/null || echo 0) * 1000 ))",
  "  [ \"$m\" -gt \"$newest\" ] && newest=$m",
  "done",
  "if [ \"$newest\" -gt 0 ]; then echo $(( now - newest )); else echo -1; fi",
].join("\n");

/** Max pods the bulk "update idle pods" action recreates AT ONCE — the rest queue behind them so a
 * large fleet updates in waves instead of hammering the box with N simultaneous Incus recreates. */
const BULK_UPDATE_CONCURRENCY = 3;
/** Resume of a suspended pod whose own box is full (it cannot move boxes; owner copy, 13 Dec). */
const BOX_FULL_RESUME =
  "This server is full right now; we're moving pods to a new server — try again later or contact support.";

/** The file an agent creates when it is ready for a waiting update. Plain `touch`, so a pod on ANY image
 * can answer (the pods that need the update run the OLD image, which has no new command). */
export const UPDATE_READY_FILE = "/home/dev/.podway/update-ready";
/** Typed once into a busy pod's agent when an update is waiting (owner, 2026-10-18: always-busy pods
 * never went idle at night, so they never updated). It queues behind the agent's current turn. */
// One line on purpose: it is typed into the agent's chat as ONE message. It names /tmp because an update
// rebuilds the pod and erases everything outside ~ — the first version did not say so, and the afisha
// crawler's agent lost its uncommitted work in /tmp (2026-10-19).
export const UPDATE_READY_REQUEST =
  "Podway: an update for this pod is waiting. The update rebuilds the pod and erases EVERYTHING outside your " +
  "home folder (~), including /tmp and any worktrees or scratch files there. Only ~ is kept. At your next safe " +
  "point: (1) move or copy every file you still need from outside ~ into ~ (for example ~/work), and commit open " +
  "work in git; (2) write your handoff note; (3) only then run: mkdir -p ~/.podway && touch ~/.podway/update-ready " +
  "— If your owner is talking with you right now, wait until they have been quiet for about 30 minutes first. " +
  "The pod restarts for about a minute, and this conversation resumes after it. No reply needed.";
/**
 * The GLOBAL ceiling on machine recreates, across every caller and every owner.
 *
 * BULK_UPDATE_CONCURRENCY bounds one call; this bounds the BOX. Two owners each running a bulk
 * update, plus an admin sweep, plus a single-pod update, previously ran 6-12 recreates at once
 * while every caller believed it was being polite — the shape of the 2026-09-04 outage.
 */
/** Repairs that PAGE on failure: those that leave a pod stuck in a state it cannot leave itself. */
const ALERTING_REPAIRS = new Set(["reinject_secrets", "push_secrets_after_agent_auth", "reconcile_config_drift"]);

/** 2026-12-01: at 4 (and bundle switches ungated) the night run put 8 recreates on the box at once; load
 * 16 → 343, incusd timed out and was restarted, every pod unreachable for 15 min. */
const GLOBAL_RECREATE_LIMIT = 2;
/** The box-health gate before each AUTOMATIC recreate / bundle switch (night run, sweeps, same-night retry). */
const AUTO_RECREATE_GAP_MS = 60_000;
/** Below this host MemAvailable the box is too tight for a recreate. A calibration knob, so env-tunable. */
const BOX_MIN_AVAIL_MB = Number(process.env.PODWAY_UPDATE_MIN_AVAIL_MB ?? 8 * 1024);
/** Above this host load per core (1 min) the box is too busy. Only when the box publishes its load. */
const BOX_MAX_LOAD_PER_CORE = Number(process.env.PODWAY_UPDATE_MAX_LOAD ?? 1.5);
/** Pods ONE night may update per box; the rest wait for the next night. */
const NIGHT_MAX_PER_BOX = Number(process.env.PODWAY_NIGHT_UPDATE_MAX_PER_BOX ?? 10);
/** One box's recreate slots, and its automatic starts: one turn at a time, AUTO_RECREATE_GAP_MS apart. */
interface BoxTurns {
  gate: AdmissionGate;
  turns: Promise<unknown>;
  lastStart: number;
  pause: { until: number; reason: string } | null;
}
const NIGHT_OVER = "the owner's night window is over";
const NOT_IDLE = "the pod is no longer idle";
/** Budget for the still-idle check at a pod's turn: it holds a slot, so no answer in time = not started. */
const STILL_OK_MS = 15_000;
/** incusd answering slower than this = busy. */
const BOX_SLOW_API_MS = 5_000;
/** Still unhealthy after this long → the remaining automatic updates are deferred for AUTO_PAUSE_MS. */
const BOX_HEALTH_MAX_WAIT_MS = 20 * 60_000;
// ponytail: a flat 3 h "rest of tonight"; per-owner local nights if owners spread across many timezones.
const AUTO_PAUSE_MS = 3 * 3600_000;
/** The hung-update sweep tries a pod at most once a minute (stacked sweeps woke one pod every few seconds). */
const HUNG_RETRY_MS = 60_000;
const HUNG_WAKE_ATTEMPTS = 3;
/** A frozen pod is force-restarted at most once per this window. */
const FROZEN_RESTART_EVERY_MS = 2 * 3600_000;
/** This many forced restarts in a row without an answer: another one does not help. */
const FROZEN_MAX_RESTARTS = 3;
/** This many pods frozen at once = the box (incusd) is sick, not the guests: leave it to the box watchdog. */
const FROZEN_BOX_SUSPECT = 3;
/** Consecutive dashboard-probe failures before a pod is skipped rather than waited on. */
const BREAKER_TRIP = 3;
/** First backoff after tripping; doubles per further failure, capped by BREAKER_MAX_MS. */
const BREAKER_BASE_MS = 30_000;
const BREAKER_MAX_MS = 5 * 60_000;
/** Probe budget for the dashboard sweep — see the 30s control-plane default it overrides. */
const DASHBOARD_PROBE_MS = 3_000;

/** One dashboard sweep's real cost. `probed` counts pods actually asked; `breakered` counts pods
 *  skipped by the circuit breaker — the gap between them is what the breaker is saving. */
export interface SweepTiming {
  at: number;
  ms: number;
  pods: number;
  probed: number;
  breakered: number;
}
export interface SweepTimingSummary {
  count: number;
  p50: number;
  p95: number;
  max: number;
  recent: SweepTiming[];
}
/** Idle-by-inactivity floor for a pod whose agent status is UNKNOWN (null — Claude not reporting). We
 * can't confirm it's idle live, so require a much longer demonstrated inactivity than the normal dwell
 * before auto-updating it — a conservative "clearly abandoned" bar (owner decision, 2026-08-26). */
const UNKNOWN_STATUS_IDLE_MS = 4 * 60 * 60 * 1000;
/** An agent "waiting" on its owner this long, with no activity, is abandoned — not a live conversation.
 * "Keep it" (customer, 2026-10-17) sat "waiting" for days and never auto-updated, so its app stayed down. */
export const STALE_WAITING_MS = 24 * 60 * 60 * 1000;
/** Why the night run may update a pod: affirmatively idle, a question unanswered for STALE_WAITING_MS, or
 * no agent status but inactive for UNKNOWN_STATUS_IDLE_MS. Recorded as a `night_update_reason` event. */
export type IdleUpdateReason = "idle" | "stale_question" | "inactive_unknown_status";
/** Why a behind pod was NOT updated by an idle update — plain words, shown to the owner as-is. */
export type UpdateSkipReason = "busy" | "waiting for you" | "a job holds updates" | "T3 drives it" | "auto-update off" | "not running";
/** Skips that end on their own: such a pod is marked "update when idle" and the gateway updates it later. */
const UPDATE_WHEN_IDLE_REASONS: ReadonlySet<UpdateSkipReason> = new Set(["busy", "waiting for you", "a job holds updates"]);
/** A pending "update when idle" gives up after a day (the owner can still press Update). */
export const UPDATE_WHEN_IDLE_TTL_MS = 24 * 60 * 60 * 1000;
/** One pod the bulk update would start now (`kind`: full = image recreate, quick = bundle switch). */
export interface BulkPlanPod {
  id: string;
  name: string;
  kind: "full" | "quick";
  idleMs: number;
  digest: string | null;
}
export interface BulkSkip {
  id: string;
  name: string;
  reason: UpdateSkipReason;
}

/** Stable hash of the config layer we deliver to a pod — the `/etc/podway/claude/*` files (sorted by
 * path so order can't perturb it) plus the permissions slice. Drift-detection compares this: it
 * changes iff the delivered bytes change. Returns null when there's nothing to deliver. */
/** The pod-spec `relentless` block: the old switches (an old pod-agent reads only these) + the owner's
 * schedule/question setting when one was saved (absent = the pod-agent keeps the old behaviour). */
export function relentlessSpec(rec: PodRecord): { hold: boolean; wake: boolean; autopick: boolean; schedule?: unknown; questions?: unknown } {
  const st = rec.relentlessSettings ?? {};
  return {
    hold: rec.relentlessHold,
    wake: rec.relentlessWake,
    autopick: rec.relentlessAutopick ?? false,
    ...(st.schedule ? { schedule: st.schedule } : {}),
    ...(st.questions ? { questions: st.questions } : {}),
  };
}

function configLayerHash(
  claudeFiles: { guest_path: string; raw_value: string }[] | undefined,
  permissions: unknown,
): string | null {
  if (!claudeFiles && permissions === undefined) return null;
  const files = [...(claudeFiles ?? [])].sort((a, b) => a.guest_path.localeCompare(b.guest_path));
  const canonical = JSON.stringify({ files, permissions: permissions ?? null });
  return createHash("sha256").update(canonical).digest("hex");
}

/** listPods waits at most this long for its reconciles before rendering (see listPods). */
export const LIST_RECONCILE_BUDGET_MS = 800;

/** A running VM whose agent has not answered this long is treated as frozen (watchUnresponsive). */
export const UNRESPONSIVE_MS = 10 * 60_000;
/** Crash restarts per pod per hour before the gateway stops restarting it and only alerts. */
export const CRASH_RESTARTS_PER_HOUR = 3;
export type UpdateIssue = "update-keeps-failing" | "update-left-pod-off";
/** Limits of one owner's night run. `night` = the owner's local date (the per-box cap counts per date);
 * `mayStart` turns false when their window ends; `only` = look at these pods alone. */
export interface NightRunOpts {
  night?: string;
  mayStart?: () => boolean;
  only?: ReadonlySet<string>;
}

/** An automatic update run (not the owner's click): failures are quiet `update_deferred` events. */
interface AutoRun {
  attempt: number;
  /** Asked when the pod's turn comes (it may have waited an hour): may it still be interrupted? */
  stillOk: (id: string) => Promise<boolean>;
  mayStart?: () => boolean;
}
const RESUME_FAILED_MSG = "The pod did not start. Your files are safe. Click Resume to try again.";
const UNTOUCHED_MSG = "The update did not start. Your pod still runs the old version.";

/** Pause before destroy() retries a failed teardown once. */
export const DESTROY_RETRY_MS = 3_000;

export interface PodServiceConfig {
  /** Directory holding first-party environments (each a subdir with podway.yaml). */
  environmentsRoot: string;
  /** Optional region override passed to the provider. */
  region?: string;
  /** Optional per-pod app-secret vault (BotFather token, API keys). When present,
   * set secrets are injected into the pod as env vars on wake and on set/clear. */
  secretVault?: SecretVault;
  /** The current app bundle when `pod` (on its new image) is behind it, else null. An image update applies it
   * right after the recreate, so one Update ends fully current. Wired by web + gateway; absent = image only. */
  latestBundleFor?: (pod: PodRecord) => Promise<BundleDelivery | null>;
  /** Called once when a pod's VM runs but its agent has not answered for UNRESPONSIVE_MS (a frozen
   * guest), and again with `recovered` (and how long it was frozen) when it answers. `autoRestart` = this
   * provider force-restarts frozen pods (onPodFrozen follows), so the gateway alerts ops only without it. */
  onPodUnresponsive?: (pod: PodRecord, info: { minutes: number; recovered: boolean; autoRestart: boolean }) => Promise<void>;
  /** A frozen pod was force-restarted (`restarted`), still does not answer 10 min after that restart
   * (`still-frozen`, at most once per pod per 24 h), or Podway did NOT restart it (`not-restarted`: the box
   * looks sick, or it was restarted under 2 h ago; once per freeze). The gateway alerts ops on the last two
   * only (ops-alert-noise: a restart that worked is not news); on still-frozen it emails the owner. */
  onPodFrozen?: (pod: PodRecord, info: { stage: "restarted" | "still-frozen" | "not-restarted"; reason?: string }) => Promise<void>;
  /** A running pod's machine stopped on its own (a crash, the box's OOM killer). `restarted` = started again. */
  onPodCrashed?: (pod: PodRecord, info: { restarted: boolean; restartsLastHour: number }) => Promise<void>;
  /** A resume that had to build a new machine failed: the pod is suspended again (web: back to that price). */
  onResumeFailed?: (pod: PodRecord) => Promise<void>;
  /** Abuse watch: host-measured CPU/egress looks like mining or spam (usage-watch.ts). Alert-only. */
  onPodUsageAlert?: (pod: PodRecord, alert: UsageAlert) => Promise<void>;
  /** Total pod RAM (GB) the box may be PROMISED (PODWAY_BOX_RAM_GB). Unset ⇒ no box gate (self-host).
   * Account budgets alone let the box be promised 124 GB of 128 (2026-09-28): guests fill their RAM
   * with page cache over hours, so an over-promised box ends in the OOM killer. */
  boxRamGb?: number;
  /** Per-box overcommit ceilings by provider name (multi-box-us). Wins over `boxRamGb` for that box; a box
   * with neither has no gate. Each box's gate counts only the pods ON that box. */
  boxRamGbByProvider?: Record<string, number>;
  /** Boxes a new pod may land on, in preference order (PODWAY_NEW_POD_BOXES); the first with room wins.
   * An account that already has pods tries its own box first, then this order. Unset ⇒ the default. */
  newPodBoxes?: string[];
  logger?: Logger;
  /** Additional named providers ('incus', …) beside the constructor's default.
   * A pod's record.provider picks which one hosts it (infra-strategy.md M1). */
  providers?: Record<string, SandboxProvider>;
  /** Name recorded on pods hosted by the constructor's default provider. */
  /** Which provider NEW pods land on. Every real caller passes it (web and gateway both read
   * PODWAY_DEFAULT_PROVIDER); the fallback exists only so tests need not. */
  defaultProviderName?: string;
  /** Shared fetch memory. Optional: without it the fleet does not learn and every pod
   * climbs the ladder alone — degraded, never broken. */
  fetchMemory?: FetchMemory;
  /** Owner-scoped message routing between a user's own pods (agent-messaging). Optional:
   * without it `podway msg` sends simply sit undrained — degraded, never broken. */
  agentMessages?: AgentMessages;
  /** Agents chat (agents-chat): channels for the owner's agents. Optional: without it `podway chat`
   * posts sit undrained — degraded, never broken. */
  agentsChat?: AgentsChat;
  /** Platform bug reports (pod-bug-reports): drained from each pod's reports outbox on reconcile. */
  podReports?: PodReports;
  /** Called when a CRITICAL unplanned incident is recorded — for admin alerting (the
   * gateway wires this to Telegram). Deduped per pod+type inside the service, so an OOM
   * loop is one alert, not fifty. Absent → no alerts. */
  onIncident?: (info: { podId: string; ownerId: string; title: string }) => void;
  /** Claude read signed-out (expired/rejected) BEFORE its expiry date — send the "expired" login
   * notice now (login-expiry-reminders). Idempotent on the receiving side. */
  onClaudeSignedOut?: (pod: PodRecord) => Promise<void>;
  /** The agent is stuck in a way the pod could not fix (an `agent-stuck:` health issue) — email the owner.
   * Called at most once per pod and issue per 24 h. Absent (self-host without mail) → the cockpit issue alone. */
  onAgentStuck?: (pod: PodRecord, issue: { id: string; title: string; detail: string }) => Promise<void>;
  /** An update problem Podway could not fix itself: an AUTOMATIC update failed 3 nights in a row
   * ("update-keeps-failing"), or a failed update left the pod off ("update-left-pod-off"). `oldVersion`: the
   * pod still runs its previous version. At most once per pod and issue per 24 h. Absent → the event alone. */
  onUpdateNeedsOwner?: (pod: PodRecord, info: { issue: UpdateIssue; oldVersion: boolean }) => Promise<void>;
  /** How long after a failed restart to look again before emailing "left off" (default 10 min; tests 0). */
  leftOffRecheckMs?: number;
  /** Wait after an automatic batch before its one same-night retry of pods that were never stopped. Default 10 min. */
  autoUpdateRetryDelayMs?: number;
  /** Box-health gate timings (tests shrink them). Defaults: 60 s between automatic starts, poll every 30 s,
   * give up after 20 min. */
  autoGate?: { gapMs?: number; pollMs?: number; maxWaitMs?: number };
  /** Why THIS process is too busy to start an automatic update (the gateway also carries every preview and
   * terminal), or null. Treated like an unhealthy box. */
  autoHold?: () => string | null;
  /** Night cap per box. Default PODWAY_NIGHT_UPDATE_MAX_PER_BOX (10). */
  nightMaxPerBox?: number;
  /** After a pod is deleted (owner or admin): clean up what hangs off it, e.g. its custom domains.
   *  Best-effort — a failure is logged, never resurrects the pod. */
  onPodDestroyed?: (pod: PodRecord) => Promise<void>;
  /** Claude's login expiry moved forward (a reconnect landed) — tell the pod an earlier reminder is resolved. */
  onClaudeRenewed?: (pod: PodRecord, oldExpiresAt: string, newExpiresAt: string) => Promise<void>;
  /** A pod pushed one of its secrets to another of the owner's pods (`podway secrets push`). Key name and
   * pod names only — never the value. The gateway sends an ops alert; absent (self-host) = no alert. */
  onSecretPushed?: (info: { from: PodRecord; to: PodRecord; key: string; replaced: boolean }) => Promise<void>;
}

/** A declared secret plus whether the owner has set a value (never the value). */
export interface SecretStatus {
  key: string;
  description: string | null;
  required: boolean;
  set: boolean;
  /** Optional https link to where to obtain the value (provider's keys page). */
  url: string | null;
  /** True for a key the ENVIRONMENT declares; false for an arbitrary one the owner
   * added. Drives the UI verb: a declared key is "Clear"ed (kept, value unset), an
   * arbitrary one is "Delete"d (removed entirely). */
  declared: boolean;
}

/** Launch-time configuration: a display name and values for the env's declared secrets. */
/** Reserved pod-secret key holding the BYO-repo clone token — set at launch,
 * injected by the provisioner for init.sh's first-boot clone, and HIDDEN from the
 * dashboard's secret list (it's not a user-facing app secret). */
export const GH_CLONE_TOKEN_KEY = "PODWAY_GH_CLONE_TOKEN";
/** The landing agreement a visitor signed before sign-up (landing-agreement spec), appended to the new
 * pod's kickoff at first provision. Base64 so the vault's one-line secrets.env stays valid. */
export const KICKOFF_BRIEF_KEY = "PODWAY_KICKOFF_BRIEF";
/** Reserved secret names carrying the BYO agent API key in api-key mode. Stored in the
 * vault (past the ToS env denylist), injected like any secret, and mapped onto the real
 * key var for the agent process by boot.ts. Hidden from the user's secret list. Must
 * match RESERVED_ANTHROPIC_KEY / RESERVED_OPENAI_KEY in packages/pod-agent/src/boot.ts. */
export const AGENT_API_KEY_SECRET: Record<string, string> = {
  "claude-code": "PODWAY_AGENT_ANTHROPIC_KEY",
  codex: "PODWAY_AGENT_OPENAI_KEY",
};
/** Reserved secret carrying the ~1-year `claude setup-token`; boot.ts maps it onto
 * CLAUDE_CODE_OAUTH_TOKEN for the agent PROCESS (RESERVED_CLAUDE_OAUTH_TOKEN there). Hidden from the
 * user's secret list. See docs/strategy/agent-auth-lifecycle.md. */
export const CLAUDE_OAUTH_TOKEN_SECRET = "PODWAY_AGENT_CLAUDE_OAUTH_TOKEN";

/** The port T3's `t3 serve` binds on the pod. Deliberately NOT :3000 — the podway preview always
 * proxies :3000, so keeping T3 off it lets the pod's OWN app keep serving there (its preview stays
 * live) WHILE T3 drives the agents. The T3 app reaches `t3 serve` via T3's own relay (relay.t3.codes),
 * which follows the serve port, not :3000. (rework 2026-08-25) */
const T3_SERVE_PORT = 7373;
/** Rough installed size of the `t3@latest` npx package (~671MB measured 2026-08-25) — the denominator
 * for the download progress %. Approximate on purpose; the bar is capped at 99% until :port answers. */
const T3_RUNTIME_BYTES = 700 * 1024 * 1024;
/** Past this age, an enable's `t3_since` is treated as ORPHANED (its detached task died — a gateway
 * restart mid-enable), not in-flight — so a re-enable is allowed to recover it. Comfortably beyond the
 * ~300s `:port` poll budget. */
const T3_ENABLE_STALE_MS = 8 * 60 * 1000;
/** How long an image update may be "in flight" before it's treated as HUNG. A live update completes
 * in ~1-2 min; `runPodImageUpdate` is a detached task with no timeout, so a hung incus operation (or a
 * gateway restart mid-recreate) strands the pod STOPPED with the row flagged forever. 8 min is
 * comfortably past any real update, so waking + failing a pod past it never interrupts a live one. */
const UPDATE_STALE_MS = 8 * 60 * 1000;
/** Operation steps an image update reaches only once the old machine is replaced. */
const RECREATED_STEPS = new Set(["recreate", "boot", "agent", "bundle"]);
/**
 * How long a pod may sit QUEUED for a batch update before we assume the batch is never coming.
 *
 * Deliberately much larger than UPDATE_STALE_MS: a queue is SUPPOSED to be slow. Recreates run one
 * at a time at ~90s each, so the last pod of a 24-pod batch legitimately waits ~36 minutes, and a
 * window shorter than that would release pods out from under a healthy batch. This is the safety
 * net for a batch whose process died, not a timeout on waiting.
 */
const QUEUE_STALE_MS = 90 * 60 * 1000;
/** `podway secrets push` queue on the pod's persistent home volume (drained by the reconcile poll). */
export const SECRET_PUSH_OUTBOX = "/home/dev/.podway/secret-push-outbox.jsonl";
/** Pushes a source pod may make per minute. */
export const SECRET_PUSH_PER_MIN = 3;
/** Where the server writes each push's outcome ({id, ok, message}) for the waiting CLI. */
export const SECRET_PUSH_RESULTS = "/home/dev/.podway/secret-push-results.jsonl";
/** Problems Podway fixed by itself: no ops alert each time (ops-alert-noise), one line in the daily digest. */
function autoFixedTitle(e: Pick<PodEvent, "type" | "meta">): string | null {
  if (e.type === "pod_auto_restarted") return "froze; Podway restarted it";
  if (e.type === "pod_crashed" && e.meta?.restarted === true) return "stopped on its own; Podway started it again";
  return null;
}

const podLabel = (p: { id: string; name?: string | null }) => (p.name ? `${p.name} (${p.id})` : p.id);

const RESERVED_SECRET_KEYS = new Set([
  GH_CLONE_TOKEN_KEY,
  KICKOFF_BRIEF_KEY,
  CLAUDE_OAUTH_TOKEN_SECRET,
  ...Object.values(AGENT_API_KEY_SECRET),
]);

/** Every agent leaves the control plane with `authState` (agent-auth-state): the pod's own, or — for an
 * image that predates it — the same shared classifier run on its raw fields plus this record's auth mode
 * and T3 control. This REPLACES `setupTokenAuthed`, which faked `authed:true` for a setup-token pod
 * under T3; that mask was one of three places deciding sign-in, and they disagreed. */
function withAuthState<T extends { id: string; authed: boolean; loginExpired?: boolean; needsReauth?: boolean; authUrl?: string | null; authState?: PodAgentState["authState"] }>(
  agents: T[],
  agentAuth: string | null | undefined,
  t3Control: boolean | null | undefined,
): T[] {
  const now = Date.now();
  return agents.map((a) => ({
    ...a,
    authState: a.authState ?? legacyAgentAuthState(a, agentAuth as never, t3Control, now),
  }));
}

/** Hide agents the pod's record no longer lists (and their issues) — the unsigned Claude a set-up
 * switch to Codex leaves running pod-side would otherwise read "not connected" forever. A null/empty
 * list (legacy rows) hides nothing. */
function listedOnly<H extends { agents: { id: string }[]; issues: { agent?: string }[] }>(h: H, listed: readonly string[] | null | undefined): H {
  if (!listed?.length) return h;
  return { ...h, agents: h.agents.filter((a) => listed.includes(a.id)), issues: h.issues.filter((i) => !i.agent || listed.includes(i.agent)) };
}

export interface LaunchOptions {
  /** Display name (trimmed, ≤60 chars; empty ⇒ falls back to the slug). */
  name?: string;
  /** Values for the env's declared secrets (UPPER_SNAKE key → plaintext). */
  secrets?: Record<string, string>;
  /** Chosen lifecycle policy; ignored/rejected when the env locks its lifecycle. */
  lifecycle?: LifecyclePolicy;
  /** Chosen compute tier (@podway/shared POD_TIERS); defaults to Small. */
  size?: PodSize;
  /** Self-host explicit sizing (self-host-pod-sizing): a `local` pod's CPU cores + memory (MB).
   * Omitted ⇒ unlimited (the OSS default). Ignored for cloud pods (they use `size`). */
  cpus?: number;
  memoryMb?: number;
  /** Agent(s) the user picked at launch (multi-agent-plan.md slice 3). Empty/absent
   * ⇒ the environment's declared agents. Must be a subset of what the env allows. */
  agents?: AgentCli[];
  /** BYO-repo: a "owner/name" GitHub repo to clone into ~/work at first boot
   * (docs/plans/byo-repo-plan.md). The token is resolved from the user's encrypted
   * connection and passed to the provider separately — never stored on the pod row. */
  githubRepo?: string;
  /** The GitHub access token for cloning githubRepo, resolved from the user's
   * connection by the caller (web action). Injected into the pod, never persisted
   * on the pod row. */
  githubToken?: string;
  /** Auth mode for this pod (api-key-pod-mode.md). Absent ⇒ the environment's default. */
  agentAuth?: AgentAuth;
  /** Extra first-run instructions for the agent (the landing agreement the owner signed), appended to
   * the environment's kickoff. Stored as a reserved encrypted pod-secret, never on the pod row. */
  brief?: string;
  /** The BYO API key for api-key mode, resolved by the caller. Stored as the reserved
   * PODWAY_AGENT_* secret (past the ToS denylist), injected, never on the pod row. */
  agentApiKey?: string;
  /** Per-account RAM budget (GB) to enforce (default: the no-card budget of a new account — 0 past the
   * card cutoff). The caller
   * (web) passes Infinity to exempt admins. See accountRamUsage. */
  ramCap?: number;
  /** Pin the pod to one box (provider name, e.g. "incus-phx") instead of placement — ADMIN ONLY: the web
   * passes it only for admins (to put test pods on a new box). Unknown box ⇒ refused. The box gate still applies. */
  box?: string;
  /** Attribution source active for this launch (deeplink-onboarding) — the caller (web) resolves
   * this to an explicit `/start?ref=` from a fresh visit this session, else the account's
   * first-touch ref. Re-sanitized here (never trust the caller); invalid/oversized ⇒ null. */
  ref?: string;
}

/**
 * Orchestrates the SandboxProvider against a PodStore: launch, ownership-scoped
 * lifecycle, idle policy, and status reconciliation. Never handles credentials.
 */
/**
 * Did the pod actually renew the login IN the running session?
 *
 * Deliberately strict, because the cost of a false yes is silent: we would skip the respawn
 * fallback and leave the owner with a login that was never renewed and no error to show for it.
 * So ONLY a reachable pod that answered with a literal `ok: true` counts. An unreachable pod
 * (non-zero exit), an empty body, an unparsable body, a truthy-but-not-true `ok` ("true", 1),
 * and any honest `{ok:false, reason}` all mean "fall back and respawn".
 */
/** How long a sign-in action waits for the pod to CONFIRM the new state (agent-auth-state D7). Mutable
 * so tests can shrink it. ponytail: fixed poll, no backoff — 30s of 0.5s reads is cheap, and the owner is
 * looking at a spinner. */
export const AUTH_WAIT = { tries: 60, everyMs: 500 };

export function reloginSucceeded(exitCode: number, stdout: string): boolean {
  if (exitCode !== 0 || !stdout.trim()) return false;
  try {
    const parsed: unknown = JSON.parse(stdout);
    return typeof parsed === "object" && parsed !== null && (parsed as { ok?: unknown }).ok === true;
  } catch {
    return false;
  }
}

/** Shell prefix for app-watch commands: enter the app dir and load its compose project from app.manifest
 * (a pod with no app.manifest exits 0 with no output, which reads as healthy). */
const APP_ENV = "cd ~/work 2>/dev/null && [ -f app.manifest ] || exit 0; . ./app.manifest; export COMPOSE_PROJECT_NAME=\"$APP_PROJECT\";";

/** App watch leaves an app alone until its first setup is done. During setup the app is down on purpose (a
 * 30-minute image pull), and a `compose up` beside the deploy's own broke it with a container name conflict
 * (3 Open WebUI pods, 2026-12-20). A setup that failed closed STOPPED the app so no stranger becomes its
 * admin: starting it would undo that. No marker = nothing to say; the failed marker is reported, unless the
 * app answers (fixed by hand): then it is not down, and still not Podway's to restart or upgrade. */
export const APP_SETUP_GATE =
  "[ -f ~/.podway-setup-done ] || { [ ! -f ~/.podway-setup-failed ] || (cd ~/work && . ./app.manifest; " +
  "case \"$(curl -s -o /dev/null -m 15 -w '%{http_code}' \"${APP_HEALTH_URL:-http://127.0.0.1:3000/}\")\" in [1-4]??) ;; *) echo setup=failed ;; esac) 2>/dev/null; " +
  "echo setup=not-done; exit 0; }; ";

/** "Idle for 10 min" — the dwell for an idle bulk update (the button and the night run), so a pod merely
 * paused between turns (reads `idle` instantly) isn't interrupted mid-task. See docs/plans/fleet-updates.md. */
export const IDLE_UPDATE_DWELL_MS = 10 * 60 * 1000;

/** Behind the pinned image? Compare CANONICAL short forms: the pin is a 12-char fingerprint while a pod
 * row may be the full 64-char one (or vice-versa), so a raw === falsely marks a current pod "behind" (same
 * format bug as the update dialog's "nothing changed", 2026-08-18). */
function isBehind(p: { imageDigest: string | null }, pin: string): boolean {
  const short = (d: string): string => (d.startsWith("sha256:") ? d.slice(7, 19) : d.slice(0, 12));
  return !!p.imageDigest && short(p.imageDigest) !== short(pin);
}

/** The cgroup an OOM kill of the pod-agent itself lands in (oom-cgroup.ts cgroupLabel). */
const AGENT_OOM_VICTIM = "podway-agent.service";

/** "waking" only settles to running/suspended via reconcile; a running pod still onboarding (no
 * session URL yet) pulls its auth state — a self-host must also pull the PRE-login sign-in URL,
 * which the gateway would otherwise have pushed. Stops once sessionUrl is set. */
function needsReconcile(rec: PodRecord): boolean {
  return rec.status === "waking" || (rec.status === "running" && rec.sessionUrl === null);
}

export class PodService {
  /** Pods with a bundle update claimed in THIS process (see claimBundleUpdate). */
  private readonly bundleClaims = new Set<string>();
  private readonly log: Logger;
  /** Optional: without it the fleet simply does not learn, and every pod climbs the
   * ladder alone — degraded, never broken. */
  private readonly fetchMemory?: FetchMemory;
  private readonly agentMessages?: AgentMessages;
  private readonly agentsChat?: AgentsChat;
  /** Per pod: the chat state last pushed, so channel files are rewritten only on change. */
  private readonly chatPushed = new Map<string, string>();
  /** Per pod: the agents' status from the reconcile's health read (busy → renew leases, busy→idle → digest). */
  private readonly chatHealth = new Map<string, { agentStatus?: string | null; codexStatus?: string | null }>();
  /** Per pod: does its CLI have `podway chat`? Re-asked when its release changes, or every 30 min (a bundle
   * applied out of band may not update the row). */
  private readonly chatCli = new Map<string, { key: string; ok: boolean; at: number }>();
  /** Recent `podway secrets push` attempts per source pod (epoch ms), for the per-minute cap. */
  private readonly secretPushTimes = new Map<string, number[]>();
  /** Member keys seen working since their last digest — a digest goes out on the busy → idle edge. */
  private readonly chatSawBusy = new Set<string>();
  /** Per-(pod:type) last-alerted time, so a repeating critical incident pages once per
   * window rather than on every reconcile. In-memory (a gateway restart resets it). */
  private readonly incidentAlertedAt = new Map<string, number>();
  /** Per-pod last config-drift auto-refresh ATTEMPT time, so a pod whose refresh keeps failing is
   * backed off instead of exec'd on every reconcile sweep. In-memory (a gateway restart resets it,
   * which just means one immediate retry — harmless because the delivery is idempotent). */
  private readonly configDriftAttempt = new Map<string, number>();
  /** Resolved config layer per (env, relentless hold) — the only pod inputs the `.claude` files and
   * permissions depend on. See CONFIG_PAYLOAD_TTL_MS. A new PodService starts empty. */
  private readonly configPayloadCache = new Map<
    string,
    { at: number; payload: Awaited<ReturnType<PodService["resolveConfigPayload"]>> }
  >();

  constructor(
    private readonly provider: SandboxProvider,
    private readonly store: PodStore,
    private readonly config: PodServiceConfig,
  ) {
    this.log = config.logger ?? createLogger("control-plane");
    this.fetchMemory = config.fetchMemory;
    this.agentMessages = config.agentMessages;
    this.agentsChat = config.agentsChat;
  }

  private defaultName(): string {
    // Falls back to the CLOUD provider. It used to fall back to "fly" — deleted on 2026-09-04 —
    // so a caller that forgot to pass one stamped every new pod with a provider that cannot be
    // resolved. Self-host always passes "local" explicitly, so this default never reaches it.
    return this.config.defaultProviderName ?? "incus";
  }

  /** Resolve the SandboxProvider hosting a pod by its recorded provider name.
   * Unknown names FALL BACK to the default with a warning — a config gap must
   * degrade to "acts like before", never brick a pod operation. */
  private providerFor(name: string | null | undefined): SandboxProvider {
    const n = name ?? this.defaultName();
    if (n === this.defaultName()) return this.provider;
    const p = this.config.providers?.[n];
    if (p) return p;
    this.log.warn("unknown_provider_fallback", { provider: n });
    return this.provider;
  }

  /** The box (provider name) a pod's recorded provider resolves to — same fallback as providerFor, so with
   * one box every pod is on it. */
  private boxOf(name: string | null | undefined): string {
    const n = name ?? this.defaultName();
    return n !== this.defaultName() && this.config.providers?.[n] ? n : this.defaultName();
  }

  private boxCap(box: string): number | undefined {
    return this.config.boxRamGbByProvider?.[box] ?? (box === this.defaultName() ? this.config.boxRamGb : undefined);
  }

  /** RAM (GB) promised on a box: its provisioning, running and waking pods. */
  private async boxPromisedGb(box: string): Promise<number> {
    const active = await this.store.listByStatus(["running", "waking", "provisioning"]);
    return active.filter((p) => this.boxOf(p.provider) === box).reduce((n, p) => n + ramGbForSize(p.size), 0);
  }

  /** Where a new pod lands. ONE rule: the first box with room among [the box of the account's newest pod
   * (a user's pods live together, existing users stay on box 1), then the `newPodBoxes` order]. A new
   * account has no home box, so it just walks the order. No box with room ⇒ the first candidate
   * (assertRamFits then refuses). One box ⇒ always the default. */
  private async placeNewPod(ownerId: string, size: PodSize): Promise<string> {
    const addGb = ramGbForSize(size);
    if (!Object.keys(this.config.providers ?? {}).some((n) => n !== this.defaultName())) return this.defaultName();
    const mine = (await this.store.listByOwner(ownerId)).filter((p) => p.status !== "gone" && p.status !== "destroying");
    const home = mine.length ? [this.boxOf(mine.reduce((a, b) => (b.createdAt > a.createdAt ? b : a)).provider)] : [];
    const order = [...home, ...(this.config.newPodBoxes?.length ? this.config.newPodBoxes : [this.defaultName()]).map((b) => this.boxOf(b))];
    for (const box of order) {
      const cap = this.boxCap(box);
      const ramOk = cap === undefined || !Number.isFinite(cap) || (await this.boxPromisedGb(box)) + addGb <= cap;
      if (ramOk) return box;
    }
    return order[0]!;
  }

  /** providerFor by pod id (one store read) — for id-only internal paths. */
  private async providerOf(id: string): Promise<SandboxProvider> {
    return this.providerFor((await this.store.get(id))?.provider);
  }

  /** PUBLIC routing hook for callers that talk to the provider directly (the
   * gateway's terminal/preview proxy resolves pod addresses through this so a
   * pod on any provider is reachable). Unknown/missing → the default provider. */
  async providerForPod(id: string): Promise<SandboxProvider> {
    return this.providerOf(id);
  }

  /**
   * Append a lifecycle event. Best-effort: observability must never break a pod
   * operation — a failed insert loses a data point, a thrown one loses the pod.
   * Emitted from BOTH explicit actions and reconcile-detected out-of-band changes
   * (Fly restarting a machine, a crash, someone running `fly` by hand) — without
   * the latter the timeline silently lies. See docs/plans/observability-plan.md.
   */
  private async emit(
    rec: Pick<PodRecord, "id" | "ownerId">,
    type: PodEventType,
    meta?: Record<string, unknown>,
  ): Promise<void> {
    try {
      await this.store.appendEvent({
        id: randomUUID(),
        podId: rec.id,
        ownerId: rec.ownerId,
        type,
        at: new Date().toISOString(),
        meta: meta ?? null,
      });
    } catch (e) {
      this.log.warn("pod_event_append_failed", { id: rec.id, type, err: e });
    }
  }

  async launchPod(
    ownerId: string,
    environmentName: string,
    opts: LaunchOptions = {},
  ): Promise<PodRecord> {
    if (!isSafeName(environmentName)) {
      throw new ControlError(`invalid environment name: ${environmentName}`, "invalid");
    }
    const envDir = path.join(this.config.environmentsRoot, environmentName);

    // Resolve BEFORE provisioning — unknown/invalid env must have no side effects.
    let resolved;
    try {
      resolved = await resolveWithConfig(envDir);
    } catch (e) {
      throw new ControlError(
        `environment "${environmentName}" did not resolve: ${(e as Error).message}`,
        "invalid",
      );
    }

    // Validate launch-time secrets against what the env declares, BEFORE any
    // provisioning: only declared keys accepted; required ones must be non-blank.
    const given = this.validateLaunchSecrets(resolved.secrets, opts.secrets);
    // `generate: true` secrets the owner left blank get a random value (an app's first admin password).
    const made = resolved.secrets.filter((d) => d.generate && !given?.[d.key]).map((d) => [d.key, randomBytes(12).toString("hex")] as const);
    const secrets = given || made.length ? { ...given, ...Object.fromEntries(made) } : undefined;

    const id = await this.uniqueSlug();
    const name = opts.name?.trim().slice(0, 60) || null;

    // Effective lifecycle up front so a locked-env override is rejected BEFORE we
    // write anything. always-on pods never idle-sleep (keepAwake derived true).
    const lifecycle = this.effectiveLifecycle(resolved.lifecycle, opts.lifecycle);
    const alwaysOn = lifecycle === "always-on";

    // Compute tier (defaults to Small). diskGb starts at the tier's disk; it's
    // the grow-only high-water mark from here on.
    const size: PodSize = isPodSize(opts.size) ? opts.size : DEFAULT_POD_SIZE;

    // RAM budget: this pod's RAM must fit in the account's remaining allowance.
    // Checked BEFORE any write, so an over-budget launch has no side effects. Admins pass
    // ramCap: Infinity (never trips). Suspend a pod to free RAM (see accountRamUsage).
    // No cap from the caller ⇒ gate by default (owner, 2026-12-13): the shared no-card rule for a brand-new
    // account (0 past the card cutoff), never the old free budget. The web passes its real cap.
    if (opts.box && opts.box !== this.defaultName() && !this.config.providers?.[opts.box])
      throw new ControlError(`unknown box: ${opts.box}`, "invalid");
    const box = opts.box ?? (await this.placeNewPod(ownerId, size));
    await this.assertRamFits(ownerId, ramGbForSize(size), opts.ramCap ?? noCardRamGb(null, 0, new Date()), 0, box);

    // Agent(s) the user picked (multi-agent-plan.md slice 3). Constrain to what the
    // env declares (never trust the client to widen the roster); empty ⇒ null, which
    // falls back to the env's declared agents at spec-build time.
    const chosenAgents = (opts.agents ?? []).filter((a) => resolved.agents.includes(a));

    // Auth mode: the launch pick, else the env default. Persisted so wake/recreate keep it.
    const agentAuth: AgentAuth = opts.agentAuth ?? resolved.agentAuth;

    // Create the DB row FIRST — before the secrets it owns (pod_secrets FKs
    // pods.id) and before the machine — so the pod is durable and
    // URL-addressable the instant launch returns. It starts "provisioning";
    // background machine creation flips it to running (or error). No credential
    // injection — each pod does its own /login (opsx per-pod-login).
    const now = new Date().toISOString();
    const record: PodRecord = {
      id,
      ownerId,
      environmentName,
      name,
      codexDevices: null,
      status: "provisioning",
      region: this.config.region ?? "",
      keepAwake: alwaysOn,
      nonpaymentSuspendedAt: null,
      lifecycle,
      autoUpdate: "inherit",
      // Env-declared default (docs: first-10-customers wants a shareable landing
      // from launch; private surfaces gate themselves in-app). Owner can flip it.
      previewPublic: resolved.preview === "public",
      previewAppAuth: false, // set later by a backend flavor (e.g. T3 Code), never a launch default
      // BYO-repo (docs/plans/byo-repo-plan.md): the repo to clone into ~/work. The token
      // rides as a reserved encrypted pod-secret below, never on this row.
      githubRepo: opts.githubRepo?.trim() || null,
      agents: chosenAgents.length ? chosenAgents : null,
      agentAuth,
      authedAt: null,
      sessionUrl: null,
      authUrl: null,
      machineId: null,
      imageDigest: null,
      // Baselined by the first reconcile (no delivery — the pod boots with the current layer).
      configHash: null,
      relentlessHold: false,
      relentlessWake: false,
      relentlessAutopick: false,
      appWatch: true,
      appAutoUpdate: true,
      appUpdateCheckedAt: null,
      updatingSince: null,
      updateQueuedSince: null,
      updateStage: null,
      maintenanceKind: null,
      t3Control: false,
      t3Since: null,
      t3Stage: null,
      t3Connected: false,
      provider: box,
      size,
      diskGb: POD_TIERS[size].diskGb,
      // Self-host explicit sizing: carried on the row so provisionPending can apply it (and it
      // survives a provision retry). Omitted ⇒ null ⇒ unlimited.
      cpus: opts.cpus ?? null,
      memoryMb: opts.memoryMb ?? null,
      provisionAttempts: 0,
      provisionLeaseUntil: null,
      provisionError: null,
      walkthroughSeenAt: null,
      // A concrete position at the TOP of the owner's manual order — never null. A null position
      // used to mean "float above the manual order, sorted by status/recency", which made a new
      // card re-sort ITSELF as its status changed instead of staying where the owner left it.
      position: await this.nextTopPosition(ownerId),
      // Attribution (deeplink-onboarding). Re-sanitized here — never trust the caller.
      ref: sanitizeRef(opts.ref),
      createdAt: now,
      lastActiveAt: now,
    };
    const created = await this.store.create(record);
    await this.emit(created, "created", { environmentName, lifecycle });

    // Persist launch secrets now that the FK target exists — they survive wake
    // re-injection (DB = source of truth) and the provisioner re-reads them for
    // first-boot injection into /etc/podway/secrets.env.
    if (secrets && this.config.secretVault) {
      for (const [k, v] of Object.entries(secrets)) await this.config.secretVault.set(id, k, v);
    }
    // BYO-repo clone token: stored as a RESERVED encrypted pod-secret (same vault
    // as app secrets), so the async provisioner re-reads + injects it for init.sh's
    // first-boot clone — without the token ever touching the pod row or a log. The
    // reserved key is hidden from the dashboard's secret list.
    if (opts.githubRepo?.trim() && opts.githubToken && this.config.secretVault) {
      await this.config.secretVault.set(id, GH_CLONE_TOKEN_KEY, opts.githubToken);
    }
    if (opts.brief?.trim() && this.config.secretVault) {
      await this.config.secretVault.set(id, KICKOFF_BRIEF_KEY, Buffer.from(opts.brief.trim(), "utf8").toString("base64"));
    }

    // api-key mode: store the BYO key as the reserved PODWAY_AGENT_* secret (per the
    // primary agent), so it's injected into secrets.env and boot.ts maps it onto the
    // real key var. Kept off the pod row and out of the user's secret list.
    if (agentAuth === "api-key" && opts.agentApiKey && this.config.secretVault) {
      const primary = (chosenAgents[0] ?? resolved.agents[0]) as string;
      const reserved = AGENT_API_KEY_SECRET[primary];
      if (reserved) await this.config.secretVault.set(id, reserved, opts.agentApiKey);
    }

    // That's it — the row IS the job. A background worker (the gateway's
    // provisioner, or provisionPending in tests) claims it and builds the
    // machine. Durable and retryable: nothing is lost if this process restarts.
    return created;
  }

  /**
   * The provisioner worker tick (docs/runbooks/durable-provisioning-plan.md). Claims up to
   * `limit` pods stuck in "provisioning" (via a race-safe lease so multiple
   * gateway instances never double-build) and builds each. Returns the ids it
   * built (or attempted). Call it on a timer; it's also the test seam that
   * replaces the old in-web build.
   */
  /** Whether an environment still resolves on disk (its podway.yaml exists). Used
   * to fail a provision fast+clearly when an env was renamed/removed out from
   * under a live pod, instead of looping the retry budget on a raw ENOENT. */
  private async environmentExists(environmentName: string): Promise<boolean> {
    if (!isSafeName(environmentName)) return false;
    const yaml = path.join(this.config.environmentsRoot, environmentName, "podway.yaml");
    try {
      await access(yaml);
      return true;
    } catch {
      return false;
    }
  }

  async provisionPending(
    now = Date.now(),
    opts: { leaseMs?: number; backoffMs?: number; maxAttempts?: number; limit?: number } = {},
  ): Promise<string[]> {
    const leaseMs = opts.leaseMs ?? 120_000;
    const backoffMs = opts.backoffMs ?? 15_000;
    const maxAttempts = opts.maxAttempts ?? 3;
    const limit = opts.limit ?? 5;
    const claimed = await this.store.claimProvisioning(
      new Date(now).toISOString(),
      new Date(now + leaseMs).toISOString(),
      limit,
    );
    for (const rec of claimed) await this.buildClaimedPod(rec, { now, backoffMs, maxAttempts });
    return claimed.map((r) => r.id);
  }

  /** What a machine build needs, from durable state only (row + env + secrets). */
  private async createInput(rec: PodRecord, secrets: Record<string, string> | undefined): Promise<CreatePodInput> {
    const envDir = path.join(this.config.environmentsRoot, rec.environmentName);
    const base = await resolveWithConfig(envDir);
    const brief = secrets?.[KICKOFF_BRIEF_KEY] ? Buffer.from(secrets[KICKOFF_BRIEF_KEY], "base64").toString("utf8") : "";
    return {
      id: rec.id,
      owner: rec.ownerId,
      resolved: brief ? { ...base, kickoff: [base.kickoff, brief].filter(Boolean).join("\n\n") } : base,
      envDir,
      region: this.config.region,
      // The display name rides the pod-spec so in-pod surfaces (remote-control
      // session title) match what the user named the pod in the dashboard.
      name: rec.name ?? undefined,
      // BYO-repo: the repo to clone (from the durable row). The clone token is
      // already in `secrets` (reserved key), re-read + injected like any secret.
      githubRepo: rec.githubRepo ?? undefined,
      // The pod's chosen agent(s) (multi-agent-plan.md slice 3); undefined ⇒ the
      // provider falls back to the env's declared agents at spec build.
      agents: rec.agents ?? undefined,
      agentAuth: rec.agentAuth ?? undefined,
      secrets: secrets && Object.keys(secrets).length ? secrets : undefined,
    };
  }

  /** Build the machine for a pod already claimed by this worker. Reconstructs the
   * createPod inputs from durable state (env + secrets), so it's fully
   * recoverable, and createPod is idempotent by pod id (safe to re-run). */
  private async buildClaimedPod(
    rec: PodRecord,
    opts: { now: number; backoffMs: number; maxAttempts: number },
  ): Promise<void> {
    const prov = this.providerFor(rec.provider);
    // A machine that existed BEFORE this cycle (a re-provision / retry of a pod
    // that already booted) carries the user's data. Provisioning failure must
    // NEVER destroy it — the give-up cleanup below only ever removes a machine
    // THIS cycle created. (2026-07-24: a retry whose env had been renamed away
    // burned its attempts on ENOENT, hit give-up, and prov.destroy() wiped a live
    // week-old pod + its volume. Never again.)
    const hadPriorMachine = Boolean(rec.machineId);
    try {
      // A MISSING environment (renamed/removed out from under a live pod) is a
      // PERMANENT failure — retrying can't conjure the directory back. Fail fast
      // with a clear, actionable message instead of looping through the retry
      // budget and then destroying the machine.
      if (!(await this.environmentExists(rec.environmentName))) {
        this.log.error("pod_provision_env_missing", { id: rec.id, env: rec.environmentName });
        await this.store
          .update(rec.id, {
            status: "error",
            provisionError: envMissingMessage(rec.environmentName),
            provisionLeaseUntil: null,
          })
          .catch(() => undefined);
        return; // no retry, no destroy — the machine (if any) is left intact
      }
      const secrets = this.config.secretVault
        ? await this.config.secretVault.retrieveAll(rec.id).catch(() => undefined)
        : undefined;
      const alwaysOn = rec.lifecycle === "always-on";
      const info = await prov.createPod({
        ...(await this.createInput(rec, secrets)),
        // Sizing. Cloud builds at the pod's tier (CPU/RAM from `size`, disk = high-water mark).
        // Self-host (`local`) uses the owner's explicit `cpus`/`memoryMb` when set — else omits
        // them so the container is unlimited (the OSS default; LocalProvider's cpuMemArgs drops
        // absent limits). We never fold the tier into a local pod: an OSS "no limit" pick must
        // NOT inherit Small's 2-CPU cap. (self-host-pod-sizing)
        resources:
          rec.provider === "local"
            ? rec.cpus != null || rec.memoryMb != null
              ? {
                  cpus: rec.cpus ?? 0,
                  memoryGb: rec.memoryMb != null ? rec.memoryMb / 1024 : 0,
                  diskGb: rec.diskGb,
                }
              : undefined
            : resolveResources(rec.size, rec.diskGb),
        // If a previous attempt already built the machine, ADOPT it (consistent
        // by-id read) rather than letting the provider search an eventually-
        // consistent list and miss it — which is how a retry built a duplicate.
        knownMachineId: rec.machineId,
        // Persist the link the instant the machine exists, BEFORE the ~60s boot
        // wait, so a crash/retry in between can still find it.
        onMachineCreated: async (machineId) => {
          await this.store.update(rec.id, { machineId }).catch(() => undefined);
        },
      });
      if (alwaysOn) await prov.setKeepAwake(rec.id, true).catch(() => undefined);
      // The row may have been deleted while we built the machine — if so, undo.
      if (!(await this.store.get(rec.id))) {
        await prov.destroy(rec.id).catch(() => undefined);
        return;
      }
      const status = await this.liveStatus(rec.id, info.status, prov);
      await this.store.update(rec.id, {
        status,
        region: info.region,
        keepAwake: alwaysOn || info.keepAwake,
        // Belt-and-braces: onMachineCreated already wrote this for a fresh build,
        // but an ADOPTED machine (retry) never fires that callback.
        machineId: info.machineId ?? rec.machineId,
        imageDigest: info.imageDigest ?? null,
        provisionLeaseUntil: null,
        provisionError: null,
      });
      if (status === "running") await this.emit(rec, "running", { reason: "provisioned" });
      // A new pod boots on the app bundle baked into its image, which lags the current bundle between image
      // builds (democratic-tick, 2026-11-29: created on the 0.8.128 image while bundle 0.8.136 was current,
      // so it missed a shipped fix). Switch it once — detached, so provisioning never waits on it.
      if (status === "running") void this.bundleNewPod(rec.id);
      this.log.info("pod_provisioned", {
        id: rec.id,
        status,
        attempt: rec.provisionAttempts,
        machineId: info.machineId,
        adopted: Boolean(rec.machineId),
      });
    } catch (e) {
      const err = e instanceof Error ? e.message : String(e);
      if (rec.provisionAttempts >= opts.maxAttempts) {
        // Give up. Best-effort cleanup so a half-built machine/volume doesn't
        // leak — but ONLY for a machine THIS cycle was building from scratch. A
        // pod that already had a machine (hadPriorMachine) is a real, booted pod
        // with the user's data on its volume; destroying it on a transient
        // re-provision failure is catastrophic and irreversible.
        this.log.error("pod_provision_failed", {
          id: rec.id,
          err,
          attempts: rec.provisionAttempts,
          hadPriorMachine,
        });
        if (!hadPriorMachine) await prov.destroy(rec.id).catch(() => undefined);
        await this.store
          .update(rec.id, { status: "error", provisionError: err, provisionLeaseUntil: null })
          .catch(() => undefined);
      } else {
        // Retry: shorten the lease to a backoff so the next tick re-claims it.
        this.log.warn("pod_provision_retry", { id: rec.id, err, attempt: rec.provisionAttempts });
        await this.store
          .update(rec.id, {
            provisionError: err,
            provisionLeaseUntil: new Date(opts.now + opts.backoffMs).toISOString(),
          })
          .catch(() => undefined);
      }
    }
  }

  /**
   * ADMIN-SCOPED (backoffice fleet view) — deliberately NOT owner-scoped, unlike
   * every other read here. Callers must gate on requireAdmin(); the naming is the
   * warning. No reconcile: the fleet view must never touch pods just to render.
   */
  private fleetHealthCache: { at: number; rows: FleetHealthRow[]; signals: Record<string, FleetPodSignal> } | null = null;

  async listAllPods(): Promise<PodRecord[]> {
    return this.store.list();
  }

  /**
   * ADMIN-SCOPED: which pods need looking at, worst first.
   *
   * The per-pod drill-in tells you about a pod you ALREADY know is broken; nothing
   * told you WHICH pod to open. Every pod computes its own issues, so this is a
   * sweep of that — the difference between operating a fleet and hearing about
   * problems from users.
   *
   * Cached briefly: it reads every running pod, so an un-cached sweep would hit
   * the whole fleet on every page refresh. Reads are bounded in parallel for the
   * same reason. A pod that fails to answer is reported as unreachable rather than
   * dropped — silence is exactly the state an operator must see.
   */
  async adminFleetHealth(opts: { maxAgeMs?: number } = {}): Promise<FleetHealthRow[]> {
    const maxAge = opts.maxAgeMs ?? 30_000;
    const cached = this.fleetHealthCache;
    if (cached && Date.now() - cached.at < maxAge) return cached.rows;
    return (await this.sweepFleetHealth()).rows;
  }

  /** ADMIN-SCOPED: each running pod's live CPU/disk + signed-in agents, from the SAME cached sweep as
   * adminFleetHealth (one /healthz per pod, not a second pass). A pod that did not answer is absent. */
  async adminFleetSignals(opts: { maxAgeMs?: number } = {}): Promise<Record<string, FleetPodSignal>> {
    const cached = this.fleetHealthCache;
    if (cached && Date.now() - cached.at < (opts.maxAgeMs ?? 30_000)) return cached.signals;
    return (await this.sweepFleetHealth()).signals;
  }

  private async sweepFleetHealth(): Promise<{ rows: FleetHealthRow[]; signals: Record<string, FleetPodSignal> }> {
    const pods = (await this.store.list()).filter((p) => p.status === "running");
    const rows: FleetHealthRow[] = [];
    // A worker POOL, not a batched barrier — same fix, same reason as gatherLiveSignals: a batch
    // finishes at the pace of its SLOWEST member, and on a fleet sweep the slow pod is the norm.
    const CONCURRENCY = 6;
    type Probe = { pod: (typeof pods)[number]; health: PodHealth | null; reachable: boolean };
    const probes: Probe[] = new Array(pods.length);
    let nextPod = 0;
    const healthLane = async (): Promise<void> => {
      while (nextPod < pods.length) {
        const idx = nextPod++;
        const pod = pods[idx]!;
        try {
          probes[idx] = { pod, health: await this.providerFor(pod.provider).podHealth(pod.id), reachable: true };
        } catch {
          probes[idx] = { pod, health: null, reachable: false };
        }
      }
    };
    await Promise.all(
      Array.from({ length: Math.max(1, Math.min(CONCURRENCY, pods.length)) }, () => healthLane()),
    );
    {
      for (const r of probes) {
        if (!r.reachable) {
          rows.push({
            id: r.pod.id,
            name: r.pod.name,
            ownerId: r.pod.ownerId,
            environmentName: r.pod.environmentName,
            worst: "critical",
            issues: [
              {
                id: "unreachable",
                severity: "critical",
                title: "The pod isn't answering",
                detail: "It reports as running but its agent can't be reached.",
                fixable: false,
              },
            ],
          });
          continue;
        }
        const issues = r.health!.issues.filter((i) => i.severity !== "info");
        if (issues.length === 0) continue;
        rows.push({
          id: r.pod.id,
          name: r.pod.name,
          ownerId: r.pod.ownerId,
          environmentName: r.pod.environmentName,
          worst: issues.some((i) => i.severity === "critical") ? "critical" : "warn",
          issues,
        });
      }
    }
    const order = { critical: 0, warn: 1 } as const;
    rows.sort((a, b) => order[a.worst] - order[b.worst] || a.id.localeCompare(b.id));
    const signals: Record<string, FleetPodSignal> = {};
    for (const r of probes) {
      if (!r.reachable || !r.health) continue;
      const authed = (id: string) => {
        const a = r.health!.agents.find((x) => x.id === id);
        return a ? a.authed && !a.loginExpired && !a.needsReauth : null;
      };
      signals[r.pod.id] = { usage: r.health.usage ?? null, claude: authed("claude-code"), codex: authed("codex") };
    }
    this.fleetHealthCache = { at: Date.now(), rows, signals };
    return { rows, signals };
  }

  /**
   * Record that PODWAY, not the owner, did something to this pod.
   *
   * Admin actions delegate to the owner-scoped methods, so their events were
   * indistinguishable from the owner's own — we could suspend, update, roll back
   * or delete someone's pod and they had no way to know it was us. If we are
   * comfortable doing it, we should be comfortable saying it; if we are not
   * comfortable saying it, that is the signal not to do it.
   */
  private async markAdminAction(rec: PodRecord, action: string): Promise<void> {
    await this.emit(rec, "admin_action", { action, at: new Date().toISOString() });
  }

  /** OWNER-SCOPED: what Podway did to this pod. Deliberately narrow — the owner
   * gets the actions taken ON their pod, not our whole lifecycle log. */
  async podAdminActions(
    ownerId: string,
    id: string,
  ): Promise<{ action: string; at: string }[]> {
    await this.owned(ownerId, id);
    const events = await this.store.listEvents(id).catch(() => []);
    return events
      .filter((e) => e.type === "admin_action")
      .map((e) => ({
        action: typeof e.meta?.action === "string" ? e.meta.action : "changed something",
        at: typeof e.meta?.at === "string" ? e.meta.at : e.at,
      }))
      .sort((a, b) => b.at.localeCompare(a.at));
  }

  /** ADMIN-SCOPED: the whole lifecycle log, folded into usage by the caller. */
  async listAllEvents(): Promise<PodEvent[]> {
    return this.store.listEvents();
  }

  /**
   * ADMIN-SCOPED: machine truth straight from the provider. Returns one entry per
   * MACHINE, so a pod with duplicates appears more than once — that's how the
   * fleet view detects the duplicate-provision bug and orphaned machines.
   */
  async listProviderPods(): Promise<PodInfo[]> {
    const all = await this.provider.listPods();
    for (const [name, p] of Object.entries(this.config.providers ?? {})) {
      if (name === this.defaultName()) continue;
      all.push(...(await p.listPods().catch(() => [] as PodInfo[])));
    }
    return all;
  }

  /** ADMIN-SCOPED: host-level stats for every self-hosted box (Incus). Fly has no
   * box concept and is skipped. Pod display names are enriched from the DB (the
   * provider knows only instance ids). */
  async getBoxStats(): Promise<BoxStats[]> {
    const recs = new Map((await this.store.list()).map((p) => [p.id, p]));
    const providers = new Set<SandboxProvider>([
      this.provider,
      ...Object.values(this.config.providers ?? {}),
    ]);
    const boxes: BoxStats[] = [];
    for (const p of providers) {
      if (typeof p.boxStats !== "function") continue;
      const b = await p.boxStats().catch(() => null);
      if (!b) continue;
      for (const pod of b.pods) {
        const r = recs.get(pod.id);
        pod.name = r?.name ?? null;
        // The provider only guesses a tier from limits.memory (it called a 16 GB pod "Large"); the
        // record holds the real size.
        if (r?.size) pod.size = r.size;
      }
      boxes.push(b);
    }
    return boxes;
  }

  // --- ADMIN-SCOPED pod control ---
  // These act on ANY pod regardless of owner. The web layer gates them behind
  // requireAdmin(); here we resolve the pod's REAL owner and delegate to the
  // owner-scoped method, so lifecycle events stay attributed to the actual owner
  // (not the admin) and there's one code path per action, not two.

  /** ADMIN-SCOPED: read any pod by id (for the backoffice drill-in view). */
  async adminGetPod(id: string): Promise<PodRecord> {
    return this.ownedByAnyone(id);
  }
  /** ADMIN-SCOPED: one pod's lifecycle events (newest fold uses live status). */
  async adminPodEvents(id: string): Promise<PodEvent[]> {
    return this.store.listEvents(id);
  }
  /** OWNER-SCOPED: the owner's own pod's activity, for the cockpit timeline + banner. */
  async podEvents(ownerId: string, id: string): Promise<PodEvent[]> {
    await this.owned(ownerId, id);
    return this.store.listEvents(id);
  }

  /** Dismiss a pod's incident banner (the OOM/crash notice) durably — server-side, so
   * it stays dismissed across devices and reloads. Owner-scoped, and the event must
   * belong to the named pod. */
  async dismissIncident(ownerId: string, podId: string, eventId: string): Promise<void> {
    await this.owned(ownerId, podId);
    const events = await this.store.listEvents(podId);
    const target = events.find((e) => e.id === eventId);
    if (!target) return;
    // "Dismiss" means "I've seen the trouble on this pod up to now" — clear the WHOLE pile,
    // not one banner at a time. Two things stack it: (1) cgroup v2 propagates one OOM kill up
    // every ancestor cgroup, so a single kill lands as several oom_killed events at the same
    // instant; (2) a pod that keeps OOMing over hours accrues many separate incidents. Before,
    // one dismiss cleared only the ±10s sibling cluster, so a pod that had crashed 3 times made
    // the owner dismiss + reload three times. Now one click dismisses every undismissed
    // banner-worthy incident at or before the target's time. A genuinely NEW incident afterward
    // is newer than this dismiss, so it still surfaces (owner won't miss a recurring problem).
    const cutoff = new Date(target.at).getTime();
    const pile = events.filter((e) => {
      if (e.dismissedAt) return false;
      if (new Date(e.at).getTime() > cutoff) return false; // keep anything newer than what they saw
      const inc = classifyEvent(e.type, e.meta);
      return inc.unplanned && inc.severity !== "info"; // banner-worthy = warn/critical incidents
    });
    for (const e of pile) await this.store.dismissEvent(e.id);
  }
  /** ADMIN-SCOPED: one pod's derived usage, reconciled against its live status. */
  async adminPodUsage(id: string): Promise<PodUsage | null> {
    const rec = await this.ownedByAnyone(id);
    return usageForPod(await this.store.listEvents(id), Date.now(), rec.status);
  }
  /** ADMIN-SCOPED: live resource metrics (CPU/mem/disk/net) for oversight. Null
   * when the pod isn't running or its agent is unreachable. This is RESOURCE data
   * off the pod-agent's /metrics — never the user's terminal/session content. */
  async adminPodMetrics(id: string, windowMs?: number): Promise<MetricsSnapshot | null> {
    const rec = await this.ownedByAnyone(id);
    if (rec.status !== "running") return null;
    return this.providerFor(rec.provider)
      .fetchMetrics(id, windowMs)
      .catch(() => null);
  }
  /** ADMIN-SCOPED: which of the pod's declared secrets are SET (never the values)
   * — a support signal ("did they add their API key?"). */
  async adminListSecrets(id: string): Promise<SecretStatus[]> {
    const rec = await this.ownedByAnyone(id);
    const declared = await this.declaredSecrets(rec.environmentName);
    const setKeys = this.config.secretVault
      ? new Set(await this.config.secretVault.listKeys(id))
      : new Set<string>();
    const out: SecretStatus[] = declared.map((d) => ({
      key: d.key,
      description: d.description,
      required: d.required,
      set: setKeys.has(d.key),
      url: d.url,
      declared: true,
    }));
    const declaredKeys = new Set(declared.map((d) => d.key));
    for (const k of setKeys) {
      if (RESERVED_SECRET_KEYS.has(k)) continue; // reserved plumbing, not a user secret
      if (!declaredKeys.has(k))
        out.push({ key: k, description: null, required: false, set: true, url: null, declared: false });
    }
    return out;
  }
  /** ADMIN-SCOPED: wake any pod. */
  async adminWake(id: string): Promise<PodRecord> {
    const rec = await this.ownedByAnyone(id);
    // An operator's choice: the account budget does not apply (the box's own limit still does).
    const out = await this.wake(rec.ownerId, id, { ramCap: Infinity });
    await this.markAdminAction(rec, "resume");
    return out;
  }
  /** ADMIN-SCOPED: sleep any pod. */
  async adminSleep(id: string): Promise<PodRecord> {
    const rec = await this.ownedByAnyone(id);
    const out = await this.sleep(rec.ownerId, id);
    await this.markAdminAction(rec, "suspend");
    return out;
  }
  /** ADMIN-SCOPED: destroy any pod. */
  async adminDestroy(id: string): Promise<void> {
    const rec = await this.ownedByAnyone(id);
    // Marked BEFORE the delete: afterwards there is no pod to attach it to.
    await this.markAdminAction(rec, "delete");
    return this.destroy(rec.ownerId, id);
  }
  /** ADMIN-SCOPED: apply an image to any pod (update, or roll back to a prior digest).
   * Awaits completion — the backoffice caller wants the resulting record, and it
   * isn't holding a user-facing navigation open the way the cockpit action was. */

  /**
   * Stamp a whole batch as QUEUED before any of it starts.
   *
   * A bulk update recreates pods ONE AT A TIME, so the last pod in a 24-pod batch waits roughly 36
   * minutes at ~90s each. Before this, that wait was invisible: the queued pods looked completely
   * normal and still offered "Update available", so an owner could open the cockpit, start editing,
   * and have the pod flip to "Updating" underneath them mid-change.
   *
   * Stamping UP FRONT (not per-pod as the loop reaches it) is the point: the batch queue used to
   * live only in one web process's memory, so a restart mid-batch stranded the remainder with
   * nothing recorded anywhere. On the row it is durable, visible, and resumable.
   *
   * Best-effort per pod: a row that cannot be stamped must not stop the batch from running.
   */

  /**
   * How many pods are still QUEUED ahead of this one — derived, never stored.
   *
   * A stored position would have to be rewritten on every row each time the batch advanced; this is
   * one pass over the queued rows. Returns null when this pod is not queued, so a caller can tell
   * "not waiting" apart from "next".
   */
  async queueAheadOf(id: string): Promise<number | null> {
    const rec = await this.store.get(id).catch(() => null);
    if (!rec?.updateQueuedSince) return null;
    const mine = Date.parse(rec.updateQueuedSince);
    const all = await this.store.list().catch(() => [] as PodRecord[]);
    return all.filter((p) => {
      if (p.id === id || !p.updateQueuedSince) return false;
      const t = Date.parse(p.updateQueuedSince);
      // Same-batch rows share a stamp to the millisecond, so fall back to id order for a stable,
      // non-arbitrary tiebreak rather than counting the whole batch as "ahead" of everyone.
      return t < mine || (t === mine && p.id < id);
    }).length;
  }

  async markUpdateQueue(ids: string[]): Promise<void> {
    const at = new Date().toISOString();
    for (const id of ids) {
      await this.store.update(id, { updateQueuedSince: at, updateWhenIdleSince: null }).catch((e) => {
        this.log.warn("mark_update_queued_failed", { podId: id, err: String(e) });
      });
    }
  }

  /**
   * Clear the queued stamp for pods the batch will never reach — it finished, threw, or the caller
   * gave up. Without this a pod abandoned mid-batch stays locked out of its own cockpit forever,
   * which is a worse failure than the interruption the stamp exists to prevent.
   */
  async clearUpdateQueue(ids: string[]): Promise<void> {
    for (const id of ids) {
      await this.store.update(id, { updateQueuedSince: null }).catch(() => undefined);
    }
  }

  async adminUpdatePodImage(id: string, image: string): Promise<PodRecord> {
    const rec = await this.ownedByAnyone(id);
    this.refuseWithoutMachine(rec);
    await this.emit(rec, "update_started", { to: image });
    // The owner sees "Podway updated this pod" — including a ROLLBACK, which is
    // the one they are least likely to expect and most likely to notice.
    await this.markAdminAction(
      rec,
      image === rec.imageDigest ? "reinstall the same image" : "change the pod's image",
    );
    return this.runPodImageUpdate(rec, id, image);
  }

  /**
   * ADMIN-SCOPED: resize any pod.
   *
   * "Memory is near the ceiling" is a support ticket, and an operator who can
   * suspend, update, roll back and delete but NOT resize has to hand the one
   * actually-useful remedy back to the user.
   *
   * It changes what the owner is billed, so it is audited like every other admin
   * action — the owner sees "Podway changed this pod's size to large" in their own
   * activity list. An unexplained bill change is worse than the problem it fixes.
   */
  async adminResize(id: string, size: PodSize): Promise<PodRecord> {
    const rec = await this.ownedByAnyone(id);
    if (rec.size === size) return rec;
    const out = await this.resizePod(rec.ownerId, id, size);
    // The owner's own words, not the tier id: "changed this pod's size to l" is a
    // sentence nobody outside this codebase can read.
    await this.markAdminAction(rec, `change the pod's size to ${POD_TIERS[size].label}`);
    return out;
  }

  /**
   * ADMIN-SCOPED diagnostics — the alternative to giving support a shell.
   *
   * A shell on someone's pod is unbounded: their source, their `gh` token, the
   * secrets in their environment, and their agent's session transcripts, which are
   * the most private thing on the box. Worse, it is unauditable in CONTENT — we can
   * record that an operator opened a terminal, never what they read.
   *
   * This is the bounded trade: named sections describing the MACHINE, collected by
   * a script whose boundary is written down (pod-base/podway-doctor). It is audited
   * as an admin action, because the owner should know support looked.
   */
  async adminPodReport(id: string): Promise<DiagnosticReport> {
    const rec = await this.ownedByAnyone(id);
    const report = await this.providerFor(rec.provider).podReport(id);
    await this.markAdminAction(rec, "collect diagnostics from this pod");
    return report;
  }

  /** ADMIN-SCOPED doctor: check freely, apply SAFE fixes (audited), never invasive —
   * replacing a user's files is theirs to decide, even with a backup. */
  async adminRunDoctor(id: string, mode: "check" | "safe"): Promise<DoctorReport> {
    const rec = await this.ownedByAnyone(id);
    const report = await this.runDoctor(rec.ownerId, id, mode);
    if (mode === "safe" && report.issues.some((i) => i.fixed)) {
      await this.markAdminAction(rec, "run doctor and apply safe repairs");
    }
    return report;
  }

  /** ADMIN-SCOPED: respawn the pod's primary agent in its window (the pod-agent's `/agent/restart`, the
   * same endpoint `podway-agent-restart` calls). The conversation resumes via the boot command's
   * --continue. Audited. Returns what the pod reported, never assumes success. */
  async adminRestartAgent(id: string): Promise<{ ok: boolean; error?: string }> {
    const rec = await this.ownedByAnyone(id);
    if (rec.status !== "running") throw new ControlError("the pod must be running to restart its agent", "invalid");
    const r = await this.providerFor(rec.provider).exec(id, [
      "bash",
      "-lc",
      "curl -fsS -m 30 -X POST -H 'content-type: application/json' --data '{}' http://127.0.0.1:8080/agent/restart",
    ]);
    let out: { ok: boolean; error?: string } = { ok: false, error: "the pod agent did not answer" };
    if (r.exitCode === 0 && r.stdout.trim()) {
      try {
        const parsed = JSON.parse(r.stdout) as { ok?: unknown; error?: unknown };
        if (typeof parsed.ok === "boolean") out = { ok: parsed.ok, ...(typeof parsed.error === "string" ? { error: parsed.error } : {}) };
      } catch {
        // Unparsable body: report the honest failure above.
      }
    }
    await this.markAdminAction(rec, "restart the agent");
    return out;
  }

  /** Resolve a pod by id with NO ownership check (admin path). Throws not_found. */
  private async ownedByAnyone(id: string): Promise<PodRecord> {
    const record = await this.store.get(id);
    if (!record) throw new ControlError(`pod ${id} not found`, "not_found");
    return record;
  }

  /** Stable display order for the pods list. `listByOwner` has no ORDER BY, so the
   * DB returns physical/heap order that reshuffles on every row UPDATE (markActive
   * on terminal use, the idle sweep, status flips) — cards jumped on every refresh.
   * Sort so a card moves only on a real state change:
   *   1. status rank — errors on top (they need you), then active, then suspended,
   *      then teardown; 2. lastActiveAt DESC — most-recently-active first, so the
   *      order MATCHES the "active X ago" the card shows (sorting by an invisible
   *      key, createdAt, read as random); 3. id (stable tiebreak).
   * lastActiveAt only changes on real activity (terminal use or the agent working),
   * so cards stay put otherwise. (Minor: a rare maintenance-wake also bumps it — see
   * 0audit; separating that would also make the "active X ago" label exact.) */
  private static readonly STATUS_RANK: Record<PodStatus, number> = {
    error: 0,
    running: 1,
    provisioning: 1,
    waking: 1,
    suspended: 2,
    destroying: 3,
    gone: 4,
  };
  private sortForDisplay(pods: PodRecord[]): PodRecord[] {
    const rank = (s: PodStatus) => PodService.STATUS_RANK[s] ?? 1;
    // The dashboard is MANUALLY ordered. Every pod now gets a real `position` at creation
    // (see `nextTopPosition` — a new pod is placed ABOVE the existing ones), so the first
    // branch is the normal path and a card NEVER moves on its own.
    //
    // The null branches below are legacy-only: rows created before positions were assigned at
    // creation. They still sort above placed pods (unchanged, so an existing dashboard doesn't
    // jump), but note the ordering among them is deliberately NO LONGER status-ranked — status
    // rank meant a null-position card physically REORDERED ITSELF as its pod went
    // Working → Waiting → Idle, which is what the owner saw as "cards jumping to the top"
    // (2026-08-27). Recency alone is stable enough for the shrinking legacy set, and the 0049
    // migration backfills these so the branch stops being reachable at all.
    return [...pods].sort((a, b) => {
      if (a.position != null && b.position != null)
        return a.position - b.position || a.id.localeCompare(b.id);
      if (a.position != null) return 1;
      if (b.position != null) return -1;
      return (
        b.lastActiveAt.localeCompare(a.lastActiveAt) || // most-recently-active first (matches the card's "active X ago")
        a.id.localeCompare(b.id)
      );
    });
  }

  /**
   * The `position` a NEWLY created pod should take so it lands at the TOP of the owner's
   * hand-ordered dashboard — one below the current minimum (positions are a plain ordering key,
   * so negatives are fine and avoid renumbering every other row on every launch).
   *
   * Why assign at creation at all: a null position used to mean "float above the manual order and
   * sort by status/recency", so a brand-new pod appeared on top but ALSO kept re-sorting itself as
   * its status changed — the owner's manual order was never actually authoritative. Giving the pod
   * a concrete position keeps the "new pods on top" behaviour while making it STICK.
   */
  private async nextTopPosition(ownerId: string): Promise<number> {
    const placed = (await this.store.listByOwner(ownerId))
      .map((p) => p.position)
      .filter((p): p is number => p != null);
    return placed.length ? Math.min(...placed) - 1 : 0;
  }

  /**
   * Persist the owner's hand-ordered dashboard: `orderedIds` is the COMPLETE order
   * as dropped (position = index). Ids not owned by the caller are ignored, and
   * owned pods missing from the list keep their old position — a stale client
   * can't scramble a list it didn't see.
   */
  async setPodOrder(ownerId: string, orderedIds: string[]): Promise<void> {
    const owned = new Set((await this.store.listByOwner(ownerId)).map((p) => p.id));
    let i = 0;
    for (const id of orderedIds) {
      if (!owned.has(id)) continue;
      await this.store.update(id, { position: i++ });
    }
  }

  /**
   * How many of an account's slots are in use, and its cap.
   *
   * A pod occupies slots (by size) UNLESS it is suspended — a suspended pod has freed
   * its compute, so the slots are available for another pod (and resuming it needs them
   * back). error/gone pods hold nothing. This is the single source the guards and the UI
   * both read, so "3 / 4 used" on the dashboard and a launch refusal can never disagree.
   */
  async accountRamUsage(
    ownerId: string,
    cap = ACCOUNT_RAM_GB,
  ): Promise<{ usedGb: number; capGb: number; pods: { id: string; size: PodSize; ramGb: number }[] }> {
    const pods = await this.store.listByOwner(ownerId);
    const active = pods.filter((p) => p.status !== "suspended" && p.status !== "error" && p.status !== "gone");
    const detail = active.map((p) => ({ id: p.id, size: p.size, ramGb: ramGbForSize(p.size) }));
    return { usedGb: detail.reduce((n, p) => n + p.ramGb, 0), capGb: cap, pods: detail };
  }

  /**
   * Throw a `capacity_limit` ControlError if the account can't fit `addGb` more RAM.
   * `excludeGb` is the RAM the target pod ALREADY contributes to the current tally
   * (0 for a new launch or a suspended pod being resumed; its old RAM for a resize), so
   * the check reads used − excludeGb + addGb. A cap of Infinity (admins) never trips.
   */
  private async assertRamFits(
    ownerId: string,
    addGb: number,
    cap: number,
    excludeGb = 0,
    boxName?: string | null,
    boxFullMessage = "Podway is at capacity right now. Try a smaller size, or try again later.",
  ): Promise<void> {
    // The box limit applies to everyone, admins included — the hardware does not know who you are.
    // Each box is gated on its own pods (multi-box-us); with one box every pod is on it.
    const box = this.boxOf(boxName);
    const boxCap = this.boxCap(box);
    if (boxCap !== undefined && Number.isFinite(boxCap)) {
      const boxTotal = (await this.boxPromisedGb(box)) - excludeGb + addGb;
      if (boxTotal > boxCap) {
        this.log.warn("box_capacity_refused", { ownerId, addGb, boxTotal, boxCap, box });
        throw new ControlError(boxFullMessage, "capacity_limit",
        );
      }
    }
    if (!Number.isFinite(cap)) return;
    const { usedGb } = await this.accountRamUsage(ownerId, cap);
    const total = usedGb - excludeGb + addGb;
    if (total > cap) {
      throw new ControlError(
        `This would use ${total} GB of your ${cap} GB. Suspend a pod to free memory, or contact support for more.`,
        "capacity_limit",
      );
    }
  }

  async listPods(ownerId: string): Promise<PodRecord[]> {
    const pods = await this.store.listByOwner(ownerId);
    // Reconcile only pods mid-transition (usually 0–1) so the dashboard reflects
    // real agent-reachability without hitting the provider for every pod. A
    // RUNNING pod that's logged in but has no session URL yet is still
    // onboarding: the boot greeter enables remote control with NO client
    // watching, so nothing streamed the URL through the gateway — poll /healthz
    // to capture it and let the wizard reach "Ready" (stops once sessionUrl is set).
    const transient = pods.filter(
      (p) =>
        p.status === "waking" ||
        p.status === "provisioning" ||
        // Onboarding (no session URL yet) — pull auth state. Not gated on authedAt, so a self-host
        // captures the PRE-login sign-in URL too (the gateway would have pushed it in cloud).
        (p.status === "running" && p.sessionUrl === null),
    );
    if (transient.length === 0) return this.sortForDisplay(pods);
    // Bounded: a page never waits on a slow pod. A FROZEN guest makes Incus's state call take ~4 s
    // (t3tt, 2026-09-29), and every dashboard/billing load sat on skeletons for it. Wait up to
    // LIST_RECONCILE_BUDGET_MS; slower reconciles finish in the background and the page's own
    // refresh shows them.
    const work = Promise.all(transient.map((p) => this.bestEffort("reconcile", p.id, () => this.reconcile(p.id))));
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([work, new Promise<void>((r) => (timer = setTimeout(r, LIST_RECONCILE_BUDGET_MS)))]);
    clearTimeout(timer);
    return this.sortForDisplay(await this.store.listByOwner(ownerId));
  }

  /** Ids of every running pod, for the gateway's control-socket sweep. Ownership is
   * not relevant here — the gateway maintains a socket to each running pod regardless
   * of who owns it, the same way it proxies any pod's terminal. */
  /** The owner of a pod, for routing a pod-initiated relay request to their relay. */
  async ownerOf(id: string): Promise<string | null> {
    return (await this.store.get(id).catch(() => null))?.ownerId ?? null;
  }

  /** A pod's owner-chosen display name, for gateway-authoritative attribution (relay
   * dashboard, incident alerts). Null when unset — callers fall back to the slug/id. */
  async nameOf(id: string): Promise<string | null> {
    return (await this.store.get(id).catch(() => null))?.name ?? null;
  }

  async listRunningIds(): Promise<string[]> {
    // Filtered in the DB, not in memory: this runs on a timer forever, and
    // store.list() grows with every pod ever created, including destroyed ones.
    return (await this.store.listByStatus(["running"])).map((p) => p.id);
  }

  /**
   * Pods whose status is worth re-checking against the provider.
   *
   * Incus pods are never reconciled on a timer today — every reconcile is triggered by
   * someone looking at a page. So a crashed pod keeps reading "running" and a recovered
   * one keeps reading "suspended", and everything downstream (the control sweep, fleet
   * health) inherits that staleness. This is the input to a periodic sweep that fixes
   * it. Terminal states are excluded — there is nothing to learn about a pod that is
   * gone.
   */
  async listReconcilableIds(): Promise<string[]> {
    return (
      await this.store.listByStatus(["running", "suspended", "waking", "provisioning"])
    ).map((p) => p.id);
  }

  async getPod(ownerId: string, id: string): Promise<PodRecord> {
    const rec = await this.owned(ownerId, id);
    // "waking" only settles to running/suspended via reconcile. listPods does it
    // for the dashboard, but single-pod reads (the cockpit page, the gateway's
    // waitRunning poll) previously showed a stale "waking…" until some OTHER
    // surface reconciled — the live bug where the cockpit sat on waking while
    // the dashboard already said running. Reconcile it here too. Also reconcile a
    // running pod still onboarding (logged in, no session URL yet) so the cockpit
    // page captures the greeter's remote-control URL and advances to "Ready".
    if (needsReconcile(rec)) return this.reconcileOnce(rec.id).catch(() => rec);
    return rec;
  }

  /**
   * getPod for the gateway's HOT PATHS (every preview request, every terminal connect): the DB
   * record, never a live provider check. getPod reconciles an onboarding pod (no session URL yet —
   * most app pods), and on a far box (Phoenix from Frankfurt) that cost several ~150 ms round trips
   * per request: 7-12 s per preview (2026-12-13). Here the same reconcile runs in the background,
   * one per pod at a time, and the caller answers from what the DB says now.
   */
  async podStatus(ownerId: string, id: string): Promise<PodRecord> {
    const rec = await this.owned(ownerId, id);
    if (needsReconcile(rec)) this.reconcileOnce(rec.id).catch(() => undefined);
    return rec;
  }

  /** One reconcile per pod in flight, however many callers ask for it. */
  private readonly reconcileInflight = new Map<string, Promise<PodRecord>>();
  private reconcileOnce(id: string): Promise<PodRecord> {
    let p = this.reconcileInflight.get(id);
    if (!p) {
      p = this.reconcile(id).finally(() => this.reconcileInflight.delete(id));
      this.reconcileInflight.set(id, p);
    }
    return p;
  }

  async wake(ownerId: string, id: string, opts: { ramCap?: number } = {}): Promise<PodRecord> {
    const rec = await this.owned(ownerId, id);
    if (rec.maintenanceKind === "move") throw new ControlError("This pod is moving to another server. It will be back in a few minutes.", "invalid");
    // Resuming a suspended pod reclaims its RAM — it must still fit the budget. The pod
    // is suspended (0 in the tally now), so we just add its size back. Admins pass Infinity.
    // A suspended pod resumes on its OWN box (its disk lives there) — no fallback; a full box says so plainly.
    await this.assertRamFits(ownerId, ramGbForSize(rec.size), opts.ramCap ?? ACCOUNT_RAM_GB, 0, rec.provider, BOX_FULL_RESUME);
    if (await this.machineDropped(rec)) {
      const claimed = await this.claimRebuild(id);
      // The owner's click starts at once, like their single Update; it still counts as a running recreate.
      if (claimed) void this.box(rec.provider).gate.run(`resume:${id}`, () => this.rebuildMachine(claimed), { bypass: true });
      return claimed ?? this.owned(ownerId, id); // null = another resume is already building it
    }
    try {
      await this.providerFor(rec.provider).wake(id);
    } catch (e) {
      // The machine sweep took this pod between the check above and the start: resume it the other way.
      if (await this.machineDropped(rec)) return this.wake(ownerId, id);
      throw e;
    }
    // The machine is starting but the pod-agent isn't reachable yet — hold
    // "waking" rather than lying "running". reconcile flips it once it answers.
    return this.store.update(id, {
      status: "waking",
      machineDroppedAt: null, // it started, so it has its machine (the sweep's delete was refused)
      lastActiveAt: new Date().toISOString(),
    });
  }

  async sleep(ownerId: string, id: string): Promise<PodRecord> {
    const rec = await this.owned(ownerId, id);
    // Suspend kills the running agent, so give it a chance to leave a handoff note
    // first. Best-effort and time-boxed — requestHandoff never throws and never
    // outlives its budget, so the suspend behaves exactly as it did before.
    await requestHandoff({ provider: this.providerFor(rec.provider), podId: id, log: this.log });
    const info = await this.providerFor(rec.provider).sleep(id);
    const updated = await this.store.update(id, { status: info.status });
    await this.emit(rec, "suspended", { reason: "manual" });
    return updated;
  }

  /**
   * Free-pod offer guardrail (owner, 2026-10-08): the account's free pod (up to `offerGb`) may be
   * suspended after FREE_POD_IDLE_MS with no activity; the owner resumes it like any suspended pod. Only
   * that one free pod — paid pods are never touched. Returns the suspended pod id, or null.
   */
  async suspendIdleFreePod(ownerId: string, offerGb: number, idleMs = FREE_POD_IDLE_MS, now = Date.now()): Promise<string | null> {
    const running = (await this.listPods(ownerId)).filter((p) => p.status === "running");
    const freeId = freePodId(running.filter((p) => isPodSize(p.size)).map((p) => ({ podId: p.id, size: p.size as PodSize })), offerGb);
    const pod = running.find((p) => p.id === freeId);
    if (!pod) return null;
    const live = (await this.ownerLiveSignals(ownerId).catch(() => [])).find((l) => l.id === pod.id);
    if (!freePodIdle(pod.lastActiveAt, live?.agentIdleMs ?? null, now, idleMs)) return null;
    await this.sleep(ownerId, pod.id);
    this.log.info("free_pod_idle_suspend", { podId: pod.id, ownerId });
    return pod.id;
  }

  /**
   * Suspend a pod because its owner's account is delinquent (the non-payment safety net). Marks the
   * pod with `nonpaymentSuspendedAt` so the sweep can later resume EXACTLY these — never a pod the
   * owner suspended by hand. Idempotent: a pod already suspended for non-payment is left as-is.
   * By id (no owner scoping — a system action). Returns true if it suspended a running pod.
   */
  async suspendForNonpayment(id: string): Promise<boolean> {
    const rec = await this.store.get(id);
    if (!rec) return false;
    if (rec.nonpaymentSuspendedAt) return false; // already ours
    if (rec.status === "suspended" || rec.status === "error" || rec.status === "gone") {
      // Not running — just mark it so a later resume knows non-payment gated it.
      await this.store.update(id, { nonpaymentSuspendedAt: new Date().toISOString() });
      return false;
    }
    await requestHandoff({ provider: this.providerFor(rec.provider), podId: id, log: this.log });
    const info = await this.providerFor(rec.provider).sleep(id);
    await this.store.update(id, {
      status: info.status,
      nonpaymentSuspendedAt: new Date().toISOString(),
    });
    await this.emit(rec, "suspended", { reason: "nonpayment" });
    return true;
  }

  /**
   * Resume a pod that the non-payment safety net suspended, once the account is no longer delinquent.
   * No-op unless the pod carries the `nonpaymentSuspendedAt` marker, so a manually-suspended pod is
   * never woken by this. RAM is free (the pod was just suspended), so no budget check. By id.
   */
  async resumeFromNonpayment(id: string): Promise<boolean> {
    const rec = await this.store.get(id);
    if (!rec || !rec.nonpaymentSuspendedAt) return false;
    if (rec.status === "suspended" && (await this.machineDropped(rec))) {
      // Queued, not bypassed: one payment can resume many pods. Claimed only when its turn comes, so a restart
      // while it waits leaves the pod suspended, and the owner's Resume works.
      void this.box(rec.provider).gate.run(`resume:${id}`, async () => {
        const claimed = await this.claimRebuild(id);
        if (claimed) await this.rebuildMachine(claimed);
      });
    } else if (rec.status === "suspended") {
      await this.providerFor(rec.provider).wake(id);
      await this.store.update(id, {
        status: "waking",
        machineDroppedAt: null,
        nonpaymentSuspendedAt: null,
        lastActiveAt: new Date().toISOString(),
      });
    } else {
      // Was marked but not actually asleep — just clear the marker.
      await this.store.update(id, { nonpaymentSuspendedAt: null });
    }
    return true;
  }

  // --- A suspended pod without a machine (suspend-archive step 1) ---

  /** Whether this pod's machine was removed. Asks again for a pod whose row was read just before the sweep. */
  private async machineDropped(rec: PodRecord): Promise<boolean> {
    if (!this.providerFor(rec.provider).rebuildPod) return false;
    return Boolean((await this.store.get(rec.id))?.machineDroppedAt);
  }

  private refuseWithoutMachine(rec: PodRecord): void {
    if (rec.machineDroppedAt) throw new ControlError("This pod gets the newest version when you resume it.", "invalid");
  }

  /** Remove the machine (never the home) of pods suspended for `minAgeMs` or longer: one at a time, at most
   * `limit` deletes or errors per run, `only` = these pod ids alone. Returns the ids whose machine is gone. System op. */
  async dropSuspendedMachines(opts: { minAgeMs: number; limit: number; only?: ReadonlySet<string>; now?: number }): Promise<string[]> {
    const now = opts.now ?? Date.now();
    const dropped: string[] = [];
    // ponytail: `limit` pods that error on every run would hold back the rest; skip them by last try if it happens.
    let tried = 0;
    for (const rec of await this.store.listByStatus(["suspended"])) {
      if (tried >= opts.limit) break;
      if (opts.only && !opts.only.has(rec.id)) continue;
      if (rec.machineDroppedAt || rec.updatingSince || rec.updateQueuedSince || rec.maintenanceKind) continue;
      const prov = this.providerFor(rec.provider);
      if (rec.provider === "local" || !prov.dropMachine || !prov.rebuildPod) continue;
      const since = await this.suspendedSince(rec);
      if (since === null || now - since < opts.minAgeMs) continue;
      // A resume builds from the environment: without it this pod could not come back.
      if (!(await this.createInput(rec, undefined).catch(() => null))) {
        this.log.warn("machine_drop_skipped_no_env", { podId: rec.id, env: rec.environmentName });
        continue;
      }
      // Recorded BEFORE the delete: a crash in between must read "may be missing", never "gone".
      if (!(await this.store.updateSuspended(rec.id, { machineDroppedAt: new Date(now).toISOString() }))) continue;
      const ok = await prov.dropMachine(rec.id).catch((e) => {
        this.log.warn("machine_drop_failed", { podId: rec.id, err: String(e) });
        tried++;
        return false;
      });
      if (ok) {
        tried++;
        // No machine = no image or bundle to be behind (a resume uses the current one). Guarded: a resume may
        // already be building.
        await this.store.updateSuspended(rec.id, { imageDigest: null, bundleId: null });
        await this.emit(rec, "machine_dropped");
        this.log.info("machine_dropped", { podId: rec.id });
        dropped.push(rec.id);
        continue;
      }
      // Clear the mark only when the machine is known to be there. ponytail: if the box cannot answer, the mark
      // stays and this pod is not tried again; its resume still works (it adopts the machine).
      const info = await prov.getPod(rec.id).catch(() => null);
      const cur = await this.store.get(rec.id);
      if (info && info.status !== "gone" && cur && !cur.updatingSince) await this.store.update(rec.id, { machineDroppedAt: null });
    }
    return dropped;
  }

  /** When this pod was last suspended (ms), or null when the log cannot say (no such event, or the pod ran
   * after it). Then the suspend is recorded now, so the clock starts late, never early. */
  private async suspendedSince(rec: PodRecord): Promise<number | null> {
    const last = (await this.store.listEvents(rec.id))
      .filter((e) => e.type === "suspended" || e.type === "sleeping" || e.type === "running")
      .pop();
    if (last && last.type !== "running") return Date.parse(last.at);
    await this.emit(rec, "suspended", { reason: "reconciled" });
    return null;
  }

  /** Take a suspended pod for ONE machine build; null when it is not suspended or something else has it. */
  private claimRebuild(id: string): Promise<PodRecord | null> {
    const now = new Date().toISOString();
    return this.store.updateSuspended(id, {
      status: "waking", // counts against the RAM budgets from now on
      updatingSince: now,
      maintenanceKind: "resume",
      lastActiveAt: now,
      ...this.opStartPatch("resume", "recreate"),
    });
  }

  /** Build the machine of a claimed pod on its kept home. Never rejects. */
  private async rebuildMachine(rec: PodRecord): Promise<void> {
    const id = rec.id;
    const prov = this.providerFor(rec.provider);
    try {
      // Not swallowed: a pod without its secrets must not look healthy.
      const secrets = this.config.secretVault ? await this.config.secretVault.retrieveAll(id) : undefined;
      const info = await prov.rebuildPod!({
        ...(await this.createInput(rec, secrets)),
        resources: resolveResources(rec.size, rec.diskGb),
        relentlessHold: rec.relentlessHold,
        // What the owner changed after launch; the rest of the spec comes from the environment.
        specPatch: {
          lifecycle: rec.lifecycle,
          previewPublic: rec.previewPublic,
          previewAppAuth: rec.previewAppAuth,
          relentless: relentlessSpec(rec),
        },
        onStage: (stage) => {
          const key = stepForProviderStage(stage);
          if (key) void this.opStep(id, key, "active");
        },
      });
      if (rec.keepAwake) await prov.setKeepAwake(id, true).catch(() => undefined);
      const status = await this.liveStatus(id, info.status, prov);
      await this.opDrain(id);
      const cur = await this.store.get(id);
      if (!cur || cur.status === "destroying") {
        // Deleted while it was being built.
        await prov.sleep(id).catch(() => undefined);
        await prov.dropMachine?.(id).catch(() => undefined);
        return;
      }
      await this.store.update(id, {
        status,
        machineDroppedAt: null,
        nonpaymentSuspendedAt: null,
        updatingSince: null,
        updateStage: null,
        maintenanceKind: null,
        machineId: info.machineId ?? rec.machineId,
        // Set = the old machine was still there and was started again, with the image it had.
        imageDigest: rec.imageDigest ?? info.imageDigest ?? null,
        configHash: null, // the build delivered the current layer; reconcile records it
        sessionUrl: null, // the old agent session is dead
      });
      await this.opFinish(id, "ok");
      await this.emit(rec, "machine_rebuilt");
      if (status === "running") {
        await this.emit(rec, "running", { reason: "resumed" });
        void this.bundleNewPod(id);
      }
    } catch (e) {
      await this.rebuildFailed(rec, e, "failed");
    }
  }

  /** The build failed: the pod is suspended as before, its home is untouched, and Resume works again. */
  private async rebuildFailed(rec: PodRecord, e: unknown, outcome: OperationOutcome): Promise<void> {
    const error = (e as Error)?.message ?? String(e);
    this.log.error("machine_rebuild_failed", { podId: rec.id, err: e });
    await this.opDrain(rec.id);
    const cur = await this.store.get(rec.id).catch(() => null);
    // Deleted meanwhile, or a newer resume owns the pod.
    if (!cur || cur.status === "destroying" || cur.operation?.id !== rec.operation?.id || !cur.updatingSince) return;
    await this.opFinish(rec.id, outcome, error);
    await this.store
      .update(rec.id, {
        status: "suspended",
        machineDroppedAt: rec.machineDroppedAt ?? new Date().toISOString(),
        updatingSince: null,
        updateStage: null,
        maintenanceKind: null,
      })
      .catch((err) => this.log.error("machine_rebuild_fail_write_failed", { podId: rec.id, err }));
    await this.emit(rec, "resume_failed", { error });
    await this.config.onResumeFailed?.(rec).catch(() => undefined);
  }

  async setKeepAwake(ownerId: string, id: string, keepAwake: boolean): Promise<PodRecord> {
    const rec = await this.owned(ownerId, id);
    await this.providerFor(rec.provider).setKeepAwake(id, keepAwake);
    return this.store.update(id, { keepAwake });
  }

  /**
   * Change a pod's compute tier (owner-scoped). CPU/RAM come from the new size
   * and may move down; disk is grow-only, so the pod keeps `max(current, new)`
   * — a Large→Medium resize retains the 40 GB disk. Applied with a brief suspend
   * (the provider stops → reconfigures → starts), so a running pod cold-restarts
   * and the agent resumes via `claude --continue`. Only from a settled state
   * (running/suspended); throws otherwise so we never resize mid-build.
   */
  /**
   * Start a resize and RETURN, like startPodImageUpdate.
   *
   * resizePod awaited the whole stop→patch→start, which is minutes. The row was
   * marked in-flight correctly the entire time and no surface ever saw it: the
   * server action didn't return, so the page didn't re-render until the resize was
   * already over. The owner watched a pod that said "Running" while it was down,
   * with no progress — reported live 2026-07-29. Progress needs the call to come
   * back first; that is the whole difference between this and the update path.
   */
  async startPodResize(
    ownerId: string,
    id: string,
    size: PodSize,
    opts: { ramCap?: number } = {},
  ): Promise<void> {
    const rec = await this.owned(ownerId, id);
    if (rec.status !== "running" && rec.status !== "suspended") {
      throw new ControlError(`pod ${id} can't be resized while ${rec.status}`, "invalid");
    }
    // No-op only when nothing changes: same size AND the disk already has that size's amount. "Grow disk"
    // sends the SAME size to bring an older, smaller disk up to the tier (ogo.co.il prod stayed at 40 GB
    // after the owner clicked it, 2026-10-20) — resizePod grows the disk to max(current, tier).
    if (rec.size === size && (rec.diskGb ?? 0) >= POD_TIERS[size].diskGb) return;
    // A running pod counts against the budget at its CURRENT size; resizing it swaps that
    // RAM for the new size's — so a resize UP must still fit. A suspended pod counts as 0
    // now, so its RAM is re-checked when it resumes, not here.
    if (rec.status === "running") {
      await this.assertRamFits(
        ownerId,
        ramGbForSize(size),
        opts.ramCap ?? ACCOUNT_RAM_GB,
        ramGbForSize(rec.size),
        rec.provider,
      );
    }
    await this.store.update(id, {
      updatingSince: new Date().toISOString(),
      maintenanceKind: "resize",
      ...this.opStartPatch("resize", rec.status === "running" ? "handoff" : "resize"),
    });
    await this.emit(rec, "resize_started", { size });
    void this.resizePod(ownerId, id, size, { alreadyMarked: true }).catch(async (e) => {
      this.log.error("resize_pod_failed", { podId: id, err: e });
      await this.store
        .update(id, { updatingSince: null, updateStage: null, maintenanceKind: null })
        .catch(() => undefined);
      await this.emit(rec, "resize_failed", { error: (e as Error)?.message ?? String(e) });
    });
  }

  async resizePod(
    ownerId: string,
    id: string,
    size: PodSize,
    opts: { alreadyMarked?: boolean } = {},
  ): Promise<PodRecord> {
    const rec = await this.owned(ownerId, id);
    if (rec.status !== "running" && rec.status !== "suspended") {
      throw new ControlError(`pod ${id} can't be resized while ${rec.status}`, "invalid");
    }
    // Disk never shrinks (ZFS/volumes can't, and it's the durable quota).
    const diskGb = Math.max(rec.diskGb, POD_TIERS[size].diskGb);
    const resources = resolveResources(size, diskGb);

    // A resize STOPS AND RESTARTS the pod, so it is a maintenance window like an
    // update. The transient row fields are the same ones the update path uses,
    // because the surfaces already render one state per pod from them; maintenanceKind
    // is what tells them to say "Resizing" rather than "Updating".
    if (!opts.alreadyMarked) {
      await this.store.update(id, {
        updatingSince: new Date().toISOString(),
        maintenanceKind: "resize",
        ...this.opStartPatch("resize", rec.status === "running" ? "handoff" : "resize"),
      });
      await this.emit(rec, "resize_started", { size, diskGb });
    }
    // A resize cold-restarts the pod and kills the agent mid-task, exactly like an update
    // — so it gets the same treatment. Only for a RUNNING pod: a suspended one has no live
    // agent to hand off, and no reachable machine to leave a note on (it already handed off
    // when it was suspended). Both are best-effort and time-boxed; neither can fail the
    // resize. The handoff wait is covered by the "Resizing…" progress the cockpit renders.
    if (rec.status === "running") {
      const provider = this.providerFor(rec.provider);
      const handoff = await requestHandoff({ provider, podId: id, log: this.log });
      await this.opStep(id, "handoff", handoff.outcome === "written" ? "done" : "skipped", handoff.reason);
      // …and leave a note so the resumed agent learns its NEW resources (disk = the pod's
      // real diskGb, since a resize-down keeps the larger disk).
      await writeResizeNote({
        provider,
        podId: id,
        label: POD_TIERS[size].label,
        cpus: resources.cpus,
        memoryGb: resources.memoryGb,
        diskGb: resources.diskGb,
        at: new Date().toISOString(),
        log: this.log,
      });
    }
    try {
      // A resize recreates the machine exactly like an update does, so it shares the ceiling —
      // gating only updates would let a wave of resizes saturate the box unnoticed.
      // No machine to resize: the next resume builds it (and grows the disk) at the size recorded here.
      const resizeMachine = () =>
        this.providerFor(rec.provider).resize(id, resources, (stage) => {
          const key = stepForProviderStage(stage);
          if (key) void this.opStep(id, key, "active");
        });
      const info = rec.machineDroppedAt ? { status: rec.status } : await this.box(rec.provider).gate.run(`resize:${id}`, resizeMachine);
      await this.opDrain(id);
      const updated = await this.store.update(id, {
        size,
        diskGb,
        status: info.status,
        updatingSince: null,
        updateStage: null,
        maintenanceKind: null,
      });
      await this.opFinish(id, "ok");
      await this.emit(rec, "resized", { size, diskGb });
      return updated;
    } catch (e) {
      // Clear the flag on failure or the pod is stuck reading "Resizing" forever.
      await this.opDrain(id);
      await this.store
        .update(id, { updatingSince: null, updateStage: null, maintenanceKind: null })
        .catch(() => undefined);
      await this.opFinish(id, "failed", (e as Error)?.message ?? String(e));
      await this.emit(rec, "resize_failed", { error: (e as Error)?.message ?? String(e) });
      throw e;
    }
  }

  /**
   * Self-host LIVE resize: change a running local pod's CPU/memory caps in place via the provider's
   * `docker update` — no cold restart, no agent handoff, no data loss (unlike the tier resize above,
   * which is a maintenance window). Raising/changing a limit applies instantly. REMOVING a limit
   * (back to unlimited) is refused: it needs a container recreate, which would wipe a volume-less
   * self-host pod (0audit). Persists the new `cpus`/`memoryMb` on the row so metrics + the picker
   * reflect it.
   */
  async resizePodLive(
    ownerId: string,
    id: string,
    sizing: { cpus?: number | null; memoryMb?: number | null },
  ): Promise<PodRecord> {
    const rec = await this.owned(ownerId, id);
    if (rec.provider !== "local") {
      throw new ControlError("live resize is only for self-host (local) pods", "invalid");
    }
    if (rec.status !== "running") {
      throw new ControlError(`pod ${id} can't be resized while ${rec.status} — start it first`, "invalid");
    }
    const cpus = sizing.cpus ?? null;
    const memoryMb = sizing.memoryMb ?? null;
    // Refuse dropping an existing limit (limited → unlimited): docker can't unset a running
    // container's memory limit, and a recreate would destroy the pod (no persistent volume).
    if ((rec.cpus != null && cpus == null) || (rec.memoryMb != null && memoryMb == null)) {
      throw new ControlError(
        "removing a CPU or memory limit needs a pod recreate, which would wipe a self-host pod's data — keep a positive value, or recreate the pod to go unlimited",
        "invalid",
      );
    }
    // Both already unlimited and staying unlimited → nothing to apply.
    if (cpus == null && memoryMb == null) return rec;
    const resources = {
      cpus: cpus ?? 0,
      memoryGb: memoryMb != null ? memoryMb / 1024 : 0,
      diskGb: rec.diskGb,
    };
    await this.providerFor(rec.provider).resize(id, resources); // docker update (positive caps only)
    const updated = await this.store.update(id, { cpus, memoryMb });
    await this.emit(rec, "resized", { cpus, memoryMb }).catch(() => undefined);
    return updated;
  }

  /** The effective launch lifecycle: a locked env forces its default (and rejects a
   * differing override); otherwise the caller's choice, else the env default. */
  private effectiveLifecycle(
    env: { default: LifecyclePolicy; locked: boolean },
    requested: LifecyclePolicy | undefined,
  ): LifecyclePolicy {
    if (env.locked) {
      if (requested && requested !== env.default) {
        throw new ControlError(`this environment requires the "${env.default}" lifecycle`, "invalid");
      }
      return env.default;
    }
    if (requested && !LIFECYCLE_POLICIES.includes(requested)) {
      throw new ControlError(`invalid lifecycle: ${requested}`, "invalid");
    }
    return requested ?? env.default;
  }

  /** Change a pod's lifecycle policy (owner-scoped). Rejected when the pod's env
   * locks its lifecycle. `always-on` derives keepAwake true (never idle-sleep,
   * synced to the provider); every other policy derives false. */
  async setLifecycle(ownerId: string, id: string, lifecycle: LifecyclePolicy): Promise<PodRecord> {
    const rec = await this.owned(ownerId, id);
    if (!LIFECYCLE_POLICIES.includes(lifecycle)) {
      throw new ControlError(`invalid lifecycle: ${lifecycle}`, "invalid");
    }
    // Enforce the env's lock (UI can be bypassed).
    const resolved = await resolveWithConfig(
      path.join(this.config.environmentsRoot, rec.environmentName),
    ).catch(() => null);
    if (resolved?.lifecycle.locked && lifecycle !== resolved.lifecycle.default) {
      throw new ControlError(
        `this environment's lifecycle is locked to "${resolved.lifecycle.default}"`,
        "invalid",
      );
    }
    const keepAwake = lifecycle === "always-on";
    const provider = this.providerFor(rec.provider);
    await provider.setKeepAwake(id, keepAwake).catch(() => undefined);
    const updated = await this.store.update(id, { lifecycle, keepAwake });
    // The agent reads lifecycle from the spec to tell the owner what persists/sleeps —
    // push it so that guidance isn't stuck on the launch-time policy. Best-effort.
    await provider.patchPodSpec?.(id, { lifecycle }).catch(() => undefined);
    return updated;
  }

  /** Set a pod's display name (owner-scoped). Empty/whitespace → null (falls back
   * to the slug). Trimmed and length-capped. DB-only. */
  async setName(ownerId: string, id: string, name: string): Promise<PodRecord> {
    const rec = await this.owned(ownerId, id);
    const trimmed = name.trim().slice(0, 60);
    const updated = await this.store.update(id, { name: trimmed || null });
    // podName drives the in-pod remote-control/session title; push it so a rename isn't
    // stuck on the launch-time name until the pod is recreated. Best-effort.
    await this.providerFor(rec.provider)
      .patchPodSpec?.(id, { podName: trimmed || null })
      .catch(() => undefined);
    return updated;
  }

  /**
   * Add a SECOND agent of a different type to a live pod (multi-agent slice 3).
   *
   * Additive on purpose — the provider spawns it in its own window rather than
   * recreating the instance, so the agent already working in this pod keeps its
   * session. Recreating would kill the very session the user is adding a partner to.
   *
   * Constraints, all enforced here rather than in the UI:
   *  - different TYPE only (at most one claude-code + one codex). Two of a type share
   *    that CLI's config AND ~/work, and would race.
   *  - must be declared by the pod's environment.
   *  - idempotent: adding an agent the pod already runs is a no-op, never a 2nd spawn.
   */
  async addAgent(ownerId: string, id: string, agent: string): Promise<PodRecord> {
    if (agent !== "claude-code" && agent !== "codex") {
      throw new ControlError(`unknown agent: ${agent}`, "invalid");
    }
    const rec = await this.owned(ownerId, id);
    // A pod whose row predates per-pod agent recording has agents = null/[] while
    // still RUNNING its environment's primary. Treating that as "no agents" made
    // the add REPLACE the primary rather than join it: the record became ["codex"],
    // the cockpit lost Claude's card entirely and offered to "add" the agent the
    // pod was already running (live find: cheerful-donkey-6bc4, 2026-07-29).
    // So seed from the environment when the record is empty.
    let current = rec.agents ?? [];
    if (current.length === 0) {
      const seedDir = path.join(this.config.environmentsRoot, rec.environmentName);
      const seeded = await resolveWithConfig(seedDir).catch(() => null);
      current = seeded?.agents?.length ? [seeded.agents[0]] : [];
    }
    // Idempotent AND healing: when the DB already lists the agent, still ask the
    // provider — pod-side the spawn is idempotent by window name, so this is a
    // no-op when the window exists and a REPAIR when it was lost (e.g. a pod
    // updated before spec.agents was kept current; live find, pod "ttt"). The
    // early return here left the UI with no way to fix a DB-says-yes /
    // pod-says-no divergence.
    if (current.includes(agent)) {
      if (rec.status === "running") {
        const prov = this.providerFor(rec.provider);
        if (typeof prov.addAgent === "function") await prov.addAgent(id, agent);
      }
      return rec;
    }

    const envDir = path.join(this.config.environmentsRoot, rec.environmentName);
    const resolved = await resolveWithConfig(envDir).catch(() => null);
    if (!resolved) {
      throw new ControlError(`environment "${rec.environmentName}" did not resolve`, "invalid");
    }
    if (!resolved.agents.includes(agent)) {
      throw new ControlError(
        `environment "${rec.environmentName}" does not offer ${agent}`,
        "invalid",
      );
    }
    if (rec.status !== "running") {
      throw new ControlError("the pod must be running to add an agent", "invalid");
    }

    const prov = this.providerFor(rec.provider);
    if (typeof prov.addAgent !== "function") {
      throw new ControlError("this pod's provider cannot add an agent", "invalid");
    }
    await prov.addAgent(id, agent);
    const updated = await this.store.update(id, { agents: [...current, agent] });
    await this.emit(rec, "agent_added", { agent });
    return updated;
  }

  /**
   * Switch a pod that is still in first-time set-up to another agent, without deleting it (the Connect
   * step's "ChatGPT (Codex)"; 3 owners deleted a working pod only to change the AI account, 2026-10-31).
   * Adds the agent like addAgent (same env/running/provider rules), then makes it the pod's ONLY listed
   * agent, so set-up, the cockpit and the next rebuild all treat it as the primary. Refused once anything
   * signed in — a connected agent is never dropped. ponytail: the unsigned Claude window keeps running
   * pod-side until the next update rebuilds the pod from the new agent list.
   */
  async switchAgent(ownerId: string, id: string, agent: string): Promise<PodRecord> {
    const rec = await this.owned(ownerId, id);
    if (rec.authedAt || rec.sessionUrl) {
      throw new ControlError("this pod is already connected; add the agent instead", "invalid");
    }
    if (rec.agents?.[0] === agent && rec.agents.length === 1) return rec;
    await this.addAgent(ownerId, id, agent);
    // authUrl cleared: it held the OLD agent's sign-in link, which is never the new agent's code.
    return this.store.update(id, { agents: [agent as AgentCli], authUrl: null });
  }

  /** Turn the pod's recent watchdog repairs into pod events, once each. */
  /**
   * Drain what a pod learned about fetching, and push back the fleet's plan.
   *
   * Rides the reconcile poll that already runs, for the same reason repairs do: the
   * pod never calls us, so nothing here needs a per-pod credential. Best-effort
   * throughout — a pod that cannot be reached simply keeps its buffer and its
   * last plan, and both are designed to degrade rather than fail.
   */
  private async exchangeFetchMemory(rec: PodRecord, prov: SandboxProvider): Promise<void> {
    if (!this.fetchMemory) return;
    if (typeof prov.drainFetchReports === "function") {
      const reports = await prov.drainFetchReports(rec.id).catch(() => []);
      for (const r of reports) {
        // One bad row must not discard a whole pod's drain.
        await this.fetchMemory
          .record(rec.ownerId, r.domain, r.rung as never, r.outcome as never)
          .catch(() => undefined);
      }
    }
    if (typeof prov.pushFetchPlan === "function") {
      // The whole table, not a delta: it is small (domain, rung, outcome) and a pod
      // that missed a push would otherwise carry a silently partial plan.
      // Single-sourced with the control socket via FetchMemory.fleetPlan.
      const plan = await this.fetchMemory.fleetPlan(rec.ownerId, 500).catch(() => ({ domains: {} }));
      // Captured first: the optional method is narrowed by the guard above, and that narrowing
      // does not survive into a closure.
      const push = prov.pushFetchPlan.bind(prov);
      await this.bestEffort("push_fetch_plan", rec.id, () => push(rec.id, plan));
    }
  }

  /**
   * Drain a pod's message outbox and route each message to a recipient IN THE SAME
   * OWNER'S FLEET, as pending.
   *
   * Rides the reconcile poll for the same reason fetch-memory does: the pod never calls
   * us, so nothing here needs a per-pod credential. The sender is attributed from the
   * drained pod (`rec.id`) — the outbox line's own claim of who it is from is ignored,
   * so a pod cannot forge its identity. A recipient outside the owner's fleet (a foreign
   * pod, or one that does not exist) is dropped: never routed, never leaked. Best-effort
   * throughout — an unreachable pod keeps its outbox for a later poll.
   */
  /** Drain the pod's bug-report outbox into PodReports; confirm (delete the batch) only after ingest
   * succeeded — the same at-least-once contract as messages, with the report id as the idempotency key. */
  private async collectReports(rec: PodRecord, prov: SandboxProvider): Promise<void> {
    const reports = this.config.podReports;
    if (!reports) return;
    const lines = await drainJsonl(prov, rec.id, REPORTS_OUTBOX);
    if (lines.length === 0) return;
    await reports.ingest(rec.id, rec.ownerId, lines);
    await confirmDrain(prov, rec.id, REPORTS_OUTBOX);
  }

  /**
   * `podway secrets push` (pod-secrets): drain the pod's push outbox and copy each named secret from THIS
   * pod's vault into another pod of the same owner, vault → vault. The source is the drained pod (`rec`),
   * never a field of the line, and the line carries a key NAME only — the value never leaves the server.
   * Each outcome goes back to the source as a podway message (`secretpush_<id>`), which the CLI waits for.
   * Needs agentMessages (the result channel) and the vault: web's PodService has neither drain, so only the
   * gateway (cloud) and `podway serve` (self-host) handle pushes.
   */
  private async exchangeSecretPushes(rec: PodRecord, prov: SandboxProvider): Promise<void> {
    if (!this.agentMessages || !this.config.secretVault) return;
    const lines = await drainJsonl(prov, rec.id, SECRET_PUSH_OUTBOX).catch(() => [] as Record<string, unknown>[]);
    if (lines.length === 0) return;
    let allHandled = true;
    for (const l of lines) {
      try {
        await this.pushSecretFromPod(rec, prov, l);
      } catch (e) {
        allHandled = false; // transient (DB): keep the batch, retry next pass; the result id dedupes
        this.log.warn("secret_push_failed", { podId: rec.id, err: (e as Error).message });
      }
    }
    if (allHandled) await confirmDrain(prov, rec.id, SECRET_PUSH_OUTBOX).catch(() => undefined);
  }

  /** One push line from `src`'s outbox. Every outcome is written to the pod's results file (the waiting CLI
   * reads it — a busy agent defers inbox delivery, so the CLI cannot wait on the inbox) AND routed as a
   * podway message, for when the CLI stopped waiting. */
  private async pushSecretFromPod(src: PodRecord, prov: SandboxProvider, l: Record<string, unknown>): Promise<void> {
    const msgs = this.agentMessages!;
    const vault = this.config.secretVault!;
    const id = typeof l.id === "string" && /^[A-Za-z0-9-]{1,64}$/.test(l.id) ? l.id : null;
    if (!id) return; // malformed: nothing to answer to
    const msgId = `secretpush_${id}`;
    if (await msgs.lastSystemNotice(src.id, msgId)) return; // already handled (at-least-once re-drain)
    const key = typeof l.key === "string" ? l.key : "";
    const to = typeof l.to === "string" ? l.to : "";
    const replace = l.replace === true;
    const reply = async (ok: boolean, body: string) => {
      await msgs.route({ id: msgId, ownerId: src.ownerId, fromPod: SYSTEM_SENDER, toPod: src.id, body });
      const b64 = Buffer.from(JSON.stringify({ id, ok, message: body }) + "\n", "utf8").toString("base64");
      const f = SECRET_PUSH_RESULTS;
      await podExec(prov, src.id, `mkdir -p /home/dev/.podway; printf %s '${b64}' | base64 -d >> '${f}'; tail -n 100 '${f}' > '${f}.tmp' && mv '${f}.tmp' '${f}'`);
    };
    const refuse = (why: string) => reply(false, `Secret push refused${key ? ` (${key.slice(0, 64)})` : ""}: ${why}`);

    // ponytail: in-memory per process — a gateway restart resets the window; fine for "a few per minute".
    const now = Date.now();
    const recent = (this.secretPushTimes.get(src.id) ?? []).filter((t) => now - t < 60_000);
    if (recent.length >= SECRET_PUSH_PER_MIN) {
      this.secretPushTimes.set(src.id, recent);
      { await refuse(`rate limit — at most ${SECRET_PUSH_PER_MIN} pushes a minute. Try again in a minute.`); return; }
    }
    this.secretPushTimes.set(src.id, [...recent, now]);

    if (!/^[A-Z][A-Z0-9_]*$/.test(key)) { await refuse("the key must be UPPER_SNAKE_CASE."); return; }
    if (/^PODWAY_/.test(key) || RESERVED_SECRET_KEYS.has(key)) { await refuse(`${key} is a reserved platform secret.`); return; }
    const fleet = (await this.store.listByOwner(src.ownerId))
      .filter((p) => p.id !== src.id && p.status !== "gone" && p.status !== "destroying");
    const res = resolvePodRef(fleet.map<PodRef>((p) => ({ id: p.id, name: p.name })), to);
    if (res.kind === "none") { await refuse(`none of your other pods matches "${to.slice(0, 80)}". See: podway msg pods`); return; }
    if (res.kind === "ambiguous") {
      { await refuse(`"${to.slice(0, 80)}" matches ${res.candidates.map((c) => c.name ?? c.id).join(", ")} — use the exact slug.`); return; }
    }
    const dst = fleet.find((p) => p.id === res.id)!;
    const value = await vault.retrieve(src.id, key);
    if (value === null) { await refuse(`this pod does not have ${key} — you can only push a secret this pod holds.`); return; }
    const replaced = (await vault.listKeys(dst.id)).includes(key);
    if (replaced && !replace) {
      { await refuse(`${podLabel(dst)} already has ${key}. Re-run with --replace to overwrite it (only if the owner said so).`); return; }
    }
    await this.setSecret(src.ownerId, dst.id, key, value); // owner-scoped; pushed live if running
    const meta = { key, replaced };
    await this.emit(src, "secret_pushed", { ...meta, to: dst.id, toName: dst.name ?? null });
    await this.emit(dst, "secret_received", { ...meta, from: src.id, fromName: src.name ?? null });
    this.log.info("secret_pushed", { podId: src.id, to: dst.id, key, replaced }); // never the value
    await this.config.onSecretPushed?.({ from: src, to: dst, key, replaced }).catch(() => undefined);
    const pickup =
      dst.status === "running"
        ? `It has it now: its agent loads it with source <(podway secrets env) (its dev server restarts on its own).`
        : `It is ${dst.status}; the value is applied when it next starts.`;
    await reply(true, `Pushed ${key} to ${podLabel(dst)}${replaced ? ", replacing its value" : ""}. ${pickup}`);
  }

  private async exchangeMessages(rec: PodRecord, prov: SandboxProvider): Promise<void> {
    if (!this.agentMessages) return;
    // Keep the pod's fleet roster fresh so `podway msg pods` and the CLI's local
    // resolution have something to work from — pushed, because the pod has no outbound
    // credential (same rail as the fetch-plan).
    await this.rosterFor(rec.ownerId)
      .then((fleet) => pushFleetRoster(prov, rec.id, fleet))
      .catch(() => undefined);

    const outbox = await drainOutbox(prov, rec.id).catch(() => [] as OutboxLine[]);
    // Resolve against the owner's OTHER pods (never yourself), the full fleet minus self.
    const fleet = (await this.store.listByOwner(rec.ownerId).catch(() => []))
      .filter((p) => p.id !== rec.id && p.status !== "gone" && p.status !== "destroying")
      .map<PodRef>((p) => ({ id: p.id, name: p.name }));
    // Ack-based drain: only delete the batch once EVERY line is durably handled. A line that
    // throws (transient DB error) leaves the batch in `.draining` so the next reconcile re-emits
    // it — the message-id PK makes the already-recorded ones no-ops. This is what stops a "queued"
    // message being lost when the insert fails after the drain.
    let allHandled = true;
    // Recipients that got a freshly-routed message this pass — delivered to IMMEDIATELY below
    // instead of waiting for each recipient's OWN reconcile cycle (which halved perceived latency:
    // a message used to cross two ~90s sweeps — the sender's drain and the recipient's deliver).
    const routedTo = new Set<string>();
    for (const line of outbox) {
      try {
        const res = resolvePodRef(fleet, line.to);
        if (res.kind !== "ok") {
          // Ambiguous or unknown: tell the sender rather than dropping silently.
          await this.bounce(rec, line, res, fleet);
          continue;
        }
        // Rate guard: throttle a sender→recipient pair that exceeds the cap in the window,
        // so two autonomous agents cannot ping-pong unbounded. Bounce so the sender knows.
        const since = new Date(Date.now() - MSG_RATE_WINDOW_MS);
        const recent = await this.agentMessages.pairCountSince(rec.ownerId, rec.id, res.id, since);
        if (recent >= MSG_PAIR_CAP) {
          await this.bounceRate(rec, line, res.id);
          continue;
        }
        const created = line.at ? new Date(line.at) : undefined;
        await this.agentMessages.route({
          id: line.id,
          ownerId: rec.ownerId,
          fromPod: rec.id,
          toPod: res.id,
          body: line.body,
          createdAt: created && !Number.isNaN(created.getTime()) ? created : undefined,
        });
        routedTo.add(res.id);
      } catch (e) {
        if (e instanceof InvalidMessage) {
          // PERMANENT failure (body too long / malformed) — it will NEVER route, so retrying only
          // wedges the pod's ENTIRE outbox forever: a >4000-char message re-failed every drain poll,
          // never confirmed, and blocked all of the pod's subsequent sends (makore→first10, 2026-08-25).
          // Bounce it to the sender and count it HANDLED so the batch can be confirmed and move on.
          await this.bounceInvalid(rec, line, e.message).catch(() => undefined);
          this.log.warn("msg_route_bounced_invalid", { podId: rec.id, reason: e.message });
          continue;
        }
        // TRANSIENT failure (e.g. a DB insert) — withhold the ack and retry the whole batch next pass.
        allHandled = false;
        this.log.warn("msg_route_failed", { podId: rec.id, err: (e as Error).message });
      }
    }
    // Every line landed (routed or bounced) → safe to remove the drained batch. If not, leave it
    // for the next pass (re-emit + PK-dedup). Nothing to ack when there was no batch.
    if (outbox.length && allHandled) await confirmDrain(prov, rec.id).catch(() => undefined);

    // Delivery: this pod is running and being reconciled, so wake it with anything pending FOR it.
    await this.deliverPendingTo(rec, prov);

    // Deliver-on-route: a pod we JUST routed a message to shouldn't have to wait for its own
    // reconcile cycle — attempt delivery now, in this same pass. Best-effort and idempotent: a busy
    // recipient still defers (stays pending, delivered on its next wake), a suspended one is skipped
    // (its wake delivers). Never the sender itself. This is the latency win, not a semantics change.
    for (const toId of routedTo) {
      if (toId === rec.id) continue;
      const target = await this.store.get(toId).catch(() => null);
      if (target && target.status === "running") {
        await this.deliverPendingTo(target).catch(() => undefined);
      }
    }
  }

  /** The owner's pods with their agents, as chat sees them (agents[0] = the main agent). */
  private async chatFleet(ownerId: string): Promise<ChatFleetPod[]> {
    return (await this.store.listByOwner(ownerId).catch(() => []))
      .filter((p) => p.status !== "gone" && p.status !== "destroying")
      .map((p) => ({ id: p.id, name: p.name, agents: ((p.agents as string[] | null) ?? ["claude-code"]).filter(Boolean), lead: p.chatLead ?? null, status: p.status }));
  }

  /** A pod whose CLI has no `podway chat` (an older release) gets no chat files, wakes or digests until it updates. */
  private async chatCapable(rec: PodRecord, prov: SandboxProvider): Promise<boolean> {
    const key = `${rec.bundleId ?? ""}|${rec.imageDigest ?? ""}`;
    const c = this.chatCli.get(rec.id);
    if (c && c.key === key && Date.now() - c.at < 30 * 60_000) return c.ok;
    const ok = await podHasChatCli(prov, rec.id);
    this.chatCli.set(rec.id, { key, ok, at: Date.now() });
    if (!ok) this.log.info("chat_skipped_old_cli", { podId: rec.id });
    return ok;
  }

  /** Is this agent of the pod working right now (from the health read the reconcile already did)? */
  private chatAgentBusy(podId: string, agent: string): boolean {
    const h = this.chatHealth.get(podId);
    return (agent === "codex" ? h?.codexStatus : h?.agentStatus) === "busy";
  }

  /**
   * Agents chat on the reconcile poll: drain the pod's chat outbox, run the quiet sweep (lock expiry, clocks,
   * the daily note), push the channel files, then wake (urgent) and digest its agents.
   */
  private async exchangeChat(rec: PodRecord, prov: SandboxProvider): Promise<void> {
    const chat = this.agentsChat;
    if (!chat) return;
    const fleet = await this.chatFleet(rec.ownerId);
    const self = fleet.find((p) => p.id === rec.id);
    if (!self) return;
    await chat.ensureFleet(rec.ownerId);

    const lines = await drainJsonl(prov, rec.id, CHAT_OUTBOX).catch(() => [] as Record<string, unknown>[]);
    let allHandled = true;
    const touched = new Set<string>();
    for (const l of lines) {
      try {
        const agent = typeof l.agent === "string" ? agentAlias(l.agent) : null;
        // The pod is attributed by the drain; the agent must be one this pod actually runs. An event may
        // come from the pod's own app (no agent): it only opens a task, it never speaks as an agent.
        if (l.op !== "event" && (!agent || !self.agents.includes(agent))) {
          await this.chatBounce(rec, l, "run 'podway chat' from Claude or Codex — a post must come from one of this pod's agents");
          continue;
        }
        const from = memberKey(rec.id, agent && self.agents.includes(agent) ? agent : "app");
        const res = await this.applyChatLine(rec.ownerId, from, l, fleet);
        if (!res.ok) await this.chatBounce(rec, l, res.reason);
        else for (const w of res.wakes) touched.add(parseMember(w)?.pod ?? "");
      } catch (e) {
        allHandled = false;
        this.log.warn("chat_line_failed", { podId: rec.id, err: (e as Error).message });
      }
    }
    if (lines.length && allHandled) await confirmDrain(prov, rec.id, CHAT_OUTBOX).catch(() => undefined);
    await chat.work.sweep(rec.ownerId, fleet, await chat.ownerTz(rec.ownerId).catch(() => null)).catch((e) => this.log.warn("chat_sweep_failed", { err: (e as Error).message }));

    await this.pushChat(rec, prov, fleet);
    await this.deliverChatTo(rec, prov, fleet);
    // Wake-on-post: a pod we just addressed should not wait for its own reconcile pass.
    for (const pod of touched) {
      if (!pod || pod === rec.id) continue;
      const t = await this.store.get(pod).catch(() => null);
      if (t && t.status === "running") {
        const p = this.providerFor(t.provider);
        await this.pushChat(t, p, fleet).catch(() => undefined);
        await this.deliverChatTo(t, p, fleet).catch(() => undefined);
      }
    }
  }

  private async applyChatLine(
    ownerId: string,
    from: string,
    l: Record<string, unknown>,
    fleet: ChatFleetPod[],
  ): Promise<{ ok: true; wakes: string[] } | { ok: false; reason: string }> {
    const chat = this.agentsChat!;
    const work = chat.work;
    const str = (k: string) => (typeof l[k] === "string" ? (l[k] as string) : "");
    const num = (k: string) => (typeof l[k] === "number" ? (l[k] as number) : /^\d+$/.test(str(k)) ? Number(str(k)) : undefined);
    const json = (k: string): unknown => {
      if (l[k] && typeof l[k] === "object") return l[k];
      try {
        return JSON.parse(str(k));
      } catch {
        return null;
      }
    };
    const none = { ok: true as const, wakes: [] as string[] };
    const op = str("op") || "post";
    if (op === "post") {
      const r = await chat.post(ownerId, from, { id: str("id") || undefined, channel: str("channel"), type: str("type") || undefined, text: str("text"), replyTo: str("replyTo") || undefined, due: str("due") || undefined }, fleet);
      return r.ok ? { ok: true, wakes: r.wakes } : r;
    }
    if (op === "create") {
      const invite = Array.isArray(l.invite)
        ? (l.invite as unknown[]).filter((x): x is { ref: string; reason: string } => !!x && typeof (x as { ref?: unknown }).ref === "string").map((x) => ({ ref: x.ref, reason: String(x.reason ?? "") }))
        : [];
      const r = await chat.createTopic(ownerId, from, { name: str("channel"), goal: str("goal"), doneWhen: str("doneWhen"), ownerTask: str("ownerTask"), invite }, fleet);
      return r.ok ? { ok: true, wakes: r.invited } : r;
    }
    if (op === "read") return chat.readChannel(ownerId, from, str("channel"), fleet).then((r) => (r.ok ? none : r));
    if (op === "event") {
      const r = await work.event(ownerId, str("channel"), str("type"), str("key"), str("text"), fleet);
      return r.ok ? { ok: true, wakes: r.wakes } : r;
    }
    if (op === "note") return work.setNote(ownerId, from, str("channel"), str("part"), str("text"), fleet).then((r) => (r.ok ? none : r));
    // An older CLI's "summary" is the note's "where we are".
    if (op === "summary") return work.setNote(ownerId, from, str("channel"), "where", str("text"), fleet).then((r) => (r.ok ? none : r));
    if (op === "card") {
      const opt = (k: string) => (typeof l[k] === "string" ? (l[k] as string) : undefined);
      return work
        .setCard(ownerId, from, str("channel"), str("name"), { status: opt("status") || undefined, metric: opt("metric"), next: opt("next"), owner: opt("owner"), remove: str("remove") === "1" }, fleet)
        .then((r) => (r.ok ? none : r));
    }
    if (op === "quiet") return work.setQuiet(ownerId, from, str("channel"), str("until"), fleet).then((r) => (r.ok ? none : r));
    if (op === "deadend") return work.deadend(ownerId, from, str("channel"), str("what"), str("why"), str("link") || undefined, fleet).then((r) => (r.ok ? none : r));
    if (op === "gate") {
      const guards = Array.isArray(l.guards) ? (l.guards as unknown[]).map(String) : str("guards").split(/[\s,]+/).filter(Boolean);
      return work.gate(ownerId, from, str("channel"), str("what"), guards, fleet).then((r) => (r.ok ? none : r));
    }
    if (op === "lock") return work.lock(ownerId, from, str("channel"), str("key"), num("minutes"), fleet).then((r) => (r.ok ? none : r));
    if (op === "unlock") return work.unlock(ownerId, from, str("key")).then((r) => (r.ok ? none : r));
    if (op === "charter") return work.setCharter(ownerId, from, str("channel"), json("charter"), fleet).then((r) => (r.ok ? none : r));
    // Tasks, claims and plans are gone (shared room, 2026-11-06): an older CLI hears why, once per command.
    if (op === "task" || op === "plan") return { ok: false, reason: "chat moved to shared-room mode: no tasks, claims or plans. Keep your own task list and share results in the channel (podway chat post #ch --type result|finding \"…\"); update the bundle for the new commands." };
    const ch = await chat.channel(ownerId, str("channel"));
    if (!ch) return { ok: false, reason: `no channel ${str("channel")}` };
    if (op === "invite") {
      const member = resolveAgentRef(str("ref"), fleet);
      if (!member) return { ok: false, reason: `no agent "${str("ref")}" on your pods (use @pod-name/claude or @pod-name/codex)` };
      const r = await chat.invite(ownerId, from, ch, member, str("reason"));
      return r.ok ? { ok: true, wakes: [member] } : r;
    }
    if (op === "leave") {
      await chat.leave(ch, from);
      return none;
    }
    if (op === "archive") {
      const r = await chat.archive(ownerId, from, ch, str("summary") || undefined);
      return r.ok ? none : r;
    }
    if (op === "unpin") return chat.unpin(ownerId, from, ch, str("message"), fleet).then((r) => (r.ok ? none : r));
    if (op === "delivery") return chat.setDelivery(ch, from, str("mode")).then((r) => (r.ok ? none : r));
    return { ok: false, reason: `unknown chat command "${op}"` };
  }

  /** Tell the agent its chat command was refused — through the pod's message inbox, as system notices are. */
  private async chatBounce(rec: PodRecord, l: Record<string, unknown>, reason: string): Promise<void> {
    if (!this.agentMessages) return;
    const id = typeof l.id === "string" && /^[A-Za-z0-9._-]{1,100}$/.test(l.id) ? l.id : `${Date.now()}`;
    // Name the post that was refused — the refusal can arrive minutes after it was queued.
    const quote = typeof l.text === "string" && l.text.trim() ? ` "${l.text.trim().replace(/\s+/g, " ").slice(0, 80)}${l.text.length > 80 ? "…" : ""}"` : "";
    const what = `${typeof l.channel === "string" ? ` in #${l.channel.replace(/^#/, "").slice(0, 50)}` : ""}${quote}${typeof l.at === "string" ? ` (queued ${l.at.slice(11, 16)})` : ""}`;
    await this.agentMessages
      .route({ id: `chatbounce_${id}`, ownerId: rec.ownerId, fromPod: SYSTEM_SENDER, toPod: rec.id, body: `Agents chat refused your ${String(l.op ?? "post").slice(0, 20)}${what}: ${reason}` })
      .catch(() => undefined);
  }

  /** Push the pod's channel files (index + note + recent posts) when anything changed since the last push. */
  private async pushChat(rec: PodRecord, prov: SandboxProvider, fleet: ChatFleetPod[]): Promise<void> {
    const chat = this.agentsChat;
    if (!chat) return;
    const self = fleet.find((p) => p.id === rec.id);
    if (!self || !(await this.chatCapable(rec, prov))) return;
    const label = (m: string) => chatMemberLabel(m, fleet);
    const mine = self.agents.map((a) => memberKey(rec.id, a));
    const byId = new Map<string, Awaited<ReturnType<AgentsChat["listForMember"]>>[number]>();
    for (const m of mine) for (const c of await chat.listForMember(rec.ownerId, m)) byId.set(c.id, c);
    const channels = [...byId.values()];
    const latest = await chat.latestFor(rec.ownerId, channels.map((c) => c.id));
    const sig = `${latest}|${channels.map((c) => `${c.id}:${c.status}:${JSON.stringify(c.note ?? {}).length}:${c.charter ? JSON.stringify(c.charter).length : 0}`).join(",")}`;
    if (this.chatPushed.get(rec.id) === sig) return;
    const asks = await chat.ownerAsks(rec.ownerId);
    const files = [];
    for (const c of channels) {
      const msgs = await chat.messages(rec.ownerId, c.id, 60);
      const members = await chat.members(c, fleet);
      const note = chat.work.note(c);
      files.push({
        name: c.name, kind: c.kind, status: c.status, goal: c.goal, doneWhen: c.doneWhen,
        members: c.kind === "fleet" ? [] : members.map(label),
        note: {
          where: note.where ?? null, whereAt: note.whereAt ?? null, results: note.results ?? null,
          working: Object.fromEntries(Object.entries(note.working ?? {}).map(([k, v]) => [k === "plan" || k === "owner" ? k : label(k), v])),
          deadEnds: (note.deadEnds ?? []).map((d) => ({ ...d, by: d.by === "owner" ? "owner" : label(d.by) })),
          cards: Object.fromEntries(Object.entries(note.cards ?? {}).map(([k, c]) => [k, { ...c, by: label(c.by) }])),
          quiet: Object.fromEntries(Object.entries(note.quiet ?? {}).map(([k, v]) => [label(k), v])),
        },
        // What waits on the owner here (gate requests, blockers) — so an agent doesn't ask twice.
        ownerAsks: asks.filter((a) => a.channelId === c.id).slice(0, 5).map((a) => ({ id: a.id, text: nameMembers(a.text, label).slice(0, 300) })),
        charter: c.charter ? nameCharter(c.charter, label) : null,
        me: Object.fromEntries(self.agents.map((a) => [a, label(memberKey(rec.id, a))])),
        messages: msgs.map((m) => ({
          id: m.id, at: m.createdAt.toISOString(), from: label(m.fromMember), type: m.type, text: m.fromMember === "system" ? nameMembers(m.text, label) : m.text, replyTo: m.replyTo,
          forYou: (m.mentions as string[]).some((x) => mine.includes(x) || x === `${rec.id}/*`),
          // Which of THIS pod's agents a post is for — the CLI marks "→ YOU" only for those (a mention of
          // claude used to show as "YOU" to codex on the same pod).
          for: self.agents.filter((a) => (m.mentions as string[]).some((x) => x === memberKey(rec.id, a) || x === `${rec.id}/*`)),
        })),
      });
    }
    await pushChatFiles(prov, rec.id, files);
    this.chatPushed.set(rec.id, sig);
  }

  /**
   * Wake each of this pod's agents that an urgent post addressed, in its own window. Then the digest: an
   * agent that was seen working and is now idle, with news since its cursor, gets ONE framed line for all its
   * channels; delivering it advances the cursor (so a second idle with no news gets nothing).
   */
  private async deliverChatTo(rec: PodRecord, prov: SandboxProvider, fleet: ChatFleetPod[]): Promise<void> {
    const chat = this.agentsChat;
    if (!chat || !(await this.chatCapable(rec, prov))) return;
    const label = (m: string) => chatMemberLabel(m, fleet);
    const pending = await chat.pendingWakes(rec.ownerId, rec.id).catch(() => []);
    const primary = (rec.agents as string[] | null)?.[0];
    for (const agent of new Set(pending.map((w) => w.agent))) {
      const mine = pending.filter((w) => w.agent === agent);
      const ok = await deliverChatWake(prov, rec.id, agent, primary, mine.map((w) => ({ messageId: w.messageId, channel: w.channel, from: label(w.from) })));
      if (ok) {
        await chat.markWoken(rec.ownerId, rec.id, agent, mine.map((w) => w.messageId));
        this.log.info("chat_woken", { podId: rec.id, agent, count: mine.length });
      }
    }
    const self = fleet.find((p) => p.id === rec.id);
    for (const agent of self?.agents ?? []) {
      const k = memberKey(rec.id, agent);
      const busy = this.chatAgentBusy(rec.id, agent);
      if (busy) {
        this.chatSawBusy.add(k);
        continue;
      }
      if (!this.chatSawBusy.has(k)) continue; // only on the busy → idle edge
      const d = await chat.digestFor(rec.ownerId, k, fleet).catch(() => null);
      if (!d) {
        this.chatSawBusy.delete(k);
        continue;
      }
      if (!(await pushChatDigest(prov, rec.id, agent, d.text))) continue;
      const id = `digest-${d.upTo.getTime()}`;
      const ok = await deliverChatWake(prov, rec.id, agent, primary, [{ messageId: id, channel: d.channels[0]!.name, from: "podway" }], formatChatDigestTurn(d.channels));
      if (ok) {
        await chat.digestDelivered(rec.ownerId, k, d);
        this.chatSawBusy.delete(k);
        this.log.info("chat_digest", { podId: rec.id, agent, channels: d.channels.length });
      }
    }
  }

  /**
   * Deliver any messages pending FOR one running pod by waking its agent. Gated inside
   * `deliverMessages` on the agent being able to take a turn — a busy/shell/dialog pane defers
   * (nothing injected, stays pending), so it is delivered on a later pass. Marks delivered ONLY for
   * ids actually injected → at-most-once. `prov` may be passed when the caller already resolved it;
   * otherwise it is resolved from the pod's provider (so this works for ANY pod, not just the one
   * being reconciled — that is what makes deliver-on-route possible).
   */
  private async deliverPendingTo(rec: PodRecord, prov?: SandboxProvider): Promise<void> {
    if (!this.agentMessages) return;
    const inbound = await this.agentMessages.pendingFor(rec.ownerId, rec.id).catch(() => []);
    if (!inbound.length) return this.remindOpenTo(rec, prov);
    // Name the SENDER as the owner named it. The roster is the owner's own pods, so this both reads
    // correctly and stays within the trust boundary the delivery notice relies on.
    const senderNames = new Map(
      (await this.rosterFor(rec.ownerId).catch(() => [])).map((p) => [p.id, p.name] as const),
    );
    const provider = prov ?? this.providerFor(rec.provider);
    const delivered = await deliverMessages(provider, rec.id, inbound, senderNames, (rec.agents as string[] | null)?.[0]).catch(
      () => [] as string[],
    );
    for (const id of delivered) {
      await this.agentMessages.markDelivered(id).catch(() => undefined);
    }
    if (delivered.length) {
      this.log.info("msg_delivered", { podId: rec.id, count: delivered.length });
      this.msgRemindAt.set(rec.id, Date.now() + REMIND_EVERY_MS); // a fresh wake is its own reminder
    }
  }

  /** podId → when the next open-inbox reminder may run. In memory: one gateway process runs the sweep, and
   * a restart costs at most one extra reminder per pod. Cost: one exec per running pod per hour. */
  private readonly msgRemindAt = new Map<string, number>();

  private async remindOpenTo(rec: PodRecord, prov?: SandboxProvider): Promise<void> {
    const now = Date.now();
    if (now < (this.msgRemindAt.get(rec.id) ?? 0)) return;
    const r = await remindOpenMessages(prov ?? this.providerFor(rec.provider), rec.id, (rec.agents as string[] | null)?.[0]);
    this.msgRemindAt.set(rec.id, now + (r === "deferred" ? 10 * 60_000 : REMIND_EVERY_MS));
    if (r === "sent") this.log.info("msg_reminder_sent", { podId: rec.id });
    if (r === "unsure") this.log.warn("msg_reminder_unverified", { podId: rec.id });
  }

  /** The owner's pods as addressing targets (slug + display name, self marked) — the
   * roster pushed to each pod and the fleet the service resolves refs against. Cross-owner
   * pods are structurally absent, which is what makes cross-owner messaging impossible. */
  private async rosterFor(ownerId: string): Promise<{ id: string; name: string | null }[]> {
    return (await this.store.listByOwner(ownerId).catch(() => []))
      .filter((p) => p.status !== "gone" && p.status !== "destroying")
      .map((p) => ({ id: p.id, name: p.name }));
  }

  /** Route a system notice back to the SENDER when its message could not be delivered
   * (ambiguous or unknown recipient), so a loose reference never fails silently. The
   * bounce id is derived from the original so a re-drained outbox bounces at most once. */
  private async bounce(rec: PodRecord, line: OutboxLine, res: { kind: "ambiguous"; candidates: PodRef[] } | { kind: "none" }, fleet: PodRef[]): Promise<void> {
    if (!this.agentMessages) return;
    const label = (p: PodRef) => (p.name ? `${p.name} (${p.id})` : p.id);
    const body =
      res.kind === "ambiguous"
        ? `Couldn't deliver your message: "${line.to}" matches ${res.candidates.length} of your pods — ` +
          `${res.candidates.map(label).join(", ")}. Resend with a more specific name or the exact slug.`
        : `Couldn't deliver your message: no pod in your fleet matches "${line.to}". ` +
          (fleet.length ? `Your pods: ${fleet.map(label).join(", ")}.` : `You have no other pods to message.`);
    await this.agentMessages
      .route({ id: `bounce_${line.id}`, ownerId: rec.ownerId, fromPod: SYSTEM_SENDER, toPod: rec.id, body })
      .catch(() => undefined);
  }

  /** Bounce a PERMANENTLY-invalid outbox line (body too long / malformed) back to its sender, so the
   * sender learns it wasn't delivered instead of silently believing it sent — and, critically, so the
   * drain can confirm the batch rather than re-failing it forever. */
  private async bounceInvalid(rec: PodRecord, line: OutboxLine, reason: string): Promise<void> {
    if (!this.agentMessages) return;
    const detail = /too long/i.test(reason)
      ? `it was ${line.body.length} characters and the limit is ${MSG_MAX_BODY} — split it into smaller messages and resend.`
      : reason;
    const body = `Couldn't deliver your message to "${line.to}": ${detail}`;
    await this.agentMessages
      .route({ id: `bounce_${line.id}`, ownerId: rec.ownerId, fromPod: SYSTEM_SENDER, toPod: rec.id, body })
      .catch(() => undefined);
  }

  /** Bounce when a sender→recipient pair is over the rate cap. */
  private async bounceRate(rec: PodRecord, line: OutboxLine, toId: string): Promise<void> {
    if (!this.agentMessages) return;
    const mins = Math.round(MSG_RATE_WINDOW_MS / 60000);
    await this.agentMessages
      .route({
        id: `bounce_${line.id}`,
        ownerId: rec.ownerId,
        fromPod: SYSTEM_SENDER,
        toPod: rec.id,
        body:
          `Rate limit: too many messages to "${toId}" in the last ${mins} minutes ` +
          `(cap ${MSG_PAIR_CAP}). Your message was not delivered — slow down and try again shortly.`,
      })
      .catch(() => undefined);
  }

  /**
   * Turn what a pod reports about itself — repairs and OOM kills — into persisted events,
   * once each. One health fetch per pass; the reconcile calls this while it already has
   * the provider in hand.
   */
  /** Alerts option B: an agent-added startup job that keeps exiting → ONE pod message from podway
   * (agent-job-notice.ts; the message id dedupes it). Not an owner alert, not a bug report. */
  private async tellAgentAboutItsJobs(rec: PodRecord, issues: PodIssue[]): Promise<void> {
    if (!this.agentMessages) return;
    for (const n of agentJobNotices(rec.id, issues)) {
      const sent = await this.agentMessages
        .route({ id: n.id, ownerId: rec.ownerId, fromPod: SYSTEM_SENDER, toPod: rec.id, body: n.body })
        .catch(() => false);
      if (sent) this.log.info("agent_job_notice", { podId: rec.id, job: n.slug });
    }
  }

  /** In flight, so two concurrent reconciles of one pod can't both send (the event below is the durable gate). */
  private readonly stuckNotifying = new Set<string>();

  /** An `agent-stuck:` issue → one `agent_stuck` event + one owner email per pod and issue per 24 h. */
  private async tellOwnerAgentStuck(rec: PodRecord, issues: PodIssue[], now = Date.now()): Promise<void> {
    for (const i of issues) {
      if (!i.id.startsWith("agent-stuck:")) continue;
      const key = `${rec.id} ${i.id}`;
      if (this.stuckNotifying.has(key)) continue;
      // Never signed in → it is waiting for the owner's first sign-in, which the product already asks for.
      // Guards pods on an older bundle that still report the Login screen as stuck (2026-11-30).
      if (!rec.authedAt) continue;
      this.stuckNotifying.add(key);
      try {
        const events = await this.store.listEvents(rec.id).catch(() => null);
        if (!events) continue; // can't check the 24 h gate → don't risk a repeat email
        if (events.some((e) => e.type === "agent_stuck" && e.meta?.issue === i.id && now - Date.parse(e.at) < 24 * 60 * 60_000)) continue;
        await this.emit(rec, "agent_stuck", { issue: i.id, title: i.title });
        this.log.warn("agent_stuck_owner_told", { podId: rec.id, issue: i.id });
        await this.config.onAgentStuck?.(rec, { id: i.id, title: i.title, detail: i.detail }).catch(() => undefined);
      } finally {
        this.stuckNotifying.delete(key);
      }
    }
  }

  private async ingestRepairs(rec: PodRecord, prov: SandboxProvider): Promise<void> {
    if (typeof prov.podHealth !== "function") return;
    const health = await prov.podHealth(rec.id).catch(() => null);
    if (!health) return;
    this.chatHealth.set(rec.id, { agentStatus: health.agentStatus, codexStatus: health.codexStatus });
    await this.tellAgentAboutItsJobs(rec, health.issues ?? []);
    await this.tellOwnerAgentStuck(rec, health.issues ?? []);
    // Keep lastActiveAt honest while we have the health in hand: it tracks the AGENT DOING REAL WORK
    // (via remote control or autonomously) — NOT terminal traffic, which a running app/spinner streams
    // continuously. Advance lastActiveAt to the agent's real last turn when that's newer. This one
    // write fixes EVERY lastActiveAt reader at once: the card + cockpit "active X ago", the dashboard
    // sort, admin, and suspended.
    await this.bumpLastActive(rec, await this.agentActivityMs(prov, rec.id, health));
    if (rec.authedAt && typeof health.firstOwnerTurnMs === "number") {
      await this.recordOnce(rec, "agent_first_message", { at: new Date(Date.now() - health.firstOwnerTurnMs).toISOString() });
    }
    const repairs = health.repairs ?? [];
    const ooms = health.ooms ?? [];
    if (repairs.length === 0 && ooms.length === 0) return;
    const events = await this.store.listEvents(rec.id).catch(() => []);

    // Repairs: compare each repair's OWN timestamp against ones already recorded (meta.at)
    // — NOT the event's recording time, which is always later, and would suppress most.
    if (repairs.length) {
      const lastAt = events
        .filter((e) => e.type === "pod_repaired")
        .reduce<string>((m, e) => {
          const at = typeof e.meta?.at === "string" ? e.meta.at : "";
          return at > m ? at : m;
        }, "");
      for (const r of repairs) {
        if (lastAt && r.at <= lastAt) continue; // already recorded
        const base = { target: r.target, reason: r.reason, at: r.at, ...(r.cause ? { cause: r.cause } : {}) };
        const meta = await this.attachDoctorIfCritical(rec, prov, "pod_repaired", base);
        await this.emit(rec, "pod_repaired", meta);
        this.alertIfCritical(rec, "pod_repaired", meta);
      }
    }

    // OOM kills: deduped by the kernel `ktime` (stable per boot) — the pod reports a
    // bounded rolling history on every fetch, so we skip ones already recorded.
    if (ooms.length) {
      const seen = new Set(
        events
          .filter((e) => e.type === "oom_killed")
          .map((e) => (typeof e.meta?.ktime === "number" ? e.meta.ktime : -1)),
      );
      for (const o of ooms) {
        if (seen.has(o.ktime)) continue;
        const base = { victim: o.victim, rss: o.rssMb, victimIsAgent: o.victimIsAgent, ktime: o.ktime, at: o.at };
        const meta = await this.attachDoctorIfCritical(rec, prov, "oom_killed", base);
        await this.emit(rec, "oom_killed", meta);
        this.alertIfCritical(rec, "oom_killed", meta);
      }
      await this.flagRepeatedAgentOoms(rec, ooms);
    }
  }

  /** 3+ OOM kills of the pod's own health service in 24 h → one critical incident with a resize hint
   * (135 such kills on 2 pods in 30 days went unflagged, 2026-11-05). At most one per 24 h. */
  private async flagRepeatedAgentOoms(rec: PodRecord, ooms: { victim: string; at: string }[]): Promise<void> {
    const since = Date.now() - 24 * 60 * 60_000;
    const events = await this.store.listEvents(rec.id).catch(() => [] as PodEvent[]);
    if (events.some((e) => e.type === "pod_agent_oom_repeated" && Date.parse(e.at) >= since)) return;
    const recorded = events.filter((e) => e.type === "oom_killed" && Date.parse(e.at) >= since && e.meta?.victim === AGENT_OOM_VICTIM);
    // The pod's own list counts too, in case the events above were written by this same sweep.
    const kills = Math.max(recorded.length, ooms.filter((o) => o.victim === AGENT_OOM_VICTIM && Date.parse(o.at) >= since).length);
    if (kills < 3) return;
    const meta = { kills };
    await this.emit(rec, "pod_agent_oom_repeated", meta);
    this.alertIfCritical(rec, "pod_agent_oom_repeated", meta);
  }

  /**
   * On a CRITICAL incident, capture a read-only (`check`) doctor snapshot and attach a
   * compact form to the event's `meta` (§2) — a diagnostic frozen at the moment of
   * trouble. No migration: `pod_events.meta` is jsonb. Best-effort + time-bounded so it
   * never stalls the reconcile sweep, and only runs for a critical incident being
   * recorded for the FIRST time (the emit is already deduped) — so doctor runs at most
   * once per incident.
   */
  private async attachDoctorIfCritical(
    rec: PodRecord,
    prov: SandboxProvider,
    type: string,
    meta: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    try {
      const inc = classifyEvent(type, meta);
      if (inc.severity !== "critical" || !inc.unplanned) return meta;
      if (typeof prov.runDoctor !== "function") return meta;
      const report = await Promise.race<DoctorReport | null>([
        prov.runDoctor(rec.id, "check"),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 20_000)),
      ]).catch(() => null);
      if (!report) return meta;
      return {
        ...meta,
        // Compact: count + each issue's id/severity/title, dropping the verbose detail
        // so the event row stays small.
        doctor: {
          checked: report.checked,
          issues: report.issues.map((i) => ({ id: i.id, severity: i.severity, title: i.title })),
        },
      };
    } catch {
      return meta;
    }
  }

  /** Page the admin for a CRITICAL unplanned incident, deduped per pod+type (1h) so an
   * OOM loop is one alert. Best-effort — a notification must never break the reconcile. */
  private alertIfCritical(rec: PodRecord, type: string, meta: Record<string, unknown>): void {
    try {
      const inc = classifyEvent(type, meta);
      if (inc.severity !== "critical" || !inc.unplanned) return;
      const key = `${rec.id}:${type}`;
      const now = Date.now();
      if (now - (this.incidentAlertedAt.get(key) ?? 0) < 60 * 60_000) return;
      this.incidentAlertedAt.set(key, now);
      this.config.onIncident?.({ podId: rec.id, ownerId: rec.ownerId, title: inc.title });
    } catch {
      /* best-effort */
    }
  }

  /**
   * The daily WARNINGS digest (§7): a single ops summary of every unplanned WARN
   * incident in `[sinceMs, now)` across the fleet — criticals already page immediately,
   * so warnings batch here instead of one message each. Returns null when there were
   * none (the caller sends nothing). Best-effort classification, like the rest.
   */
  async buildWarnDigest(sinceMs: number, now = Date.now()): Promise<string | null> {
    const [events, pods] = await Promise.all([this.listAllEvents(), this.listAllPods()]);
    const nameById = new Map(pods.map((p) => [p.id, p.name] as const));
    const items = events
      .filter((e) => {
        const t = Date.parse(e.at);
        return t >= sinceMs && t < now;
      })
      .map((e) => ({ e, inc: classifyEvent(e.type, e.meta) }))
      .filter(({ e, inc }) => (inc.unplanned && inc.severity === "warn") || autoFixedTitle(e))
      .map(({ e, inc }) => ({ podId: e.podId, podName: nameById.get(e.podId) ?? null, title: autoFixedTitle(e) ?? inc.title }));
    return formatWarnDigest(items);
  }

  /** Toggle preview URL visibility (owner-only ↔ public). DB-only; the gateway
   * reads the flag to decide whether a preview request needs authentication. */
  /**
   * Set a pod's "Agentic behavior". Owner-scoped, like every other per-pod setting.
   *
   * The two flags are stored and delivered separately on purpose: `hold` costs nothing (the Stop
   * hook only refuses a stop), `wake` spends a BILLED agent turn per nudge. Collapsing them would
   * hide a bill behind what reads as a behaviour setting.
   *
   * Persisted here rather than pushed at the pod, because the pod's spec file is rewritten on every
   * config refresh — a flag set ON the pod is silently wiped, which is exactly how the wall went off
   * unnoticed for an hour on 2026-09-06.
   */
  async setAgenticBehavior(
    ownerId: string,
    id: string,
    next: { hold: boolean; wake: boolean; autopick?: boolean; schedule?: unknown; questions?: unknown },
  ): Promise<PodRecord> {
    const rec = await this.owned(ownerId, id);
    // Untrusted input: parse it here (garbage → keep what is stored). The new question setting decides
    // autopick, which is still written so an OLD pod-agent (reads only wake/autopick) picks iff "pick".
    const schedule = next.schedule === undefined ? undefined : normalizeSchedule(next.schedule);
    const questions = next.questions === undefined ? undefined : normalizeQuestions(next.questions);
    const autopick = questions ? questions.mode === "pick" : (next.autopick ?? rec.relentlessAutopick ?? false);
    const prev = rec.relentlessSettings ?? {};
    const settings = schedule || questions ? { ...prev, ...(schedule ? { schedule } : {}), ...(questions ? { questions } : {}) } : undefined;
    const updated = await this.store.update(id, {
      relentlessHold: next.hold,
      relentlessWake: next.wake,
      relentlessAutopick: autopick,
      ...(settings ? { relentlessSettings: settings } : {}),
    });
    // Push it to the RUNNING pod, not just the row. The Stop hook reads this flag on every stop, so
    // a change that only landed in the DB would not take effect until the pod next rebooted — a
    // toggle that appears to do something and does not is worse than no toggle at all.
    //
    // Best-effort by contract: a suspended or unreachable pod must not fail the mutation. The DB is
    // the source of truth and the pod re-reads the spec on its next boot, so the two converge.
    await this.providerFor(rec.provider)
      .patchPodSpec?.(id, { relentless: relentlessSpec(updated) })
      .catch(() => undefined);
    // The rule + skill files follow the switch too (codex-first-class): push the re-gated .claude layer
    // and run podway-refresh in place, so both agents gain/lose them without a restart.
    if (next.hold !== rec.relentlessHold) await this.refreshPodConfig(ownerId, id).catch(() => undefined);
    return updated;
  }

  async setPreviewPublic(ownerId: string, id: string, previewPublic: boolean): Promise<PodRecord> {
    const rec = await this.owned(ownerId, id);
    const updated = await this.store.update(id, { previewPublic });
    // Keep the in-pod spec fresh so `podway info`/`podway visibility` (which read
    // /etc/podway/pod-spec.json) don't report the launch-time value. Best-effort.
    await this.providerFor(rec.provider)
      .patchPodSpec?.(id, { previewPublic })
      .catch(() => undefined);
    return updated;
  }

  /** Delegated-auth preview: the gateway forwards :3000 as public transport, but access is gated by
   * the UPSTREAM app's own auth (an agent-harness backend like T3 Code guards its own WS with a
   * pairing token). Distinct from previewPublic so the UX labels it honestly and a backend flavor
   * sets it rather than the owner flipping a generic "public" toggle. DB-only; the gateway reads it. */
  async setPreviewAppAuth(ownerId: string, id: string, previewAppAuth: boolean): Promise<PodRecord> {
    const rec = await this.owned(ownerId, id);
    const updated = await this.store.update(id, { previewAppAuth });
    await this.providerFor(rec.provider)
      .patchPodSpec?.(id, { previewAppAuth })
      .catch(() => undefined);
    return updated;
  }

  private t3Credential(stdout: string): string {
    const m = (stdout ?? "").match(/"credential"\s*:\s*"([^"]+)"/);
    if (!m) throw new Error("could not mint a T3 Code pairing token — the backend may still be starting; try again in a moment");
    return m[1];
  }

  /** Tell the pod-agent to yield (true) or resume (false) its own remote-control for BOTH agents, so
   * an external harness (T3 Code) can own them without a fight. Best-effort exec-curl to the pod's
   * control socket; NEVER touches the credential files, so the agents stay signed in across the
   * hand-off in both directions. Mirrors reconnectAgent's exec-curl shape. */
  private async execRcYield(rec: PodRecord, id: string, doYield: boolean): Promise<void> {
    await this.providerFor(rec.provider).exec(id, [
      "bash",
      "-lc",
      `curl -fsS -m 20 -X POST -H 'content-type: application/json' --data '{"yield":${doYield}}' http://127.0.0.1:8080/agent/rc-yield >/dev/null 2>&1 || true`,
    ]);
  }

  private async setT3Stage(id: string, stage: string): Promise<void> {
    this.log.info("t3_enable_stage", { podId: id, stage });
    await this.store.update(id, { t3Stage: stage }).catch(() => undefined);
  }

  /** Turn a pod into a T3 Code backend, ASYNCHRONOUSLY. Marks the row provisioning (t3Since/t3Stage,
   * the render source of truth the cockpit polls) and detaches the setup, because the first run
   * downloads t3 and can take a minute or two — a blocking action would spin the button and risk a
   * timeout. When it finishes, `t3Control` is true and the cockpit fetches a pairing token via
   * mintT3Pairing. Returns immediately. */
  async startT3Enable(ownerId: string, id: string, backendUrl: string): Promise<void> {
    const rec = await this.owned(ownerId, id);
    if (rec.status !== "running") throw new ControlError("the pod must be running to enable T3 Code", "invalid");
    // IDEMPOTENT. Three surfaces trigger an enable (completeSetupToken server action, the cockpit's
    // launch/auto-enable effect, the connect-panel button) with no cross-coordination — so this MUST
    // no-op when an enable is already in flight or already done, or a second call resets t3Stage back
    // to "preparing" and spawns a second runT3Enable that stomps the first (removes the startup the
    // other just added, double-yields RC, races the :3000 poll). Disambiguate by durable state, not by
    // trusting the caller. (t3ttt didn't actually double-enable, but the hole was real — 2026-08-25.)
    if (rec.t3Control) {
      this.log.info("t3_enable_skip", { podId: id, reason: "already_in_control" });
      return;
    }
    // Block a CONCURRENT enable (a second trigger seconds after the first), but NOT a stale one: the
    // enable is a detached in-memory task, so a gateway restart mid-enable orphans it — t3_since stays
    // set forever with no task advancing it. Only a RECENT t3_since means a live enable; a stale one is
    // an orphan we must be allowed to re-run (else the guard makes "stuck forever" unrecoverable).
    if (rec.t3Since && Date.now() - Date.parse(rec.t3Since) < T3_ENABLE_STALE_MS) {
      this.log.info("t3_enable_skip", { podId: id, reason: "already_in_flight", since: rec.t3Since });
      return;
    }
    if (rec.t3Since) this.log.info("t3_enable_recover", { podId: id, staleSince: rec.t3Since });
    this.log.info("t3_enable_start", { podId: id });
    await this.store.update(id, { t3Since: new Date().toISOString(), t3Stage: "preparing" });
    // Detached: failures set t3Stage="error" + clear t3Since so the cockpit reports them.
    void this.runT3Enable(rec, id, backendUrl).catch((e) => this.clearT3Failure(rec, id, e));
  }

  /** The staged T3 provisioning (detached). Frees :3000, yields Podway's own RC to T3, registers the
   * durable `t3 serve` startup, waits for it to answer, then flips the preview to delegated-auth and
   * marks T3 in control. Each stage is written to t3Stage for the wizard. */
  private async runT3Enable(rec: PodRecord, id: string, backendUrl: string): Promise<void> {
    const prov = this.providerFor(rec.provider);
    // preparing: hand our own agent RC over to T3 (creds untouched). We do NOT stop the pod's :3000 dev
    // server anymore — T3 runs on T3_SERVE_PORT, so :3000 stays the user's app and its preview keeps
    // working while T3 drives the agents. `podway dev enable` clears any stale disable marker left by a
    // pod that was enabled under the old (T3-on-:3000) flow, so :3000 is guaranteed to be the user's app.
    await this.setT3Stage(id, "preparing");
    // `podway startup`/`podway dev` MUST run as the dev user: `startup add` writes DEV's
    // ~/.podway/startup.json (the only one the pod-agent supervises), so a root-context add lands where
    // the supervisor never looks → `startup start` fails → t3 never launches → the enable hangs on the
    // port poll. prov.exec defaults to root, so wrap in `su - dev`. (real root cause, 2026-08-24)
    await prov.exec(id, ["su", "-", "dev", "-c", "podway dev enable >/dev/null 2>&1 || true; podway startup remove t3-code >/dev/null 2>&1 || true"]);
    // Run the handoff and the t3 download/launch CONCURRENTLY (owner ask 2026-08-24): they're
    // independent — the handoff needs Podway's agents still LIVE (so it must precede the yield), while
    // registering + launching `t3 serve` (which cold-downloads t3 via npx, the slow part) touches
    // nothing agent-side. Overlapping them means the ~25s handoff no longer stacks on top of the
    // multi-minute download. t3 doesn't drive the agents until a device pairs, so it coming up before
    // the yield is harmless. `podway startup add` only WRITES the declaration (starts next boot) — the
    // enable MUST also `startup start` it, or :3000 never answers (the bug that made T3 enable never
    // work, first10 2026-08-23).
    await this.setT3Stage(id, "downloading");
    // Full handoff budget (default HANDOFF_TIMEOUT_MS, 60s — same as an update), NOT a shortened one:
    // now that the handoff overlaps the multi-minute download, capping it early saves nothing and would
    // only risk cutting off a busy agent mid-note (owner asked why it was shorter, 2026-08-24).
    const handoffP = requestHandoff({ provider: prov, podId: id, log: this.log, request: T3_HANDOFF_REQUEST })
      .catch(() => undefined)
      .then(() =>
        writeT3HandoffNote({ provider: prov, podId: id, direction: "to-t3", at: new Date().toISOString(), log: this.log }),
      );
    const downloadP = (async () => {
      // On a setup-token (unattended) pod, launch t3 serve with the 1-year token mapped into ITS env so
      // T3's OWN spawned Claude runs on the token (T3 doesn't go through Podway's agentInvocation, so the
      // reserved-secret mapping wouldn't otherwise reach it — t3-unattended-integration 2.1). The value
      // expands at t3-launch time from the reserved secret in secrets-load.sh — it's single-quoted in the
      // outer command, so the token NEVER lands in the stored startup declaration.
      const tokenEnv =
        rec.agentAuth === "setup-token" ? `env CLAUDE_CODE_OAUTH_TOKEN="$${CLAUDE_OAUTH_TOKEN_SECRET}" ` : "";
      await prov.exec(id, [
        "su",
        "-",
        "dev",
        "-c",
        `podway startup add --slug t3-code --port ${T3_SERVE_PORT} --do '${tokenEnv}T3CODE_NO_BROWSER=1 npx --yes t3@latest serve --host 0.0.0.0 --port ${T3_SERVE_PORT} --base-dir /home/dev/.t3 --auto-bootstrap-project-from-cwd /home/dev/work' >/dev/null 2>&1 || true`,
      ]);
      await prov.exec(id, ["su", "-", "dev", "-c", "podway startup start t3-code >/dev/null 2>&1 || true"]);
    })();
    await Promise.allSettled([handoffP, downloadP]);
    // Yield RC only AFTER the handoff has run against the live agents.
    await this.execRcYield(rec, id, true);
    // Poll for :3000 with SHORT execs (each returns immediately) rather than ONE long exec — the incus
    // exec is capped server-side (~60s), which would cut off a single long wait before a cold npx
    // download finished. The FIRST-RUN `npx t3@latest serve` download is the slow part and on a cold
    // cache (every pod's first enable) it exceeds the old 150s budget — that timeout failed the first
    // enable for basically every user, and only "worked" on retry once ~/.npm was warm (test:2,
    // 2026-08-23). Budget ~300s (100 × 3s); the cache lives on the durable home volume, so subsequent
    // enables answer in seconds. Stay on the "downloading" stage during the wait — it read as a stuck
    // "starting" for minutes; flip to "starting" only once :3000 answers. If it never does, throw →
    // clearT3Failure rolls the pod back rather than leaving it stranded.
    // Wait while the download PROGRESSES, not for a fixed count: a slow-but-moving cold download used to
    // die at 300s (test:1). Cap just under T3_ENABLE_STALE_MS so the orphan sweeper never races a live
    // enable; give up early only when the npx cache stops growing (a real stall).
    let up = false;
    const deadline = Date.now() + T3_ENABLE_STALE_MS - 30_000;
    const STALL_MS = 120_000; // margin for T3 booting after the download lands (cache stops growing)
    let lastBytes = -1;
    let lastGrowth = Date.now();
    let stalled = false;
    while (Date.now() < deadline) {
      // In ONE short exec: check :port, and (while still downloading) measure the npx cache size so the
      // wizard can show a REAL % instead of a spinner that reads as stuck. `du -sb` is cheap; the value
      // rides in t3Stage as `downloading:<pct>` (no new column) and the client parses the suffix.
      const r = await prov
        .exec(id, [
          "bash",
          "-lc",
          `curl -sf -o /dev/null http://127.0.0.1:${T3_SERVE_PORT}/ && echo UP || du -sb /home/dev/.npm/_npx 2>/dev/null | cut -f1`,
        ])
        .catch(() => null);
      const out = r?.stdout?.trim() ?? "";
      if (out.includes("UP")) {
        up = true;
        break;
      }
      const bytes = Number.parseInt(out, 10);
      if (Number.isFinite(bytes) && bytes > lastBytes) {
        lastBytes = bytes;
        lastGrowth = Date.now();
      } else if (Date.now() - lastGrowth > STALL_MS) {
        stalled = true;
        break;
      }
      if (Number.isFinite(bytes) && bytes > 0) {
        const pct = Math.min(99, Math.round((bytes / T3_RUNTIME_BYTES) * 100));
        // Write the row directly (not setT3Stage) so the 3s progress ticks don't spam the stage log.
        await this.store.update(id, { t3Stage: `downloading:${pct}` }).catch(() => undefined);
      }
      await new Promise((res) => setTimeout(res, 3_000));
    }
    if (!up) {
      throw new Error(
        stalled
          ? `T3 download stalled (no progress for ${STALL_MS / 1000}s) — check the pod's network, then retry`
          : `T3 backend didn't answer on :${T3_SERVE_PORT} within ~${Math.round((T3_ENABLE_STALE_MS - 30_000) / 60_000)} min`,
      );
    }
    await this.setT3Stage(id, "starting");
    // ready: T3 in control, clear the wizard. NOTE: we do NOT set previewAppAuth — the pod's own app
    // keeps :3000 (its preview stays owner-auth as normal); T3 is reached via its relay, not the podway
    // preview, so the old delegated-auth flip is neither needed nor wanted (rework 2026-08-25).
    await this.store.update(id, { t3Control: true, t3Since: null, t3Stage: "ready" });
    this.log.info("t3_enable_ready", { podId: id });
  }

  private async clearT3Failure(rec: PodRecord, id: string, e: unknown): Promise<void> {
    this.log.error("t3_enable_failed", { podId: id, err: e });
    // Roll back the "preparing" side-effects so a failed enable doesn't strand the pod with its dev
    // server disabled and :3000 dead (podway first10 hit exactly that — the preview went dark). Mirrors
    // disableT3Backend's restore; best-effort, must never throw over the original failure.
    try {
      const prov = this.providerFor(rec.provider);
      await prov
        .exec(id, [
          "su",
          "-",
          "dev",
          "-c",
          "podway startup remove t3-code >/dev/null 2>&1 || true; pkill -f 't3@latest serve' >/dev/null 2>&1 || true; pkill -f 't3 serve' >/dev/null 2>&1 || true; podway dev enable >/dev/null 2>&1 || true",
        ])
        .catch(() => undefined);
      await this.execRcYield(rec, id, false).catch(() => undefined);
      await prov.patchPodSpec?.(id, { previewAppAuth: false }).catch(() => undefined);
    } catch {
      /* best-effort rollback */
    }
    // Leave t3Control false; surface the failure to the cockpit via t3Stage="error".
    await this.store.update(id, { previewAppAuth: false, t3Control: false, t3Since: null, t3Stage: "error", t3Connected: false }).catch(() => undefined);
  }

  /** T3 enable/disable progress for the cockpit wizard — read from the durable row (t3Since/t3Stage),
   * refresh-safe and consistent with the "in control" banner. `active` while provisioning. */
  async t3Progress(
    ownerId: string,
    id: string,
  ): Promise<{ active: boolean; stage: string | null; startedAt: string | null; inControl: boolean }> {
    const rec = await this.owned(ownerId, id);
    return {
      active: Boolean(rec.t3Since),
      stage: rec.t3Stage,
      startedAt: rec.t3Since,
      inControl: rec.t3Control,
    };
  }

  /** Unstick ORPHANED T3 enables. `runT3Enable` is a detached in-memory task, so a gateway restart
   * mid-enable kills it while `t3_since` stays set — the wizard then polls forever. A live enable
   * self-terminates within the ~300s poll budget, so any pod whose enable has been "in flight" past the
   * stale window (and isn't in control, and isn't a disable) is an orphan → fail it so the wizard
   * surfaces an error and the owner can retry. Idempotent; safe on every maintenance sweep. */
  async reconcileStuckT3Enables(): Promise<string[]> {
    const now = Date.now();
    const stuck: string[] = [];
    let pods: PodRecord[];
    try {
      pods = await this.store.list();
    } catch {
      return stuck;
    }
    for (const rec of pods) {
      if (rec.t3Control || !rec.t3Since || rec.t3Stage === "stopping") continue;
      if (now - Date.parse(rec.t3Since) < T3_ENABLE_STALE_MS) continue;
      this.log.warn("t3_enable_orphaned", { podId: rec.id, since: rec.t3Since });
      await this.clearT3Failure(rec, rec.id, new Error("T3 enable orphaned (gateway restarted mid-enable)")).catch(
        () => undefined,
      );
      stuck.push(rec.id);
    }
    return stuck;
  }

  /** Unstick a HUNG image update. `runPodImageUpdate` is a detached task with no timeout, so an incus
   * operation that hangs after the stop — or a gateway restart mid-recreate — leaves the pod STOPPED
   * and the row flagged `updatingSince`/`updateStage` forever, with the cockpit stuck on "Updating".
   * The task hung (never threw), so `clearUpdateFailure` never fired and there was no reconciler
   * (observed live: test:1 stranded 16+ min, 2026-08-29). Any pod whose update has been in flight past
   * the stale window is treated as hung → wake it back onto its CURRENT image (best-effort) and fail
   * the update so the cockpit shows an error and the owner can retry. Idempotent; safe every sweep. */
  /**
   * Release pods left flagged as QUEUED by a batch that never reached them.
   *
   * The batch clears its own stamps on every exit path, but it cannot clear them if the process is
   * killed outright — and a queued pod's cockpit is BLOCKED, so a stale stamp locks an owner out of
   * a healthy pod indefinitely. That is a worse failure than the mid-edit interruption the stamp
   * exists to prevent, which is why this sweep exists at all.
   *
   * Only clears a stamp that is BOTH past the (generous) stale window and not currently updating —
   * a pod whose turn arrived has `updatingSince` set and is handled by reconcileStuckUpdates.
   */
  async reconcileStrandedQueue(): Promise<string[]> {
    const now = Date.now();
    const released: string[] = [];
    let pods: PodRecord[];
    try {
      pods = await this.store.list();
    } catch {
      return released;
    }
    for (const rec of pods) {
      if (!rec.updateQueuedSince || rec.updatingSince) continue;
      if (now - Date.parse(rec.updateQueuedSince) < QUEUE_STALE_MS) continue;
      this.log.warn("update_queue_stranded_releasing", {
        podId: rec.id,
        queuedSince: rec.updateQueuedSince,
      });
      await this.store.update(rec.id, { updateQueuedSince: null }).catch(() => undefined);
      released.push(rec.id);
    }
    return released;
  }

  async reconcileStuckUpdates(): Promise<string[]> {
    const now = Date.now();
    const stuck: string[] = [];
    let pods: PodRecord[];
    try {
      pods = await this.store.list();
    } catch {
      return stuck;
    }
    for (const id of this.hungRecovery.keys()) if (!pods.some((p) => p.id === id && p.updatingSince)) this.hungRecovery.delete(id);
    for (const rec of pods) {
      if (!rec.updatingSince) continue;
      // A box-to-box move is driven by the operator's move tool, which owns recovery: waking the pod here would
      // start the box-1 source while its copy runs on the target (pod-move.ts).
      if (rec.maintenanceKind === "move") continue;
      // An open operation is stuck when its ACTIVE step passed its hard limit (+1 min grace for a slow
      // box), not after a flat 8 minutes: a step limit names what hung (honest-pod-progress).
      const open = rec.operation && !rec.operation.finishedAt ? rec.operation : null;
      const overdue = open ? overdueStep(open, now - 60_000) : null;
      if (open ? !overdue : now - Date.parse(rec.updatingSince) < UPDATE_STALE_MS) continue;
      // At most once a minute per pod, never two at once: the gateway's sweeps can overlap on a slow box, and
      // each one woke the same pod again — every few seconds on 2026-12-01 (rolling-lion-fa6b).
      const tried = this.hungRecovery.get(rec.id);
      if (tried && (tried.busy || now - tried.at < HUNG_RETRY_MS)) continue;
      if (rec.maintenanceKind === "resume") {
        // The process that was building the machine is gone. Its half-made machine is stopped, not deleted: the
        // next resume adopts it and finishes the job.
        await this.providerFor(rec.provider).sleep(rec.id).catch(() => undefined);
        await this.rebuildFailed(rec, new Error("the machine build stopped answering"), "interrupted");
        stuck.push(rec.id);
        continue;
      }
      const attempt = (tried?.n ?? 0) + 1;
      const mark = { at: now, n: attempt, busy: true };
      this.hungRecovery.set(rec.id, mark);
      try {
      this.log.warn("update_hung_reconciling", {
        podId: rec.id,
        since: rec.updatingSince,
        stage: rec.updateStage,
        attempt,
      });
      // Before declaring failure, ASK whether it actually failed.
      //
      // The row still holds the PRE-update digest — only the update's final write changes it — so a
      // provider now reporting a DIFFERENT image means the recreate genuinely completed and all that
      // was lost is the bookkeeping (a dropped DB connection, a restart mid-flight). Calling that a
      // failure is how "podway ops" was updated THREE times and told its owner it failed three times,
      // every attempt succeeding, while asserting "recovered on its prior image" — false each time:
      // it was on the NEW image (2026-09-07).
      //
      // Deliberately NOT solved in reconcile(). There a disagreement is ambiguous — the provider can
      // legitimately lag a just-finished update, and adopting its value would clobber a correctly
      // updated row. service.test.ts "does not overwrite an existing digest" exists to prevent exactly
      // that, and it caught this mistake when I tried it there first. HERE it is unambiguous, because
      // we know an update was in flight and what the row held before it began.
      try {
        const live = await this.providerFor(rec.provider).getPod(rec.id);
        // Two more conditions, both paid for on 2026-12-17 (dedistock.com left suspended, podway ops
        // marked updated while still on its old machine): Incus reports its CONFIGURED digest, not the
        // instance's, so "a different digest" is true for EVERY in-flight update. Only an update that
        // reached Recreate can have moved the image, and a pod that was running must be running again.
        // ponytail: the step log stands in for the instance's real image; report that from the provider
        // if a pod ever recreates without a "recreating" stage.
        const recreated = !open || (open.kind === "update" && open.steps.some((s) => RECREATED_STEPS.has(s.key)));
        const up = live.status === "running" || rec.status !== "running";
        if (live.imageDigest && live.imageDigest !== rec.imageDigest && recreated && up) {
          this.log.info("update_hung_but_image_moved", {
            podId: rec.id,
            was: (rec.imageDigest ?? "none").slice(0, 12),
            now: live.imageDigest.slice(0, 12),
          });
          await this.store
            .update(rec.id, {
              imageDigest: live.imageDigest,
              bundleId: null, // the new image's own bundle (fast-ship-loop D4)
              status: live.status,
              updatingSince: null,
              updateStage: null,
              maintenanceKind: null,
            })
            .catch(() => undefined);
          await this.opFinish(rec.id, "ok");
          await this.emit(rec, "updated", { to: live.imageDigest }).catch(() => undefined);
          stuck.push(rec.id);
          continue;
        }
      } catch (e) {
        // Unreachable provider — fall through to the existing recover-and-fail path.
        this.log.warn("update_hung_live_check_failed", { podId: rec.id, err: String(e) });
      }
      // Bring the stranded (stopped) pod back up on its EXISTING image — the update failed, so we
      // recover the pod rather than retry. Best-effort: a wake failure must not stop us clearing the
      // flags, or the cockpit stays wedged on "Updating".
      if (attempt <= HUNG_WAKE_ATTEMPTS)
        try {
          await this.providerFor(rec.provider).wake(rec.id);
          await this.store.update(rec.id, { status: "running" }).catch(() => undefined);
        } catch (e) {
          this.log.warn("update_hung_wake_failed", { podId: rec.id, err: e, attempt });
        }
      await this.clearUpdateFailure(
        rec,
        rec.id,
        new Error(
          overdue
            ? `${overdue.def.label} took longer than its ${overdue.def.capSec} s limit, so it was stopped. Your pod was started again${rec.maintenanceKind === "resize" ? " at its old size" : " on its previous version"}.`
            : "image update hung (no progress past the stale window) — pod recovered on its prior image",
        ),
        "interrupted",
      ).catch(() => undefined);
      stuck.push(rec.id);
      } finally {
        mark.busy = false;
      }
    }
    return stuck;
  }

  /** Turn OFF T3 Code control — the exact inverse of enable, and the path that was entirely missing.
   * Stops `t3 serve`, removes its durable startup, returns the preview to owner-auth, restores the
   * Podway dev server on :3000, and hands agent RC back to Podway. Idempotent + safe to re-run: it
   * re-asserts the full Podway-in-control target state. Agents stay signed in (creds untouched). */
  async disableT3Backend(ownerId: string, id: string): Promise<void> {
    const rec = await this.owned(ownerId, id);
    if (rec.status !== "running") throw new ControlError("the pod must be running to turn off T3 Code", "invalid");
    const prov = this.providerFor(rec.provider);
    await this.store.update(id, { t3Since: new Date().toISOString(), t3Stage: "stopping" });
    try {
      // Stop t3 + free the port FIRST, then flip auth back and restore the dev server,
      // so :3000 is never double-bound.
      await prov.exec(id, ["su", "-", "dev", "-c", "podway startup remove t3-code >/dev/null 2>&1 || true; pkill -f 't3@latest serve' >/dev/null 2>&1 || true; pkill -f 't3 serve' >/dev/null 2>&1 || true"]);
      await this.store.update(id, { previewAppAuth: false });
      await prov.patchPodSpec?.(id, { previewAppAuth: false }).catch(() => undefined);
      await prov.exec(id, ["su", "-", "dev", "-c", "podway dev enable >/dev/null 2>&1 || true"]);
      // T3's sessions aren't in our tmux, so there's nothing to `requestHandoff` from — instead drop a
      // pointer note directing the resumed Podway agent at the working tree T3 edited (git diff) + T3's
      // own history. Written BEFORE the yield-back so it's in place when Podway's RC respawns the agent.
      await writeT3HandoffNote({ provider: prov, podId: id, direction: "to-podway", at: new Date().toISOString(), log: this.log });
      // Hand agent remote-control back to Podway (clears both RC-off sentinels + restarts RC).
      await this.execRcYield(rec, id, false);
      await this.store.update(id, { t3Control: false, t3Since: null, t3Stage: null, t3Connected: false });
    } catch (e) {
      await this.store.update(id, { t3Since: null, t3Stage: "error" }).catch(() => undefined);
      throw e;
    }
  }

  /** Mint a fresh T3 pairing token for an already-enabled pod (the "regenerate code" action) —
   * no re-provision, just `auth pairing create` against the running t3. */
  async mintT3Pairing(
    ownerId: string,
    id: string,
    backendUrl: string,
  ): Promise<{ backendUrl: string; token: string; pairUrl: string }> {
    const rec = await this.owned(ownerId, id);
    const prov = this.providerFor(rec.provider);
    const out = await prov.exec(id, [
      "bash",
      "-lc",
      `T3CODE_NO_BROWSER=1 npx --yes t3@latest auth pairing create --base-dir /home/dev/.t3 --ttl 24h --label podway --base-url ${JSON.stringify(backendUrl)} --json 2>/dev/null`,
    ]);
    const token = this.t3Credential(out.stdout);
    return { backendUrl, token, pairUrl: `${backendUrl}/pair#token=${token}` };
  }

  /** Fleet-updates (C): the pod's auto-update opt-out. "off" excludes it from the "update idle pods"
   * bulk action (a pod running a service the owner updates deliberately); "inherit" includes it. */
  /** App watch on/off for one pod (Settings → Watch app). Owner-scoped. */
  async setAppWatch(ownerId: string, id: string, on: boolean): Promise<PodRecord> {
    await this.owned(ownerId, id);
    return this.store.update(id, { appWatch: on });
  }

  /** Automatic app updates on/off for one pod (Settings → Automatic app updates). Owner-scoped. */
  async setAppAutoUpdate(ownerId: string, id: string, on: boolean): Promise<PodRecord> {
    await this.owned(ownerId, id);
    return this.store.update(id, { appAutoUpdate: on });
  }

  /** Running app pods with automatic app updates on, for the weekly SAFE-update sweep (app-auto-update.ts). */
  async listAutoUpdateAppPods(): Promise<
    { id: string; name: string | null; ownerId: string; app: string; checkedAt: string | null; busy: boolean; agentSignedIn: boolean }[]
  > {
    const byId = new Map((await this.store.list()).map((p) => [p.id, p]));
    const out = [];
    for (const w of await this.listWatchedAppPods({ includeUnwatched: true })) {
      const p = byId.get(w.id)!;
      if (p.appAutoUpdate === false) continue;
      out.push({ ...w, checkedAt: p.appUpdateCheckedAt ?? null, busy: !!(p.updatingSince || p.updateQueuedSince || p.maintenanceKind), agentSignedIn: !!p.authedAt });
    }
    return out;
  }

  async markAppUpdateChecked(id: string, atIso: string): Promise<void> {
    await this.store.update(id, { appUpdateCheckedAt: atIso });
  }

  /** Run the pod's app engine (`~/work/bin/app-admin.sh <args>`) as `dev`. `args` are passed as separate
   * shell words, single-quoted. A long job (safe-upgrade) passes a long `timeoutSecs`. */
  async appAdmin(id: string, args: string[], timeoutSecs = 120): Promise<{ exitCode: number; stdout: string }> {
    const rec = await this.store.get(id);
    if (!rec) throw new Error(`pod ${id} not found`);
    const q = args.map((a) => `'${a.replace(/'/g, `'\\''`)}'`).join(" ");
    const r = await this.providerFor(rec.provider).exec(
      id,
      ["su", "-", "dev", "-c", `cd ~/work && APP_ADMIN_DIR=$HOME/work bin/app-admin.sh ${q} 2>&1`],
      { timeoutSecs },
    );
    return { exitCode: r.exitCode, stdout: r.stdout ?? "" };
  }

  /** Versions whose automatic app update rolled back on this pod (from its app_auto_update events). */
  async failedAppVersions(id: string): Promise<string[]> {
    return (await this.store.listEvents(id))
      .filter((e) => e.type === "app_auto_update" && ["rolled_back", "rollback_failed"].includes(String(e.meta?.result)))
      .map((e) => String(e.meta?.to));
  }

  /** The weekly app update record on the pod's timeline. */
  async recordAppAutoUpdate(rec: Pick<PodRecord, "id" | "ownerId">, meta: Record<string, unknown>): Promise<void> {
    await this.emit(rec, "app_auto_update", meta);
  }

  /** "Made with Podway" badge: the owner's explicit choice (badge.ts badgeOn; null = default by plan). */
  async setBadge(ownerId: string, id: string, on: boolean): Promise<PodRecord> {
    await this.owned(ownerId, id);
    return this.store.update(id, { badge: on });
  }

  /** Running app pods with app watch on (an app env ships an app.manifest), with the app's title. */
  async listWatchedAppPods(opts: { includeUnwatched?: boolean } = {}): Promise<{ id: string; name: string | null; ownerId: string; app: string }[]> {
    const root = this.config.environmentsRoot;
    const out = [];
    for (const p of await this.store.list()) {
      if (p.status !== "running" || (p.appWatch === false && !opts.includeUnwatched) || !isSafeName(p.environmentName)) continue;
      const dir = path.join(root, p.environmentName);
      if (!(await access(path.join(dir, "app.manifest")).then(() => true, () => false))) continue;
      // ponytail: the title by regex, not a full env parse — a missing title falls back to the env name.
      const yaml = await readFile(path.join(dir, "podway.yaml"), "utf8").catch(() => "");
      const title = /^\s+title:\s*"?([^"\n]+?)"?\s*$/m.exec(yaml)?.[1] ?? p.environmentName;
      out.push({ id: p.id, name: p.name, ownerId: p.ownerId, app: title });
    }
    return out;
  }

  /** Every running pod with what it says about itself (fleet health alerts). One /healthz read each,
   * one at a time so a big fleet never bursts the box. */
  async fleetHealthSnapshot(): Promise<{ id: string; name: string | null; health: PodHealth }[]> {
    const out = [];
    for (const p of await this.store.list()) {
      if (p.status !== "running") continue;
      out.push({ id: p.id, name: p.name, health: await this.readHealth(p) });
    }
    return out;
  }

  /** One app-watch check, run in the pod as `dev`: does the app answer, are its containers running, is
   * the home disk full? Plain words for the owner's email. An unreachable pod reads as healthy here —
   * the pod itself being down is the reconciler's job, not an app incident. */
  async appHealth(id: string): Promise<{ down: string | null; warn: string | null; settingUp?: boolean }> {
    const rec = await this.store.get(id);
    if (!rec) return { down: null, warn: null };
    // The app's own compose project + health URL come from its app.manifest, exactly as app-admin.sh
    // reads them — a bare `docker compose` in ~/work would address a DIFFERENT (empty) project "work".
    const script =
      `${APP_SETUP_GATE}${APP_ENV} ` +
      "printf 'http=%s\\n' \"$(curl -s -o /dev/null -m 15 -H 'Accept: text/html' -w '%{http_code}' \"${APP_HEALTH_URL:-http://127.0.0.1:3000/}\")\"; " +
      "docker compose ps -a --format '{{.Service}} {{.State}} {{.ExitCode}}' 2>/dev/null | awk -v main=\"$APP_SERVICE\" " +
      "'$2==\"restarting\"||$2==\"dead\"||$2==\"paused\"||($2==\"exited\"&&($3!=0||$1==main)){print \"bad=\"$1\"(\"$2\")\"}'; " +
      "df -P /home/dev | awk 'NR==2{gsub(\"%\",\"\",$5);print \"disk=\"$5}'";
    const r = await this.providerFor(rec.provider).exec(id, ["su", "-", "dev", "-c", script]).catch(() => null);
    if (!r || r.exitCode !== 0) return { down: null, warn: null };
    return parseAppHealth(r.stdout ?? "");
  }

  /** The safe fix for a down app: start what is missing, then restart the stack. Volumes (data) are kept.
   * false = not touched, because the app's first setup is not done (APP_SETUP_GATE). */
  async restartApp(id: string): Promise<boolean> {
    const rec = await this.store.get(id);
    if (!rec) return false;
    const r = await this.providerFor(rec.provider)
      .exec(id, ["su", "-", "dev", "-c", `${APP_SETUP_GATE}${APP_ENV} docker compose unpause >/dev/null 2>&1; docker compose up -d >/dev/null 2>&1; docker compose restart >/dev/null 2>&1`])
      .catch(() => undefined);
    return !/^setup=/m.test(r?.stdout ?? "");
  }

  /** OWNER-SCOPED "Restart app" (cockpit Admin and Secrets tabs): restart a hung app without touching the
   * pod, and give it the keys from the Secrets tab (SYNC_APP_KEYS): `docker compose restart <APP_SERVICE>`,
   * or `up -d` when the keys changed. Same exec channel as doctor/app watch, so both editions run it. Data
   * volumes are kept. Throws (with the output's tail) when the pod has no app or the restart fails. */
  async restartAppForOwner(ownerId: string, id: string): Promise<void> {
    const rec = await this.owned(ownerId, id);
    if (rec.status !== "running") throw new ControlError("the pod must be running to restart its app", "invalid");
    const script =
      "cd ~/work 2>/dev/null && [ -f app.manifest ] || { echo 'this pod has no app to restart'; exit 3; }; " +
      // A failed setup stopped the app so that no stranger becomes its admin (see APP_SETUP_GATE).
      "[ -f ~/.podway-setup-done ] || { echo 'the app is not set up yet. If its setup failed, restart the pod to try again'; exit 4; }; " +
      `. ./app.manifest; export COMPOSE_PROJECT_NAME="$APP_PROJECT"; ${SYNC_APP_KEYS}` +
      // Changed keys: an app with its own bin/configure.sh (OpenClaw) reads them only there; then `up` makes
      // the new containers. A failure forgets the keys, so the next try starts over. No change = plain restart.
      '{ if [ -n "$keys_changed" ]; then { [ ! -x bin/configure.sh ] || APP_ADMIN_DIR="$PWD" bin/configure.sh; } && docker compose up -d --no-deps $svcs || { rm -f "$keyfile"; exit 1; }; ' +
      'else docker compose restart "$APP_SERVICE"; fi; } 2>&1';
    const r = await this.providerFor(rec.provider).exec(id, ["su", "-", "dev", "-c", script], { timeoutSecs: 180 });
    if (r.exitCode !== 0) {
      const tail = (r.stdout ?? "").trim().split("\n").slice(-2).join(" ").slice(0, 200);
      throw new ControlError(tail || `the app restart failed (exit ${r.exitCode})`, "invalid");
    }
    await this.emit(rec, "app_restarted", { by: "owner", at: new Date().toISOString() });
  }

  async setAutoUpdate(ownerId: string, id: string, autoUpdate: "inherit" | "off"): Promise<PodRecord> {
    await this.owned(ownerId, id);
    return this.store.update(id, { autoUpdate });
  }

  /** Fleet-updates (A): pods eligible for a bulk idle-update — behind the pinned image, running, NOT
   * excluded (autoUpdate="off"), and genuinely IDLE (agent idle now AND no real activity for
   * `dwellMs`, so an agent merely paused between turns isn't interrupted). `pin` is the image-digest
   * pin (the web reads it from env, provider-specific); a null pin makes nothing eligible. */
  async updatableIdlePods(ownerId: string, pin: string | null, dwellMs: number): Promise<string[]> {
    return [...(await this.idleUpdateReasons(ownerId, pin, dwellMs)).keys()];
  }

  /** Every pod the night run may update, with WHY it qualifies — recorded on each update so an
   * interrupted question can be audited (owner, 2026-10-21). Same rules as before. */
  async idleUpdateReasons(
    ownerId: string,
    pin: string | null,
    dwellMs: number,
    /** Which pods count as behind. Default: behind the pinned image. Bundle auto-apply passes its own. */
    behind?: (p: PodRecord) => boolean,
    /** `only`: look at these pods alone (the update-when-idle sweep). `skipped`: collects WHY each other
     * behind pod was left out — the owner's bulk update reports it. */
    /** `maxAgeMs`: how old the live signals may be (default: the 10 s poll cache); 0 for a fresh read. */
    /** `turnOf`: this one pod's turn has come. Probes it alone, never from a cache or a probe already under way;
     * ignores its own queued mark; a pod that does not answer is not eligible. */
    opts: { only?: ReadonlySet<string>; skipped?: Map<string, UpdateSkipReason>; maxAgeMs?: number; turnOf?: string } = {},
  ): Promise<Map<string, { reason: IdleUpdateReason; idleMin: number; agentStatus: string | null }>> {
    const out = new Map<string, { reason: IdleUpdateReason; idleMin: number; agentStatus: string | null }>();
    if (!pin && !behind) return out;
    const isTarget = behind ?? ((p: PodRecord) => isBehind(p, pin!));
    const skip = (id: string, why: UpdateSkipReason) => opts.skipped?.set(id, why);
    const now = Date.now();
    const [pods, live] = await Promise.all([this.listPods(ownerId), opts.turnOf ? this.gatherLiveSignals(ownerId, opts.turnOf) : this.ownerLiveSignals(ownerId, { maxAgeMs: opts.maxAgeMs })]);
    const liveBy = new Map(live.map((l) => [l.id, l]));
    for (const p of pods) {
      if (opts.only && !opts.only.has(p.id)) continue;
      if (opts.turnOf && (p.id !== opts.turnOf || liveBy.get(p.id)?.unreachable !== false)) continue;
      if (!isTarget(p)) continue;
      // Already updating, or queued in a running batch: spoken for, so neither offered nor "skipped".
      if (p.updatingSince || (!opts.turnOf && p.updateQueuedSince && now - Date.parse(p.updateQueuedSince) < QUEUE_STALE_MS)) continue;
      if (p.status !== "running") {
        skip(p.id, "not running");
        continue;
      }
      if (p.autoUpdate === "off") {
        skip(p.id, "auto-update off"); // owner excluded it (C)
        continue;
      }
      // T3 drives the pod's session (Claude yields to T3, so its status is always null); an auto-update
      // recreates the pod and would interrupt the live T3 session. Never auto-update a T3 pod (owner
      // decision, 2026-08-26) — it updates manually via Settings → Update.
      if (p.t3Control) {
        skip(p.id, "T3 drives it");
        continue;
      }
      const l = liveBy.get(p.id);
      if (activeUpdateHold(l, now)) {
        skip(p.id, "a job holds updates"); // a running job holds updates (update-hold)
        continue;
      }
      // TRUE idle time — the agent's session-file mtime (counts app/RC + autonomous turns), falling
      // back to lastActiveAt only when the image doesn't report it.
      const idleMs = l?.agentIdleMs ?? now - Date.parse(p.lastActiveAt);
      const meta = { idleMin: Math.round(idleMs / 60_000), agentStatus: l?.agentStatus ?? null };
      if (l?.agentStatus === "waiting" && idleMs >= STALE_WAITING_MS) {
        out.set(p.id, { reason: "stale_question", ...meta }); // abandoned question
        continue;
      }
      // "shell" = someone is typing in a plain shell — but older pod-agents also report it while both
      // agents run (5 pods, 2026-11-05), which kept them out of every idle update. When Codex says it is
      // idle, the shell reading is that misreport; the dwell on the session-file idle time below still
      // guards a Claude that is really working.
      // "shell" is ALSO an idle Claude with a background task (a server it started): the GTM pod read
      // "shell" for days and never got a night update (2026-11-11). New pod-agents refine that to "idle"
      // (signals.ts); for older ones, a "shell" whose session file has been quiet for the whole dwell is
      // idle too. The update runs the handoff first, so the agent notes and restarts its tasks (owner).
      const quietShell = l?.agentStatus === "shell" && idleMs >= dwellMs;
      const shellBusy = l?.agentStatus === "shell" && l?.codexStatus !== "idle" && !quietShell;
      if (l?.agentStatus === "waiting") {
        skip(p.id, "waiting for you"); // a question the owner may still answer
        continue;
      }
      const anyBusy = l?.agentStatus === "busy" || shellBusy || l?.codexStatus === "busy";
      if (anyBusy) {
        skip(p.id, "busy"); // a busy agent blocks the update
        continue;
      }
      // Eligible = at least one agent AFFIRMATIVELY idle for the dwell, OR the agent status is UNKNOWN
      // (both null — Claude not reporting, e.g. sitting at a gate) but the pod has been demonstrably
      // inactive for a MUCH longer window. The second arm covers a pod we can't confirm live but which
      // is clearly abandoned (test:1: null status, inactive ~2 days) — owner: idle-by-inactivity.
      const someIdle = l?.agentStatus === "idle" || l?.codexStatus === "idle" || quietShell;
      const statusUnknown = l?.agentStatus == null && l?.codexStatus == null;
      if (someIdle && idleMs >= dwellMs) out.set(p.id, { reason: "idle", ...meta });
      else if (statusUnknown && idleMs >= UNKNOWN_STATUS_IDLE_MS) out.set(p.id, { reason: "inactive_unknown_status", ...meta });
      else skip(p.id, "busy"); // in use a moment ago — not idle for the dwell yet
    }
    return out;
  }

  /** The owner's bulk "Update idle pods", decided ONCE on the server: the pods it would start now (and
   * which kind), and every other behind pod with the plain reason it waits. The dashboard button, its
   * modal and the action all read this — no second copy of the rules (owner, 2026-11-12). A pod behind the
   * pinned image gets a full update; one behind only the bundle (`bundleBehind`) gets a quick one. */
  async bulkUpdatePlan(
    ownerId: string,
    pin: string | null,
    dwellMs: number,
    opts: { bundleBehind?: (p: PodRecord) => boolean; only?: ReadonlySet<string>; maxAgeMs?: number } = {},
  ): Promise<{ pods: (BulkPlanPod & { why: { reason: IdleUpdateReason; idleMin: number; agentStatus: string | null } })[]; skipped: BulkSkip[] }> {
    const imageBehind = (p: PodRecord) => !!pin && isBehind(p, pin);
    const skipped = new Map<string, UpdateSkipReason>();
    const reasons = await this.idleUpdateReasons(ownerId, pin, dwellMs, (p) => imageBehind(p) || !!opts.bundleBehind?.(p), {
      only: opts.only,
      skipped,
      maxAgeMs: opts.maxAgeMs,
    });
    const byId = new Map((await this.store.listByOwner(ownerId)).map((p) => [p.id, p]));
    const name = (id: string) => byId.get(id)?.name?.trim() || id;
    return {
      pods: [...reasons].map(([id, why]) => {
        const p = byId.get(id);
        return { id, name: name(id), kind: p && imageBehind(p) ? "full" : "quick", idleMs: why.idleMin * 60_000, digest: p?.imageDigest ?? null, why };
      }),
      skipped: [...skipped].map(([id, reason]) => ({ id, name: name(id), reason })),
    };
  }

  /** Start the bulk update from ONE plan (bulkUpdatePlan): full updates recreate `concurrency` at a time,
   * quick ones switch bundles in the background. Every pod skipped for a reason that ends by itself (busy,
   * waiting, a held job) is marked "update when idle" — the gateway sweep updates it later. */
  async startBulkUpdate(
    ownerId: string,
    pin: string | null,
    dwellMs: number,
    image: string,
    opts: {
      bundle?: { delivery: BundleDelivery; behind: (p: PodRecord) => boolean };
      only?: ReadonlySet<string>;
      concurrency?: number;
      /** An automatic run (the update-when-idle sweep), not the owner's click: quiet failures + one retry. */
      auto?: boolean;
    } = {},
  ): Promise<{ started: string[]; skipped: BulkSkip[] }> {
    const { bundle, concurrency = BULK_UPDATE_CONCURRENCY, auto = false } = opts;
    // A FRESH read of the agents: this decides whether to interrupt them, so the 10 s poll cache is too old
    // (a pod that just turned busy was started anyway, owner 2026-11-12).
    const plan = await this.bulkUpdatePlan(ownerId, pin, dwellMs, { bundleBehind: bundle?.behind, only: opts.only, maxAgeMs: 0 });
    const full = plan.pods.filter((p) => p.kind === "full");
    const quick = bundle ? plan.pods.filter((p) => p.kind === "quick").map((p) => p.id) : [];
    for (const p of full) {
      const rec = await this.store.get(p.id).catch(() => null);
      if (rec) await this.emit(rec, "night_update_reason", p.why).catch(() => undefined);
    }
    const started = [...full.map((p) => p.id), ...quick];
    // Queueing clears "update when idle"; a pod found busy at its turn gets its FIRST stamp back, so the sweep
    // tries it again later and the one-day expiry still holds.
    const marks = new Map((auto ? await this.store.listByOwner(ownerId) : []).map((p) => [p.id, p.updateWhenIdleSince ?? null]));
    const autoRun = (behind?: (p: PodRecord) => boolean): AutoRun | undefined => {
      if (!auto) return undefined;
      const idle = this.stillIdle(ownerId, pin, dwellMs, behind);
      return {
        attempt: 1,
        stillOk: async (id) => {
          const ok = await idle(id).catch(() => false);
          if (!ok) await this.store.update(id, { updateWhenIdleSince: marks.get(id) ?? null }).catch(() => undefined);
          return ok;
        },
      };
    };
    await this.markUpdateQueue(started);
    if (full.length) void this.runIdleUpdateBatch(ownerId, full.map((p) => p.id), image, concurrency, autoRun());
    if (quick.length)
      void this.runBundleLanes(ownerId, quick, bundle!.delivery, concurrency, autoRun(this.bundleOnly(pin, bundle!.behind))).catch((e) =>
        this.log.warn("bulk_bundle_update_failed", { ownerId, err: String(e) }),
      );
    await this.markUpdateWhenIdle(plan.skipped.filter((s) => UPDATE_WHEN_IDLE_REASONS.has(s.reason)).map((s) => s.id));
    return { started, skipped: plan.skipped };
  }

  /** Mark pods "update when idle" — keeps the FIRST stamp, so the one-day expiry counts from the skip. */
  async markUpdateWhenIdle(ids: string[]): Promise<void> {
    const at = new Date().toISOString();
    for (const id of ids) {
      const rec = await this.store.get(id).catch(() => null);
      if (rec && !rec.updateWhenIdleSince) await this.store.update(id, { updateWhenIdleSince: at }).catch(() => undefined);
    }
  }

  /** The update-when-idle sweep for one owner: drop stale marks (no longer behind, or older than a day),
   * then run the bulk update on the marked pods alone — same rules, same handoff, same concurrency. */
  async updatePendingWhenIdle(
    ownerId: string,
    pin: string | null,
    dwellMs: number,
    image: string,
    bundle?: { delivery: BundleDelivery; behind: (p: PodRecord) => boolean },
  ): Promise<string[]> {
    const now = Date.now();
    const keep = new Set<string>();
    for (const p of await this.store.listByOwner(ownerId)) {
      if (!p.updateWhenIdleSince) continue;
      const behind = (!!pin && isBehind(p, pin)) || !!bundle?.behind(p);
      if (behind && now - Date.parse(p.updateWhenIdleSince) < UPDATE_WHEN_IDLE_TTL_MS) keep.add(p.id);
      else await this.store.update(p.id, { updateWhenIdleSince: null }).catch(() => undefined);
    }
    if (!keep.size) return [];
    return (await this.startBulkUpdate(ownerId, pin, dwellMs, image, { bundle, only: keep, auto: true })).started;
  }

  /** Night auto-update summary: every pod of this owner that is behind the pin (eligible or not). */
  /** When this pod's agent was asked to get ready for `pin` (latest ask), or null. */
  private async updateRequestedAt(id: string, pin: string): Promise<number | null> {
    const asks = (await this.store.listEvents(id).catch(() => [] as PodEvent[]))
      .filter((e) => e.type === "update_requested" && e.meta?.pin === pin)
      .map((e) => Date.parse(e.at));
    return asks.length ? Math.max(...asks) : null;
  }

  /** A behind pod we may ask / update: running, not mid-update, auto-update on, not driven by T3. */
  private readyCandidate(p: PodRecord): boolean {
    return p.status === "running" && !p.updatingSince && p.autoUpdate !== "off" && !p.t3Control;
  }

  /** Ask the agents of behind pods the night run could not update to get ready — ONCE per target image.
   * Returns the ids asked now. A pod already asked for this pin is left alone. */
  async askBusyPodsToGetReady(ownerId: string, pin: string | null, skip: string[] = []): Promise<string[]> {
    if (!pin) return [];
    const asked: string[] = [];
    for (const p of await this.podsBehind(ownerId, pin)) {
      if (!this.readyCandidate(p) || skip.includes(p.id)) continue;
      if (await this.updateRequestedAt(p.id, pin)) continue;
      try {
        await this.sendAgentInput(ownerId, p.id, p.agents?.[0] ?? "claude-code", UPDATE_READY_REQUEST);
      } catch (e) {
        this.log.warn("update_request_send_failed", { id: p.id, err: String(e) });
        continue;
      }
      await this.emit(p, "update_requested", { pin });
      asked.push(p.id);
    }
    return asked;
  }

  /** Update the behind pods whose agent said ready (its ready file is newer than our ask). Any time of
   * day — the agent picked a safe point. Returns the ids started. */
  async updateReadyPods(ownerId: string, pin: string | null, image: string, concurrency = BULK_UPDATE_CONCURRENCY): Promise<string[]> {
    if (!pin) return [];
    const ready: PodRecord[] = [];
    const held = await this.updateHolds(ownerId);
    for (const p of await this.podsBehind(ownerId, pin)) {
      if (!this.readyCandidate(p) || held.has(p.id)) continue; // a ready agent is no reason to kill a held job
      const askedAt = await this.updateRequestedAt(p.id, pin);
      if (!askedAt) continue;
      const r = await this.providerFor(p.provider)
        .exec(p.id, ["sh", "-c", `stat -c %Y ${UPDATE_READY_FILE} 2>/dev/null || echo 0`])
        .catch(() => null);
      const readyAt = Number((r?.stdout ?? "0").trim()) * 1000;
      if (readyAt > askedAt) ready.push(p);
    }
    if (!ready.length) return [];
    for (const p of ready) await this.emit(p, "update_when_ready", { pin });
    const ids = ready.map((p) => p.id);
    await this.markUpdateQueue(ids);
    // Auto, no same-night retry. The agent chose this moment, so "idle" is not asked again, only the rest.
    const stillOk = async (id: string): Promise<boolean> => {
      const l = (await this.gatherLiveSignals(ownerId, id)).find((x) => x.id === id);
      const p = await this.store.get(id);
      return !!p && this.readyCandidate(p) && l?.unreachable === false && !activeUpdateHold(l, Date.now());
    };
    void this.runIdleUpdateBatch(ownerId, ids, image, concurrency, { attempt: 1, stillOk }, false);
    return ids;
  }

  /** Names of the owner's pods updated because their agent said ready, since `sinceMs` (night email). */
  async readyUpdatesSince(ownerId: string, sinceMs: number): Promise<string[]> {
    const names: string[] = [];
    for (const p of await this.listPods(ownerId)) {
      const evs = await this.store.listEvents(p.id).catch(() => [] as PodEvent[]);
      if (evs.some((e) => e.type === "update_when_ready" && Date.parse(e.at) > sinceMs)) names.push(p.name ?? p.id);
    }
    return names;
  }

  /** pod id → its first active update hold (`podway hold`, a running scheduled job). */
  async updateHolds(ownerId: string): Promise<Map<string, UpdateHold>> {
    const now = Date.now();
    const out = new Map<string, UpdateHold>();
    for (const l of await this.ownerLiveSignals(ownerId).catch(() => [])) {
      const h = activeUpdateHold(l, now);
      if (h) out.set(l.id, h);
    }
    return out;
  }

  async podsBehind(ownerId: string, pin: string | null): Promise<PodRecord[]> {
    if (!pin) return [];
    return (await this.listPods(ownerId)).filter((p) => isBehind(p, pin));
  }

  /** Fleet-updates (A): start an image update on every eligible idle pod. Kicks each off sequentially
   * (startPodImageUpdate returns immediately; the recreate runs async) so we don't burst the box, and
   * re-checks eligibility server-side — never trusts a client-supplied list.
   * `started`: queued now. `waiting`: eligible, but over tonight's cap (not queued). `done`: the ids that
   * really updated, once the batch has ended. */
  async updateIdlePods(
    ownerId: string,
    pin: string | null,
    dwellMs: number,
    image: string,
    concurrency = BULK_UPDATE_CONCURRENCY,
    opts: NightRunOpts = {},
  ): Promise<{ started: string[]; waiting: string[]; done: Promise<string[]> }> {
    const reasons = await this.idleUpdateReasons(ownerId, pin, dwellMs, undefined, { only: opts.only });
    const slugs = await this.takeNightSlots([...reasons.keys()], opts.night);
    const waiting = [...reasons.keys()].filter((id) => !slugs.includes(id));
    if (slugs.length === 0) return { started: [], waiting, done: Promise.resolve([]) };
    // Record WHY each pod qualified before it is recreated (an old question is interrupted by design).
    for (const id of slugs) {
      const why = reasons.get(id)!;
      const rec = await this.store.get(id).catch(() => null);
      if (rec) await this.emit(rec, "night_update_reason", why).catch(() => undefined);
    }
    // Mark the WHOLE batch queued before any of it starts — the same thing the admin API route does,
    // and it was missing here (owner report, 2026-09-07: "shows updating 5, but the 2 in Q are shown
    // as regular cards"). With concurrency 3, pods 4..N sat with no durable marker at all: their
    // cards read as ordinary idle pods, and the bulk button re-offered them as "Update 2 idle pods"
    // because the only thing hiding them was per-session client state that any re-render resets.
    //
    // markUpdateStarted() clears each pod's stamp when its own recreate begins, so the badge never
    // outlives the wait it describes.
    await this.markUpdateQueue(slugs);
    // Process the recreates in the BACKGROUND, at most `concurrency` at once — firing all N at once
    // was N simultaneous Incus recreates on the box (a thundering herd at fleet scale). Detached so
    // the action returns immediately; each pod's row flips to "updating" only when its recreate
    // actually starts, so the cards roll through the waves honestly.
    const done = this.runIdleUpdateBatch(ownerId, slugs, image, concurrency, {
      attempt: 1,
      stillOk: this.stillIdle(ownerId, pin, dwellMs),
      mayStart: opts.mayStart,
    });
    return { started: slugs, waiting, done };
  }

  /** The ids that still fit under tonight's per-box cap (no `night` = no cap). A picked pod keeps its slot even
   * if its update is deferred. ponytail: counted in memory, so a gateway restart inside the window starts the
   * count again; count tonight's `updated` events if that ever matters. */
  private async takeNightSlots(ids: string[], night?: string): Promise<string[]> {
    if (!night) return ids;
    const out: string[] = [];
    for (const id of ids) {
      const key = `${night} ${this.boxOf((await this.store.get(id).catch(() => null))?.provider)}`;
      const used = this.nightUsed.get(key) ?? 0;
      if (!(used < (this.config.nightMaxPerBox ?? NIGHT_MAX_PER_BOX))) continue;
      this.nightUsed.set(key, used + 1);
      out.push(id);
    }
    return out;
  }

  /** Idle pods a bundle update reaches: behind the bundle, NOT behind the pinned image (the image update
   * takes those), under the same idle rules as the image update. One rule for the night run and the
   * owner's bulk "Update idle pods" (bundle-only pods showed "Update available" but no bulk button). */
  async idleBundlePods(ownerId: string, pin: string | null, dwellMs: number, behind: (p: PodRecord) => boolean, only?: ReadonlySet<string>): Promise<string[]> {
    return [...(await this.idleUpdateReasons(ownerId, pin, dwellMs, this.bundleOnly(pin, behind), { only })).keys()];
  }

  /** Behind the bundle and NOT behind the pinned image. */
  private bundleOnly(pin: string | null, behind: (p: PodRecord) => boolean): (p: PodRecord) => boolean {
    return (p) => !(pin && isBehind(p, pin)) && behind(p);
  }

  /**
   * Bundle auto-apply (fast-ship-loop D4, owner decision 2026-11-02): the current app bundle reaches IDLE
   * pods under exactly the rules of the image auto-update (idleUpdateReasons: running, auto-update on, no
   * T3, no update hold, idle for the dwell) and the same concurrency. A pod behind the pinned IMAGE is left
   * to the image update (a new image already carries a bundle); `behind` decides the rest. Returns the ids
   * it applied to; awaits the batch (a bundle switch takes seconds, not a recreate's minutes).
   */
  async applyBundleToIdlePods(
    ownerId: string,
    pin: string | null,
    dwellMs: number,
    bundle: BundleDelivery,
    behind: (p: PodRecord) => boolean,
    concurrency = BULK_UPDATE_CONCURRENCY,
    opts: NightRunOpts = {},
  ): Promise<string[]> {
    const ids = await this.takeNightSlots(await this.idleBundlePods(ownerId, pin, dwellMs, behind, opts.only), opts.night);
    const stillOk = this.stillIdle(ownerId, pin, dwellMs, this.bundleOnly(pin, behind));
    return this.runBundleLanes(ownerId, ids, bundle, concurrency, { attempt: 1, stillOk, mayStart: opts.mayStart });
  }

  /** Whether a picked pod is still eligible when its turn comes, by the same rules: an agent that started
   * working since it was picked (or since the first try) is never interrupted. */
  private stillIdle(ownerId: string, pin: string | null, dwellMs: number, behind?: (p: PodRecord) => boolean): (id: string) => Promise<boolean> {
    return async (id) => (await this.idleUpdateReasons(ownerId, pin, dwellMs, behind, { turnOf: id })).has(id);
  }

  /** Switch these pods' bundles, `concurrency` at a time. Returns the ids that switched. */
  private async runBundleLanes(ownerId: string, ids: string[], bundle: BundleDelivery, concurrency = BULK_UPDATE_CONCURRENCY, auto?: AutoRun): Promise<string[]> {
    const done: string[] = [];
    let next = 0;
    const lane = async (): Promise<void> => {
      while (next < ids.length) {
        const id = ids[next++]!;
        // A bundle switch restarts pod-agent and pulls parts: it shares the box-wide ceiling with recreates.
        await (await this.boxOfPod(id)).gate.run(`bundle:${id}`, async () => {
          if (auto && (await this.autoDeferred(ownerId, id, "bundle", auto))) return;
          // The same per-pod guard as the owner's Update click: a pod already updating (an overlapping
          // sweep, or a manual Update) is skipped, never switched twice (2026-11-04).
          const rec = await this.claimBundleUpdate(ownerId, id, bundle).catch((e) => {
            this.log.warn("bundle_auto_apply_failed", { id, err: String(e) });
            return null;
          });
          if (!rec) return;
          // ponytail: no same-night retry for bundles (a switch is seconds; the next night retries it).
          const r = await this.runBundleUpdate(ownerId, rec, id, bundle, auto);
          if (r.ok) done.push(id);
        });
      }
    };
    await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, ids.length)) }, () => lane()));
    return done;
  }

  /**
   * The box-health gate for one AUTOMATIC update (caller holds a slot of its box's gate). Turns are taken one at a
   * time per box, AUTO_RECREATE_GAP_MS apart, and only while the box is healthy (boxUnhealthy) and
   * this process is not overloaded (config.autoHold). Unhealthy for BOX_HEALTH_MAX_WAIT_MS → this and every automatic update on that box for
   * AUTO_PAUSE_MS is deferred: a quiet `update_deferred` (reason box_busy) — no banner, no email, no
   * same-night retry. Returns true when deferred. A provider with no hostHealth (self-host) is only staggered.
   * `mayStart` false (the owner's night is over) or `stillOk` not true (the agent works again, or did not
   * answer) → not started and no event: a later run takes it.
   */
  private async autoDeferred(ownerId: string, id: string, kind: "image" | "bundle", auto: AutoRun): Promise<boolean> {
    const rec = await this.store.get(id).catch(() => null);
    if (!rec || rec.ownerId !== ownerId) return false; // the update itself reports a missing pod
    const box = this.box(rec.provider);
    const turn = box.turns.then(() => this.waitAutoTurn(box, this.providerFor(rec.provider), id, auto));
    box.turns = turn.catch(() => undefined);
    const reason = await turn;
    if (!reason) return false;
    await this.clearUpdateQueue([id]);
    if (reason === NIGHT_OVER || reason === NOT_IDLE) {
      this.log.info("auto_update_not_started", { podId: id, kind, reason });
      return true;
    }
    await this.emit(rec, "update_deferred", { reason: "box_busy", error: reason, message: UNTOUCHED_MSG, touched: false, kind }).catch(
      () => undefined,
    );
    return true;
  }

  /** null = go; otherwise why the box is not fit for an automatic update. */
  private async waitAutoTurn(box: BoxTurns, prov: SandboxProvider, id: string, auto: AutoRun): Promise<string | null> {
    const mayStart = auto.mayStart ?? (() => true);
    const { gapMs = AUTO_RECREATE_GAP_MS, pollMs = 30_000, maxWaitMs = BOX_HEALTH_MAX_WAIT_MS } = this.config.autoGate ?? {};
    if (!mayStart()) return NIGHT_OVER;
    if (box.pause && Date.now() < box.pause.until) return box.pause.reason;
    const gap = box.lastStart + gapMs - Date.now();
    if (gap > 0) await new Promise((r) => setTimeout(r, gap));
    const deadline = Date.now() + maxWaitMs;
    for (;;) {
      if (!mayStart()) return NIGHT_OVER;
      const bad = this.config.autoHold?.() ?? (await this.boxUnhealthy(prov));
      if (!bad) break;
      if (Date.now() >= deadline) {
        box.pause = { until: Date.now() + AUTO_PAUSE_MS, reason: bad };
        this.log.warn("auto_update_paused_box_busy", { reason: bad, pauseMs: AUTO_PAUSE_MS });
        return bad;
      }
      this.log.info("auto_update_waiting_box_busy", { reason: bad });
      await new Promise((r) => setTimeout(r, pollMs));
    }
    // Last, so nothing waits between this answer and the start. A pod that is not started leaves the gap unused.
    const ok = await Promise.race([
      auto.stillOk(id).catch(() => false),
      new Promise<false>((r) => setTimeout(() => r(false), STILL_OK_MS).unref?.()),
    ]);
    if (!ok) return NOT_IDLE;
    box.lastStart = Date.now();
    return null;
  }

  private async boxUnhealthy(prov: SandboxProvider): Promise<string | null> {
    if (!prov.hostHealth) return null;
    const t0 = Date.now();
    const h = await Promise.race([
      prov.hostHealth().catch(() => null),
      new Promise<null>((r) => setTimeout(() => r(null), BOX_SLOW_API_MS * 2).unref?.()),
    ]);
    const ms = Date.now() - t0;
    if (!h || ms > BOX_SLOW_API_MS) return `the box answered slowly (${ms} ms)`;
    if (h.availMb != null && h.availMb < BOX_MIN_AVAIL_MB) return `the box has ${h.availMb} MB free`;
    if (h.loadPerCore != null && h.loadPerCore > BOX_MAX_LOAD_PER_CORE) return `the box load is ${h.loadPerCore.toFixed(1)} per core`;
    return null;
  }

  /** Run a set of pod updates with a fixed concurrency cap. N worker "lanes" each pull the next pod
   * and await its full recreate before taking another — so no more than `concurrency` recreates run
   * at once. A failed pod is logged and skipped (applyPodImageUpdate never rejects), never stalling
   * the batch. */
  private async runIdleUpdateBatch(
    ownerId: string,
    slugs: string[],
    image: string,
    concurrency: number,
    /** Set = an AUTOMATIC run: failures are quiet, and pods that failed before they were stopped get ONE
     * more try after the batch (when still eligible). 2026-11-30: 14 night updates died on an overloaded box. */
    auto?: AutoRun,
    retryOnce = true,
  ): Promise<string[]> {
    const { retry, ok } = await this.runImageLanes(ownerId, slugs, image, concurrency, auto);
    if (!auto || !retryOnce || !retry.length) return ok;
    await new Promise((r) => setTimeout(r, this.config.autoUpdateRetryDelayMs ?? 10 * 60_000));
    ok.push(...(await this.runImageLanes(ownerId, retry, image, concurrency, { ...auto, attempt: 2 })).ok);
    return ok;
  }

  /** One pass of the lanes. `ok`: updated. `retry`: the automatic update failed before the pod was touched. */
  private async runImageLanes(ownerId: string, slugs: string[], image: string, concurrency: number, auto?: AutoRun): Promise<{ retry: string[]; ok: string[] }> {
    // ponytail: one owner's lanes are shared by their boxes; split them per box if owners with pods on both wait.
    let next = 0;
    const unreached = new Set(slugs);
    const retry: string[] = [];
    const ok: string[] = [];
    const lane = async (): Promise<void> => {
      while (next < slugs.length) {
        const id = slugs[next++]!;
        try {
          // Automatic: one slot for the WHOLE update (handoff, recreate, bundle), taken only on a healthy box.
          const r = auto
            ? await (await this.boxOfPod(id)).gate.run(`auto-update:${id}`, async () =>
                (await this.autoDeferred(ownerId, id, "image", auto)) ? "deferred" : this.applyPodImageUpdate(ownerId, id, image, auto),
              )
            : await this.applyPodImageUpdate(ownerId, id, image);
          if (r === "untouched") retry.push(id);
          else if (r === "ok") ok.push(id);
        } catch (e) {
          this.log.warn("bulk_update_pod_failed", { id, err: String(e) });
        } finally {
          // Reached either way: a pod whose update FAILED must not keep a "queued" badge.
          unreached.delete(id);
        }
      }
    };
    const lanes = Math.max(1, Math.min(concurrency, slugs.length));
    try {
      await Promise.all(Array.from({ length: lanes }, () => lane()));
    } finally {
      // Anything the lanes never reached must not stay flagged as still-waiting. A stale "queued"
      // badge locks a pod out of its own cockpit, which is a worse failure than the interruption the
      // stamp exists to prevent — so clear on every path, exactly as the admin route does.
      if (unreached.size) await this.clearUpdateQueue([...unreached]).catch(() => undefined);
    }
    return { retry, ok };
  }

  /** Record that the owner has seen the post-create connect walkthrough, so it never
   * re-runs. Idempotent — the first timestamp stands. */
  async markWalkthroughSeen(ownerId: string, id: string): Promise<PodRecord> {
    const rec = await this.owned(ownerId, id);
    if (rec.walkthroughSeenAt) return rec;
    return this.store.update(id, { walkthroughSeenAt: new Date().toISOString() });
  }

  /** Whether the owner's pod has a working GitHub login (private-repo clones). */
  async githubStatus(ownerId: string, id: string): Promise<{ connected: boolean; login: string | null; workRepo?: string | null }> {
    const rec = await this.owned(ownerId, id);
    return this.providerFor(rec.provider).githubStatus(id);
  }

  /** Secrets the agent asked the owner for, from inside their pod (names + reason
   * only). Owner-scoped, so one owner cannot read another's requests. */
  async secretRequests(ownerId: string, id: string): Promise<{ key: string; description: string; at: string }[]> {
    const rec = await this.owned(ownerId, id);
    return this.providerFor(rec.provider).secretRequests(id);
  }

  /** Dismiss one agent secret-request on the owner's pod (the dashboard's "Dismiss",
   * symmetric to the agent's `podway secrets withdraw`). Owner-scoped, so one owner
   * cannot clear another's requests. Idempotent at the pod: dismissing a key that isn't
   * requested is a no-op success. */
  async dismissSecretRequest(ownerId: string, id: string, key: string): Promise<void> {
    const rec = await this.owned(ownerId, id);
    await this.providerFor(rec.provider).removeSecretRequest(id, key);
  }

  /** Install a GitHub token (from the web device flow) into the owner's pod. */
  async setGithubToken(ownerId: string, id: string, token: string): Promise<{ login: string }> {
    const rec = await this.owned(ownerId, id);
    return this.providerFor(rec.provider).setGithubToken(id, token);
  }

  /** The owner's GitHub repos, listed with the pod's own credentials (add-repo flow). */
  async listPodRepos(ownerId: string, id: string): Promise<GithubRepo[]> {
    const rec = await this.owned(ownerId, id);
    return this.providerFor(rec.provider).listRepos(id);
  }

  /** Clone a repo into the owner's pod ~/work — only when empty (one pod = one repo). */
  async cloneRepoIntoPod(
    ownerId: string,
    id: string,
    repo: string,
    force = false,
  ): Promise<CloneResult> {
    const rec = await this.owned(ownerId, id);
    return this.providerFor(rec.provider).cloneRepo(id, repo, force);
  }

  /** Forget the owner's pod GitHub login (cockpit "Disconnect", confirmed). */
  async clearGithubToken(ownerId: string, id: string): Promise<void> {
    const rec = await this.owned(ownerId, id);
    await this.providerFor(rec.provider).clearGithubToken(id);
  }

  /** Fan the owner's DURABLE GitHub connection out to EVERY pod they own: install `token` on each
   * (connect/reconnect) or clear it (disconnect, token=null). This is what makes the account
   * connection the single source of truth — one connect grants all pods, one disconnect revokes all
   * (global-github-connection). Best-effort PER POD: an unreachable pod (suspended, mid-provision)
   * is skipped rather than failing the whole fan-out; it is re-synced on its next wake. Returns how
   * many pods were reached vs total, so the caller can tell the owner if some were offline. */
  async syncGithubToOwnedPods(
    ownerId: string,
    token: string | null,
  ): Promise<{ synced: number; total: number }> {
    const pods = await this.listPods(ownerId);
    let synced = 0;
    for (const rec of pods) {
      try {
        const p = this.providerFor(rec.provider);
        if (token) await p.setGithubToken(rec.id, token);
        else await p.clearGithubToken(rec.id);
        synced += 1;
      } catch {
        // Unreachable/suspended pod — skip; it re-syncs from the account row on its next wake.
      }
    }
    return { synced, total: pods.length };
  }

  /** Begin an IN-POD GitHub device login (self-host): the pod runs the OAuth device flow itself. */
  async startGhLogin(ownerId: string, id: string): Promise<GhDeviceStart> {
    const rec = await this.owned(ownerId, id);
    const p = this.providerFor(rec.provider);
    if (!p.startGhLogin) throw new ControlError("in-pod GitHub login isn't available for this pod", "invalid");
    return p.startGhLogin(id);
  }

  /** Poll the in-pod GitHub device login; installs the token in the pod once GitHub authorizes. */
  async pollGhLogin(ownerId: string, id: string, deviceCode: string): Promise<GhDevicePoll> {
    const rec = await this.owned(ownerId, id);
    const p = this.providerFor(rec.provider);
    if (!p.pollGhLogin) throw new ControlError("in-pod GitHub login isn't available for this pod", "invalid");
    return p.pollGhLogin(id, deviceCode);
  }

  /** Mint a short-lived Codex pairing code for the owner's pod (cockpit hand-off).
   * On demand — the code is spent quickly and a daemon restart invalidates it, so it
   * is never persisted. */
  async codexPair(ownerId: string, id: string): Promise<CodexPairing> {
    const rec = await this.owned(ownerId, id);
    return this.providerFor(rec.provider).codexPair(id);
  }

  /** Record that the owner confirmed pairing a device (self-reported — see
   * PodRecord.codexDevices). Appends, so several devices can be listed; the name is
   * whatever the owner calls it. Trimmed + capped, and deduped by name so repeated
   * confirmations don't pile up. */
  async confirmCodexDevice(ownerId: string, id: string, name: string): Promise<void> {
    const rec = await this.owned(ownerId, id);
    const clean = (name || "").trim().slice(0, 40) || "A device";
    const existing = (rec.codexDevices ?? []).filter((d) => d.name !== clean);
    const next = [...existing, { name: clean, at: new Date().toISOString() }].slice(-5);
    await this.store.update(id, { codexDevices: next });
  }

  /** A Codex sign-in just finished: the confirmed-device list is self-reported and Codex (0.167) cannot list
   * its pairings, so after a new login we can no longer vouch for it — clear it, and the Codex row shows only
   * devices paired since (owner, 2026-11-11: "My desktop"/"My phone" survived a sign-out). */
  async clearCodexDevices(ownerId: string, id: string): Promise<void> {
    await this.owned(ownerId, id);
    await this.store.update(id, { codexDevices: null });
  }

  /** Forget a confirmed device (the owner unpaired it, or mislabelled it). */
  async forgetCodexDevice(ownerId: string, id: string, name: string): Promise<void> {
    const rec = await this.owned(ownerId, id);
    const next = (rec.codexDevices ?? []).filter((d) => d.name !== name);
    await this.store.update(id, { codexDevices: next });
  }

  /** Is the owner's Codex pod registered for remote control (daemon up)? */
  /** Per-agent truth from the pod (multi-agent cockpit cards). Empty array when
   * the pod is unreachable or predates per-agent reporting — the UI degrades to
   * the legacy pod-level signals rather than guessing. */
  /** ONE read of what the pod says about itself. Surfaces derive from this rather
   * than each fetching /healthz separately — three reads of one endpoint could
   * disagree about a pod at a single moment, and a fleet view would multiply it. */
  async podHealth(ownerId: string, id: string): Promise<PodHealth> {
    const rec = await this.owned(ownerId, id);
    const h = listedOnly(await this.readHealth(rec), rec.agents);
    return { ...h, agents: withAuthState(h.agents, rec.agentAuth, rec.t3Control) };
  }

  private async readHealth(rec: PodRecord): Promise<PodHealth> {
    const empty: PodHealth = { agents: [], issues: [], repairs: [], repairGaveUp: [] };
    if (rec.status !== "running") return empty;
    return this.providerFor(rec.provider)
      .podHealth(rec.id)
      .catch(() => empty);
  }

  async agentStates(ownerId: string, id: string): Promise<PodAgentState[]> {
    return (await this.podHealth(ownerId, id)).agents; // podHealth checks ownership + attaches authState
  }

  /** Send the sign-in code the owner pasted in the cockpit to a specific agent's
   * window. Window-targeted rather than "type into the terminal", so it lands on
   * the right CLI on a two-agent pod. */
  async sendAgentInput(ownerId: string, id: string, agent: string, text: string): Promise<void> {
    const rec = await this.owned(ownerId, id);
    if (rec.status !== "running") {
      throw new ControlError("the pod must be running to sign an agent in", "invalid");
    }
    // Validate against the LIVE agents (authoritative for "what's actually running"), falling back to
    // the stored config. A legacy pod can have a null `agents` column (created before we tracked it)
    // while genuinely running the agent — guarding on the stored value ALONE wrongly rejected its
    // sign-in ("this pod does not run claude-code" on test:1, agents=NULL, seen 2026-08-25) even though
    // the wizard, driven by the same live health, was showing that agent's OAuth URL. Only block when we
    // have a known, non-empty agent set that excludes it; if we can't determine the set, don't block.
    const live = (await this.podHealth(ownerId, id)).agents.map((a) => a.id);
    const known = live.length ? live : (rec.agents ?? []);
    if (known.length && !known.includes(agent)) {
      throw new ControlError(`this pod does not run ${agent}`, "invalid");
    }
    await this.providerFor(rec.provider).sendAgentInput(id, agent, text);
  }

  /** Reconnect an agent whose login has EXPIRED: wipe the dead token and respawn the agent so its
   * boot takes the `/login` branch and prints a fresh device-auth URL — which the cockpit's existing
   * sign-in UI (authUrl + paste-code) then surfaces. Owner-scoped. */
  async reconnectAgent(ownerId: string, id: string, agent: string, codexLogin: "browser" | "device" = "browser"): Promise<void> {
    if (agent !== "claude-code" && agent !== "codex") throw new ControlError("unknown agent", "invalid");
    if (codexLogin !== "browser" && codexLogin !== "device") throw new ControlError("unknown login kind", "invalid");
    const rec = await this.owned(ownerId, id);
    if (rec.status !== "running") throw new ControlError("the pod must be running to reconnect an agent", "invalid");
    // Preferred path for Claude: renew the login IN the running session. `/login` is a slash command,
    // so the pane can be re-authenticated without killing the process — which matters because a kill
    // ends the remote-control session and claude.ai then shows it ARCHIVED, leaving the owner to
    // un-archive by hand after every reconnect (velsa, 2026-09-05). Keeping the process alive also
    // makes the conversation continue by construction rather than by transcript resume.
    //
    // The pod answers honestly (`{ok:false, reason}`) when it cannot do this — a dead pane, a
    // setup-token/api-key pod, or an image older than Codex relogin (agent-auth-state) — and only THEN
    // do we fall through to the historical wipe-and-respawn below. Never treat an unreachable pod as
    // success: an exec failure or an unparsable body falls back too.
    //
    // Either way the action is done only when the POD shows a NEW sign-in value (or is signed in) —
    // not when the request returned (D7). A stale value from before must not count.
    const before = await this.authStateOf(ownerId, id, agent);
    const beforeValue = before?.state === "login-pending" ? before.value : null;
    const gotNewLogin = (st: AgentAuthState) =>
      st.state === "signed-in" || (st.state === "login-pending" && !!st.value && st.value !== beforeValue);
    {
      const r = await this.providerFor(rec.provider).exec(id, [
        "bash",
        "-lc",
        `curl -fsS -m 30 -X POST -H 'content-type: application/json' --data '{"agent":"${agent}","codexLogin":"${codexLogin}"}' http://127.0.0.1:8080/agent/relogin`,
      ]);
      if (reloginSucceeded(r.exitCode, r.stdout)) {
        await this.waitForAuthState(ownerId, id, agent, gotNewLogin, "show a new sign-in code");
        return;
      }
    }
    const credPath = agent === "codex" ? "/home/dev/.codex/auth.json" : "/home/dev/.claude/.credentials.json";
    await this.providerFor(rec.provider).exec(id, [
      "bash",
      "-lc",
      `rm -f ${credPath}; curl -fsS -m 20 -X POST -H 'content-type: application/json' --data '{"agent":"${agent}"}' http://127.0.0.1:8080/agent/restart >/dev/null 2>&1 || true`,
    ]);
    await this.waitForAuthState(ownerId, id, agent, gotNewLogin, "show a new sign-in code");
  }

  /**
   * The owner opened Connect: make sure a login is RUNNING for this agent, and return its link (Claude, Codex
   * browser) or device code. A pod that starts agents on Connect (`connected: false`) runs none until asked;
   * reconnectAgent's /agent/relogin is the trigger. Every other pod started its login at boot, and restarting
   * that one would cost the owner the link he may already have open: null, the caller keeps polling.
   * An agent the pod does not run yet is added first (addAgent's rules apply).
   */
  async connectAgent(ownerId: string, id: string, agent: string, codexLogin: "browser" | "device" = "browser"): Promise<string | null> {
    const rec = await this.owned(ownerId, id);
    const { agents } = await this.podHealth(ownerId, id);
    // "Add Codex": the agent is not on the pod yet. Adding it starts its login, so never restart that one below.
    const known = rec.agents?.length ? rec.agents : agents.map((x) => x.id);
    if (known.length && !known.includes(agent as AgentCli)) {
      await this.addAgent(ownerId, id, agent);
      const added = await this.authStateOf(ownerId, id, agent);
      return added?.state === "login-pending" ? added.value : null;
    }
    const a = agents.find((x) => x.id === agent);
    const st = a?.authState;
    if (st?.state === "login-pending") return st.value;
    if (a?.connected !== false) return null;
    await this.reconnectAgent(ownerId, id, agent, codexLogin);
    const now = await this.authStateOf(ownerId, id, agent);
    return now?.state === "login-pending" ? now.value : null;
  }

  private async authStateOf(ownerId: string, id: string, agent: string): Promise<AgentAuthState | undefined> {
    return (await this.podHealth(ownerId, id)).agents.find((a) => a.id === agent)?.authState;
  }

  /** An action is done when the POD shows the result, not when the request returned (D7): the wizard
   * used to close on "ok" and the cockpit then showed the same "Sign-in expired" (t3tt, 2026-09-24). */
  private async waitForAuthState(
    ownerId: string,
    id: string,
    agent: string,
    ok: (s: AgentAuthState) => boolean,
    what: string,
  ): Promise<void> {
    for (let i = 0; i < AUTH_WAIT.tries; i++) {
      const st = await this.authStateOf(ownerId, id, agent);
      if (st && ok(st)) return;
      await new Promise((res) => setTimeout(res, AUTH_WAIT.everyMs));
    }
    throw new ControlError(`the pod did not ${what} in time — try again`, "invalid");
  }

  /** Ask the pod to restore Claude's remote-control session — the SAME bounded primitive doctor uses
   * (`/agent/rc-restore`, shouldAttemptRcRestore/reenableRemoteControl in pod-agent's rc-state.ts and
   * server.ts), exposed as an explicit cockpit action for `rcState: "down"`. Unlike reconnectAgent this
   * does NOT fire-and-forget: the endpoint returns a JSON body (`{ok, reason?, rcState?}`) describing
   * what it actually observed, and the design (rc-reconnect-hardening) explicitly calls for surfacing
   * that observed outcome rather than assuming the request worked — so this reads and returns it.
   * Scoped to the PRIMARY Claude agent: the endpoint has no per-agent selector (it classifies via
   * `primaryRcState()`), so there is no `agent` parameter here to thread through. */
  async restoreRemoteControl(
    ownerId: string,
    id: string,
  ): Promise<{ ok: boolean; reason?: string; rcState?: string }> {
    const rec = await this.owned(ownerId, id);
    if (rec.status !== "running")
      throw new ControlError("the pod must be running to restore remote control", "invalid");
    const r = await this.providerFor(rec.provider).exec(id, [
      "bash",
      "-lc",
      "curl -fsS -m 20 -X POST http://127.0.0.1:8080/agent/rc-restore",
    ]);
    if (r.exitCode !== 0 || !r.stdout.trim()) return { ok: false };
    try {
      const parsed: unknown = JSON.parse(r.stdout);
      if (parsed && typeof parsed === "object" && typeof (parsed as { ok?: unknown }).ok === "boolean") {
        return parsed as { ok: boolean; reason?: string; rcState?: string };
      }
    } catch {
      // Unparsable body — fall through to the honest failure below rather than crash the request.
    }
    return { ok: false };
  }

  /** Start `claude setup-token` on the pod (a detached tmux) and return the owner-approval URL — the
   * `scope=user:inference` OAuth URL. The owner approves it in a browser, then calls completeSetupToken
   * with the code. Owner-scoped. Mechanism proven manually 2026-08-23; see docs/strategy/agent-auth-lifecycle.md.
   * NB: LIVE-VERIFY the full chain (token → vault → env → boot on token) on a real pod before relying. */
  async startSetupToken(ownerId: string, id: string): Promise<{ authUrl: string }> {
    const rec = await this.owned(ownerId, id);
    if (rec.status !== "running") throw new ControlError("the pod must be running to renew the token", "invalid");
    const prov = this.providerFor(rec.provider);
    await prov.exec(id, [
      "bash",
      "-lc",
      `su - dev -c 'tmux kill-session -t podway-setuptok 2>/dev/null; tmux new-session -d -s podway-setuptok "claude setup-token; sleep 900"; tmux resize-window -t podway-setuptok -x 600 -y 60 2>/dev/null'`,
    ]);
    // Pre-warm the T3 runtime cache in the BACKGROUND while the owner does the setup-token OAuth (~a
    // minute). `npx t3@latest` downloads to the durable ~/.npm, so by the time they enable T3 the
    // "Downloading the T3 runtime" step is instant instead of a cold ~30–60s fetch. Best-effort, detached.
    await prov
      .exec(id, ["su", "-", "dev", "-c", "nohup bash -lc 'npx --yes t3@latest --version >/dev/null 2>&1' >/dev/null 2>&1 &"])
      .catch(() => undefined);
    for (let i = 0; i < 15; i++) {
      const r = await prov
        .exec(id, [
          "bash",
          "-lc",
          `su - dev -c "tmux capture-pane -t podway-setuptok -p -J" 2>/dev/null | grep -oE "https://claude\\.(com/cai|ai)/oauth/authorize[^ ]+" | head -1`,
        ])
        .catch(() => null);
      const url = r?.stdout?.trim();
      if (url && url.startsWith("https://")) return { authUrl: url };
      await new Promise((res) => setTimeout(res, 2_000));
    }
    throw new ControlError("couldn't get a setup-token URL from the pod — try again", "invalid");
  }

  /** Feed the owner's approval code to the waiting `claude setup-token`, capture the ~1-year token,
   * store it as the reserved secret (never logged), flip the pod to setup-token auth, and restart the
   * agent so it boots on the token. Owner-scoped. */
  async completeSetupToken(ownerId: string, id: string, code: string): Promise<void> {
    const rec = await this.owned(ownerId, id);
    const prov = this.providerFor(rec.provider);
    if (!this.config.secretVault) throw new ControlError("no secret vault configured", "invalid");
    const safe = code.trim();
    // OAuth codes are url-safe base64 + a `#state` suffix; reject anything else so it can't inject shell.
    if (!/^[A-Za-z0-9._~+/#=-]{8,4096}$/.test(safe)) throw new ControlError("that doesn't look like a valid code", "invalid");
    await prov.exec(id, [
      "bash",
      "-lc",
      `su - dev -c 'tmux send-keys -t podway-setuptok -l ${safe}; sleep 1; tmux send-keys -t podway-setuptok Enter'`,
    ]);
    let token = "";
    for (let i = 0; i < 8; i++) {
      await new Promise((res) => setTimeout(res, 2_000));
      const r = await prov
        .exec(id, [
          "bash",
          "-lc",
          `su - dev -c "tmux capture-pane -t podway-setuptok -p -J" 2>/dev/null | grep -oE "sk-ant-oat[0-9A-Za-z._-]+" | head -1`,
        ])
        .catch(() => null);
      const t = r?.stdout?.trim();
      if (t && t.startsWith("sk-ant-oat")) {
        token = t;
        break;
      }
    }
    await prov
      .exec(id, ["bash", "-lc", `su - dev -c 'tmux kill-session -t podway-setuptok 2>/dev/null'`])
      .catch(() => undefined);
    if (!token) throw new ControlError("the pod didn't return a token — approve the URL, then try again", "invalid");
    // Store + switch mode. The token NEVER rides a log line (captured out-of-band above). pushSecrets
    // syncs the vault to the pod's secrets-load.sh so the RESTARTED agent's fresh `bash -lc` actually
    // sees PODWAY_AGENT_CLAUDE_OAUTH_TOKEN (without this the restart boots on an absent token).
    await this.config.secretVault.set(id, CLAUDE_OAUTH_TOKEN_SECRET, token);
    // A failure here leaves the pod WITHOUT the agent token that was just set — the same shape
    // as the secrets outage, so it must not vanish.
    await this.bestEffort("push_secrets_after_agent_auth", id, () => this.pushSecrets(id));
    await this.store.update(id, { agentAuth: "setup-token" });
    const tokenApplied = (st: AgentAuthState) => st.state === "signed-in" || st.state === "wrong-mode";
    await prov.patchPodSpec?.(id, { agentAuth: "setup-token" }).catch(() => undefined);
    // Relocate the subscription credential so the 1-year token ACTUALLY takes effect: `claude` prefers
    // `.credentials.json` over `CLAUDE_CODE_OAUTH_TOKEN` when both exist (verified 2026-08-24, test:1),
    // so without this the setup-token switch — here AND boot.ts's `env CLAUDE_CODE_OAUTH_TOKEN=… claude`
    // — is a silent no-op that keeps using the monthly subscription login. Backed up (NOT deleted) so a
    // revert to subscription can restore it (see reverting flows). Best-effort; never fail the switch.
    await prov
      .exec(id, [
        "bash",
        "-lc",
        "mv -f /home/dev/.claude/.credentials.json /home/dev/.claude/.credentials.json.pre-setuptoken 2>/dev/null || true",
      ])
      .catch(() => undefined);
    // Restart claude so it boots on the token (boot.ts maps the reserved secret → CLAUDE_CODE_OAUTH_TOKEN).
    await prov
      .exec(id, [
        "bash",
        "-lc",
        `curl -fsS -m 20 -X POST -H 'content-type: application/json' --data '{"agent":"claude-code"}' http://127.0.0.1:8080/agent/restart >/dev/null 2>&1 || true`,
      ])
      .catch(() => undefined);
    await this.waitForAuthState(ownerId, id, "claude-code", tokenApplied, "switch Claude onto the 1-year token");
  }

  // ---- T3 Connect (t3-connect-account-wizard) -----------------------------------------------------
  // Sign the pod's t3 into the OWNER's T3 cloud account and link this environment, so it SYNCS to their
  // devices + is remotely reachable. A local pairing (QR/token) only reaches one device; the account
  // link is what makes "open T3 on any device and it's there" work. Same OOB-OAuth shape as setup-token.

  /** Start `t3 connect login --headless`: it prints an app.t3.codes/connect OAuth URL and waits for a
   * pasted code. Capture + return the URL for the wizard. */
  async startT3Connect(ownerId: string, id: string): Promise<{ authUrl: string }> {
    const rec = await this.owned(ownerId, id);
    if (rec.status !== "running") throw new ControlError("the pod must be running to connect T3", "invalid");
    const prov = this.providerFor(rec.provider);
    await prov.exec(id, [
      "bash",
      "-lc",
      `su - dev -c 'tmux kill-session -t podway-t3conn 2>/dev/null; tmux new-session -d -s podway-t3conn "cd ~/work 2>/dev/null || cd ~; npx --yes t3@latest connect login --headless --base-dir /home/dev/.t3; sleep 900"; tmux resize-window -t podway-t3conn -x 600 -y 60 2>/dev/null'`,
    ]);
    for (let i = 0; i < 25; i++) {
      const r = await prov
        .exec(id, [
          "bash",
          "-lc",
          `su - dev -c "tmux capture-pane -t podway-t3conn -p -J" 2>/dev/null | grep -oE "https://app.t3.codes/connect[^ ]+" | head -1`,
        ])
        .catch(() => null);
      const url = r?.stdout?.trim();
      if (url && url.startsWith("https://")) return { authUrl: url };
      await new Promise((res) => setTimeout(res, 2_000));
    }
    throw new ControlError("couldn't get a T3 sign-in URL from the pod — try again", "invalid");
  }

  /** Finish T3 Connect: feed the pasted code into `t3 connect login`, confirm, then `t3 connect link` to
   * register this environment for remote access so it appears + is reachable on every device on the
   * owner's T3 account. Sets t3Connected. */
  async completeT3Connect(ownerId: string, id: string, code: string): Promise<void> {
    const rec = await this.owned(ownerId, id);
    const prov = this.providerFor(rec.provider);
    const safe = code.trim();
    if (!/^[A-Za-z0-9._~+/#=-]{4,4096}$/.test(safe)) throw new ControlError("that doesn't look like a valid code", "invalid");
    await prov.exec(id, [
      "bash",
      "-lc",
      `su - dev -c 'tmux send-keys -t podway-t3conn -l ${safe}; sleep 1; tmux send-keys -t podway-t3conn Enter'`,
    ]);
    // `t3 connect login` writes this secret on success — a FAST, deterministic check. (Pane-scraping the
    // success line was unreliable; running `connect status` re-inits t3 each call, too slow to poll.)
    let authed = false;
    for (let i = 0; i < 24; i++) {
      await new Promise((res) => setTimeout(res, 1_500));
      const r = await prov
        .exec(id, [
          "su",
          "-",
          "dev",
          "-c",
          "test -f /home/dev/.t3/userdata/secrets/cloud-cli-oauth-token.bin && echo OK || true",
        ])
        .catch(() => null);
      if (r?.stdout?.includes("OK")) {
        authed = true;
        break;
      }
    }
    await prov
      .exec(id, ["bash", "-lc", `su - dev -c 'tmux kill-session -t podway-t3conn 2>/dev/null'`])
      .catch(() => undefined);
    if (!authed) throw new ControlError("T3 didn't confirm the sign-in — approve the URL, then try again", "invalid");
    // Account signed in — now LINK this environment: `yes` auto-accepts the relay-client (cloudflared)
    // install prompt, then restarting t3 serve provisions the env link + launches the managed tunnel
    // (status pending → provisioned). The relay download is ~a minute on a cold cache, so run it DETACHED
    // — the account is already connected; the tunnel follows behind, no need to block the owner on it.
    await prov
      .exec(id, [
        "su",
        "-",
        "dev",
        "-c",
        "nohup bash -c 'cd ~/work 2>/dev/null || cd ~; yes | npx --yes t3@latest connect link --base-dir /home/dev/.t3; podway startup restart t3-code' >/dev/null 2>&1 &",
      ])
      .catch(() => undefined);
    await this.store.update(id, { t3Connected: true });
  }

  /** The INVERSE of completeSetupToken (t3-unattended-integration 1.2): return a setup-token pod to its
   * subscription login. Needed when the owner turns off unattended/T3 mode, or when a setup-token pod is
   * stuck under Podway control (the inference-only token can't drive Podway's native RC, so Claude has no
   * usable login there). Restore the backed-up `.credentials.json`, flip agentAuth back to subscription,
   * and respawn Claude so it boots on the cred — or on `/login` for a fresh subscription sign-in if there
   * was no backup. Owner-scoped. Best-effort on the pod side; the DB flip is the source of truth. */
  async revertToSubscription(ownerId: string, id: string): Promise<void> {
    const rec = await this.owned(ownerId, id);
    if (rec.status !== "running") throw new ControlError("the pod must be running to change its login", "invalid");
    const prov = this.providerFor(rec.provider);
    await prov
      .exec(id, [
        "bash",
        "-lc",
        "mv -f /home/dev/.claude/.credentials.json.pre-setuptoken /home/dev/.claude/.credentials.json 2>/dev/null || true",
      ])
      .catch(() => undefined);
    await this.store.update(id, { agentAuth: "subscription" });
    const subscriptionBack = (st: AgentAuthState) =>
      st.state === "signed-in" || (st.state === "login-pending" && !!st.value);
    await prov.patchPodSpec?.(id, { agentAuth: "subscription" }).catch(() => undefined);
    // Respawn Claude so it re-reads its auth mode: boot.ts no longer maps the token, so it boots on the
    // restored subscription cred (or drops to /login for a fresh sign-in).
    await prov
      .exec(id, [
        "bash",
        "-lc",
        `curl -fsS -m 20 -X POST -H 'content-type: application/json' --data '{"agent":"claude-code"}' http://127.0.0.1:8080/agent/restart >/dev/null 2>&1 || true`,
      ])
      .catch(() => undefined);
    await this.waitForAuthState(ownerId, id, "claude-code", subscriptionBack, "bring back the subscription sign-in");
  }

  /** Run the pod's doctor, owner-scoped. `fix` applies the SAFE repairs only —
   * anything invasive stays behind its own confirmation in the UI. */
  async runDoctor(ownerId: string, id: string, mode: DoctorMode): Promise<DoctorReport> {
    const rec = await this.owned(ownerId, id);
    if (rec.status !== "running") {
      throw new ControlError("the pod must be running for doctor to check it", "invalid");
    }
    const report = await this.providerFor(rec.provider).runDoctor(id, mode);
    if (mode !== "check" && report.issues.some((i) => i.fixed)) {
      await this.emit(rec, "pod_repaired", {
        by: "doctor",
        mode,
        fixed: report.issues.filter((i) => i.fixed).map((i) => i.id),
        at: new Date().toISOString(),
      });
    }
    return report;
  }

  /** What the pod says is wrong with it. Owner-scoped; empty when healthy, asleep,
   * unreachable, or running an image too old to report. */
  async podIssues(ownerId: string, id: string): Promise<PodIssue[]> {
    return (await this.podHealth(ownerId, id)).issues;
  }

  private liveSignalsCache = new Map<string, { at: number; rows: PodLiveSignals[] }>();
  /**
   * In-flight probes, keyed by owner — so concurrent callers SHARE one gather instead of each
   * starting their own.
   *
   * The cache alone does not prevent a stampede, and that is the failure the owner actually felt
   * ("the UI is getting slow or even feels stuck", 2026-09-07). A miss starts an expensive gather;
   * while it runs the cache is STILL stale, so the next poll misses too and starts another. The
   * client polls every 3s while a pod is transitioning — exactly when probes are slowest, because
   * incusd is busy recreating — so a single 30s gather could have ~10 more piled behind it, each
   * re-probing the whole fleet.
   */
  /**
   * Every machine RECREATE passes through its box's `gate`, so a box sees a bounded number no matter how
   * many owners, sweeps and one-off updates are in flight. See admission.ts for why the per-call
   * cap was never enough, and for the single-process caveat. Per box, so a busy box never holds up another.
   */
  private readonly boxTurns = new Map<string, BoxTurns>();
  private box(provider: string | null | undefined): BoxTurns {
    const name = this.boxOf(provider);
    let b = this.boxTurns.get(name);
    if (!b) {
      const gate = new AdmissionGate(GLOBAL_RECREATE_LIMIT, (event, detail) => this.log.info(event, { box: name, ...detail }));
      this.boxTurns.set(name, (b = { gate, turns: Promise.resolve(), lastStart: 0, pause: null }));
    }
    return b;
  }
  private async boxOfPod(id: string): Promise<BoxTurns> {
    return this.box((await this.store.get(id).catch(() => null))?.provider);
  }
  /** "<owner's local date> <box>" → pods picked by that night's run. */
  private readonly nightUsed = new Map<string, number>();
  /** reconcileStuckUpdates: per pod, when it was last tried, how often, and whether a try is running. */
  private hungRecovery = new Map<string, { at: number; n: number; busy: boolean }>();

  private liveSignalsInFlight = new Map<string, Promise<PodLiveSignals[]>>();

  /**
   * PER-POD CIRCUIT BREAKER for the dashboard sweep.
   *
   * A pod whose agent never answers costs a FULL timeout on every single poll, forever — and it
   * is exactly the pod most likely to be in that state for hours (wedged agent, dead machine).
   * At a 3s poll that is one lane permanently occupied by a pod we already know is silent. After
   * `BREAKER_TRIP` consecutive failures the sweep stops probing it and reports it straight out as
   * unreachable, retrying on a bounded backoff. The row is IDENTICAL to the one a real failed
   * probe produces — the breaker must never serve a stale known-good value, because a dashboard
   * that keeps showing "healthy" through an outage is worse than the slowness this fixes.
   */
  private liveProbeBreaker = new Map<string, { fails: number; retryAt: number }>();

  /**
   * Live signals for the OWNER's dashboard cards — ONE row per pod. Every row carries
   * the pod's current LIFECYCLE status (so the card reflects a server-side transition
   * like an update starting on the next poll, not only on a full reload); RUNNING pods
   * additionally get one /healthz read (agent activity, :3000 liveness, live-critical
   * trouble), bounded in parallel. Cached briefly per owner (the client polls this).
   *
   * Failure shows as `unreachable`, and every live signal degrades to null/unknown —
   * a card must render from lifecycle status alone when the pod can't answer, never
   * claim "no app on :3000" or "idle" it didn't hear from the pod.
   */
  async ownerLiveSignals(ownerId: string, opts: { maxAgeMs?: number } = {}): Promise<PodLiveSignals[]> {
    const maxAge = opts.maxAgeMs ?? 10_000;
    const cached = this.liveSignalsCache.get(ownerId);
    if (cached && Date.now() - cached.at < maxAge) return cached.rows;

    // Someone is already gathering for this owner — wait for THEIR result rather than starting a
    // second full-fleet probe. Cleared in a finally so a failed gather cannot wedge the owner.
    const inFlight = this.liveSignalsInFlight.get(ownerId);
    if (inFlight) return inFlight;
    const gather = this.gatherLiveSignals(ownerId).finally(() => {
      this.liveSignalsInFlight.delete(ownerId);
    });
    this.liveSignalsInFlight.set(ownerId, gather);
    return gather;
  }

  /**
   * Rolling record of what the dashboard sweep actually COSTS in production.
   *
   * Everything measured about the 2026-09-07 stall fix was synthetic — a bench with a mock
   * provider, which models the mechanism but not real incusd contention. This is the missing
   * evidence: it records the true sweep durations so the next fleet update produces a real
   * before/after instead of asking the owner whether it feels faster.
   *
   * Deliberately tiny and in-memory: a bounded ring of recent sweeps, no storage, no new
   * dependency. It costs one timestamp per sweep and must never itself become a reason the
   * dashboard is slow.
   */
  private sweepTimings: SweepTiming[] = [];

  /** The last N sweeps, worst-first, for the admin surface. Read-only. */
  liveSignalsTimings(): SweepTimingSummary {
    const xs = this.sweepTimings.map((t) => t.ms).sort((a, b) => a - b);
    const at = (q: number) => (xs.length ? xs[Math.min(xs.length - 1, Math.floor(xs.length * q))]! : 0);
    return { count: xs.length, p50: at(0.5), p95: at(0.95), max: xs.length ? xs[xs.length - 1]! : 0, recent: this.sweepTimings.slice(-20) };
  }

  private recordSweep(t: { ms: number; pods: number; probed: number; breakered: number }): void {
    this.sweepTimings.push({ at: Date.now(), ...t });
    if (this.sweepTimings.length > 200) this.sweepTimings.splice(0, this.sweepTimings.length - 200);
    // Log only the SLOW ones. A line per sweep at a 3s poll would be pure noise and would bury the
    // signal it exists to surface.
    if (t.ms >= 2_000) {
      this.log.warn("live_signals_slow_sweep", t);
    }
  }

  /** `turnOf`: probe this pod alone, for its automatic update's turn. Nothing old may answer for it: no cached
   * activity, and "no answer" (podHealth swallows it as `reachable: false`) reads as unreachable. */
  private async gatherLiveSignals(ownerId: string, turnOf?: string): Promise<PodLiveSignals[]> {
    if (turnOf) this.agentActivityCache.delete(turnOf);
    const sweepStartedAt = Date.now();
    let probed = 0;
    let breakered = 0;

    const owned = (await this.store.list()).filter((p) => p.ownerId === ownerId && (!turnOf || p.id === turnOf));
    const base = (p: (typeof owned)[number]) => ({
      id: p.id,
      status: p.status,
      updating: Boolean(p.updatingSince) && p.maintenanceKind !== "resume",
      agentIdleMs: null as number | null, // overridden below when a running pod's health reports it
    });
    // A worker POOL, not a batched barrier.
    //
    // This was `for (i += 6) { await Promise.all(batch) }`, which finishes each group of six at the
    // pace of its SLOWEST member — five fast pods wait on one stalled probe, every round. Lanes keep
    // the same ceiling on concurrent probes while letting a slow pod delay only its own lane. Same
    // shape as runIdleUpdateBatch, which already got this right.
    const CONCURRENCY = 6;
    const results: PodLiveSignals[] = new Array(owned.length);
    let next = 0;
    const lane = async (): Promise<void> => {
      while (next < owned.length) {
        const idx = next++;
        const p = owned[idx]!;
        results[idx] = await (async () => {
          // Only RUNNING pods get a health probe; others carry lifecycle only.
          //
          // A pod MID-UPDATE is skipped too, and this is the cheapest win in the sweep: its card
          // already reads `updating`, so a probe changes nothing the owner can see — while being
          // the MOST likely probe to hang, because the machine is being recreated underneath it.
          // Probing it spent a full timeout to learn what the row already knew.
          if (p.status !== "running" || p.updatingSince) {
            return {
              ...base(p),
              agentStatus: null,
              codexStatus: null,
              agentWaitingFor: null,
              setupProgress: null,
              agents: [],
              appListening: null,
              secretRequests: null,
              criticalIssue: null,
              unreachable: false,
            } satisfies PodLiveSignals;
          }
          const unreachableRow = (): PodLiveSignals => ({
            ...base(p),
            agentStatus: null,
            codexStatus: null,
            agentWaitingFor: null,
            memPressurePct: 0,
            setupProgress: null,
            agents: [],
            appListening: null,
            secretRequests: null,
            criticalIssue: null,
            unreachable: true,
          });
          // Breaker OPEN: this pod has failed BREAKER_TRIP times running and its backoff has not
          // elapsed. Report it silent without spending a lane on another timeout.
          const breaker = this.liveProbeBreaker.get(p.id);
          if (breaker && breaker.fails >= BREAKER_TRIP && Date.now() < breaker.retryAt) {
            breakered++;
            return unreachableRow();
          }
          try {
            const prov = this.providerFor(p.provider);
            // A SHORT budget: this is a user-facing poll, not a background sweep. A probe that
            // cannot answer in 3s reports the pod unknown rather than holding a lane for 30.
            probed++;
            const h = listedOnly(await prov.podHealth(p.id, { timeoutMs: DASHBOARD_PROBE_MS }), p.agents);
            this.liveProbeBreaker.delete(p.id); // answered — closed, from the FIRST success
            // An agent's own startup job is never the owner's red flag (alerts option B) — even from an
            // older bundle that still reports it as critical.
            const critical = h.issues.find((x) => x.severity === "critical" && !x.agent && !agentJobOf(x.id)) ?? null;
            // Preview truth: healthz.appListening is the cheap path (new images). On an
            // image that predates it, fall back to the METRICS app.listening probe — the
            // SAME source the cockpit's preview card uses (getPodAppListening → podMetrics),
            // so the card and the cockpit never disagree, even on un-updated pods.
            let appListening = typeof h.appListening === "boolean" ? h.appListening : null;
            if (appListening === null) {
              const m = await prov.fetchMetrics(p.id).catch(() => null);
              if (m?.app && typeof m.app.listening === "boolean") appListening = m.app.listening;
            }
            // The honest agent-activity signal: lastActivityMs from the new image, else the agent
            // transcript read via exec for older images (throttled per pod). Drives BOTH the card's
            // "active X ago" AND the lastActiveAt bump — so an un-updated pod shows real agent time
            // (not terminal noise) without a recreate.
            const activityMs = await this.agentActivityMs(prov, p.id, h);
            // activityMs null with nothing cached = the transcript read failed, not "no transcript".
            if (turnOf && (h.reachable === false || (activityMs === null && !this.agentActivityCache.has(p.id)))) return unreachableRow();
            await this.bumpLastActive(p, activityMs);
            return {
              ...base(p),
              agentStatus: h.agentStatus ?? null,
              codexStatus: h.codexStatus ?? null,
              agentWaitingFor: h.agentWaitingFor ?? null,
              agentBackgroundTasks: typeof h.agentBackgroundTasks === "number" ? h.agentBackgroundTasks : 0,
              memPressurePct: typeof h.memPressurePct === "number" ? h.memPressurePct : 0,
              setupProgress: h.setupProgress ?? null,
              // HONEST activity (newest transcript entry), not idleMs noise. Null only when even the
              // transcript read finds nothing (fresh pod) → client falls back to server-rendered lastActiveAt.
              agentIdleMs: activityMs,
              ...(h.updateHolds ? { updateHolds: h.updateHolds } : {}),
              agents: withAuthState(h.agents.map((a) => ({ id: a.id, authed: a.authed, loginExpired: a.loginExpired ?? false, needsReauth: a.needsReauth ?? false, expiresAt: a.expiresAt ?? null, authUrl: a.authUrl ?? null, authState: a.authState, plan: a.plan ?? null, rcState: a.rcState, rcCapable: a.rcCapable, connected: a.connected })), p.agentAuth, p.t3Control),
              appListening,
              secretRequests: typeof h.secretRequests === "number" ? h.secretRequests : null,
              criticalIssue: critical ? { title: critical.title, detail: critical.detail } : null,
              unreachable: false,
            } satisfies PodLiveSignals;
          } catch {
            const fails = (this.liveProbeBreaker.get(p.id)?.fails ?? 0) + 1;
            const backoff = Math.min(
              BREAKER_BASE_MS * 2 ** Math.max(0, fails - BREAKER_TRIP),
              BREAKER_MAX_MS,
            );
            this.liveProbeBreaker.set(p.id, { fails, retryAt: Date.now() + backoff });
            return unreachableRow();
          }
        })();
      }
    };
    await Promise.all(
      Array.from({ length: Math.max(1, Math.min(CONCURRENCY, owned.length)) }, () => lane()),
    );
    const rows = results.filter(Boolean);
    if (turnOf) return rows; // one pod is not the owner's list
    this.liveSignalsCache.set(ownerId, { at: Date.now(), rows });
    this.recordSweep({ ms: Date.now() - sweepStartedAt, pods: owned.length, probed, breakered });
    return rows;
  }

  /** The cockpit's Codex remote-control switch. OFF persists on the pod until
   * switched back on (boot/wake hooks honor it). */
  async setCodexRc(ownerId: string, id: string, on: boolean): Promise<void> {
    const rec = await this.owned(ownerId, id);
    if (rec.status !== "running") {
      throw new ControlError("the pod must be running to switch remote control", "invalid");
    }
    await this.providerFor(rec.provider).setCodexRc(id, on);
    await this.emit(rec, "codex_rc_toggled", { on });
  }

  async codexRcActive(ownerId: string, id: string): Promise<boolean> {
    const rec = await this.owned(ownerId, id);
    return this.providerFor(rec.provider).codexRcActive(id);
  }

  /** Read the cockpit-editable slice of the pod's ~/.claude/settings.json. Best-effort: a pod with
   * no file (or a garbled one) yields {} so the UI falls back to Claude's defaults. */
  async getClaudeSettings(ownerId: string, id: string): Promise<ClaudeSettings> {
    const rec = await this.owned(ownerId, id);
    if (rec.status !== "running")
      throw new ControlError("the pod must be running to read Claude settings", "invalid");
    const r = await this.providerFor(rec.provider).exec(id, [
      "cat",
      "/home/dev/.claude/settings.json",
    ]);
    if (r.exitCode !== 0 || !r.stdout.trim()) return {};
    try {
      return pickClaudeSettings(JSON.parse(r.stdout));
    } catch {
      return {};
    }
  }

  /** Merge a validated patch into ~/.claude/settings.json IN the pod, preserving every podway-managed
   * key (permissions, hooks, …). `null` for a key resets it to Claude's default. Returns the fresh
   * settings so the cockpit re-renders from the file that was actually written. */
  async saveClaudeSettings(
    ownerId: string,
    id: string,
    patch: ClaudeSettings,
  ): Promise<ClaudeSettings> {
    const rec = await this.owned(ownerId, id);
    if (rec.status !== "running")
      throw new ControlError("the pod must be running to change Claude settings", "invalid");
    const clean = validateClaudeSettings(patch); // throws ControlError on bad input
    const b64 = Buffer.from(JSON.stringify(clean), "utf8").toString("base64");
    const r = await this.providerFor(rec.provider).exec(id, [
      "python3",
      "-c",
      CLAUDE_SETTINGS_MERGE_PY,
      b64,
    ]);
    if (r.exitCode !== 0 || !r.stdout.includes("OK"))
      throw new Error(
        `couldn't save Claude settings: ${(r.stderr || r.stdout || "no output").trim().slice(0, 200)}`,
      );
    await this.emit(rec, "claude_settings_changed", { keys: Object.keys(clean) });
    return this.getClaudeSettings(ownerId, id);
  }


  /** Live config-refresh (docs/plans/live-config-refresh.md): push the CURRENT env `.claude` layer +
   * skills + freshly-resolved permissions into a RUNNING pod and re-apply them WITHOUT a recreate or
   * an agent restart. The same fresh resolve as an image update (`buildInitFiles` + `resolveWithConfig`),
   * but delivered via `provider.refreshConfig` instead of `updateImage`. Cloud-shaped (incus) and
   * self-host (local) both implement it; a provider without the capability, or a pod on an image that
   * predates the in-pod refresh script, reports `refreshed:false` with a note (delivery still happened).
   * Emits `config_refreshed`. Gated on a running pod. */
  async refreshPodConfig(ownerId: string, id: string): Promise<{ refreshed: boolean; note?: string }> {
    const rec = await this.owned(ownerId, id);
    if (rec.status !== "running")
      throw new ControlError("the pod must be running to refresh its config", "invalid");
    const provider = this.providerFor(rec.provider);
    if (!provider.refreshConfig)
      throw new ControlError("this pod's provider can't refresh config in place", "invalid");
    const payload = await this.resolveConfigPayload(rec);
    const result = await provider.refreshConfig(id, {
      claudeFiles: payload.claudeFiles,
      permissions: payload.permissions,
      relentless: relentlessSpec(rec),
    });
    // Record the delivered hash so the drift sweep treats the pod as in-sync (skip on a resolve
    // failure — we didn't actually deliver the current layer, so don't claim we did).
    if (payload.hash) await this.store.update(id, { configHash: payload.hash }).catch(() => undefined);
    await this.emit(rec, "config_refreshed", {
      refreshed: result.refreshed,
      files: payload.claudeFiles?.length ?? 0,
      ...(result.note ? { note: result.note } : {}),
    });
    return result;
  }

  /**
   * Resolve a pod's CURRENT `.claude`/skills/permissions layer FRESH (the same resolve an image
   * update does) + a stable hash of it. The hash is what drift-detection compares: it changes iff
   * the delivered bytes change. Best-effort — an env renamed out from under a live pod yields an
   * undefined payload + null hash (deliver nothing, claim nothing) rather than throwing.
   */
  private async resolveConfigPayload(
    rec: PodRecord,
    opts: { cached?: boolean } = {},
  ): Promise<{ claudeFiles?: { guest_path: string; raw_value: string }[]; permissions?: unknown; hash: string | null }> {
    // The claude files below drop pod-spec.json, so name/repo/agents don't reach them: env + hold do.
    const key = `${rec.environmentName}\0${rec.relentlessHold ? 1 : 0}`;
    const hit = this.configPayloadCache.get(key);
    if (opts.cached && hit && Date.now() - hit.at < CONFIG_PAYLOAD_TTL_MS) return hit.payload;
    try {
      const envDir = path.join(this.config.environmentsRoot, rec.environmentName);
      const resolved = await resolveWithConfig(envDir);
      const permissions = resolved.permissions;
      const files = await buildInitFiles({
        id: rec.id,
        resolved,
        envDir,
        name: rec.name ?? undefined,
        githubRepo: rec.githubRepo ?? undefined,
        agents: (rec.agents as never) ?? undefined,
        relentlessHold: rec.relentlessHold, // the relentless rule + skill follow the switch
      });
      const claudeFiles = files.filter((f) => f.guest_path.startsWith("/etc/podway/claude/"));
      const payload = { claudeFiles, permissions, hash: configLayerHash(claudeFiles, permissions) };
      this.configPayloadCache.set(key, { at: Date.now(), payload }); // a fresh resolve also refreshes the cache
      return payload;
    } catch (e) {
      this.log.warn("refresh_claude_layer_resolve_failed", { podId: rec.id, err: e });
      return { hash: null };
    }
  }

  /**
   * Auto-sync a RUNNING pod's config when it has drifted from the env's current layer — the reconcile
   * hook that replaces the manual "Sync config" button. Rides the reconcile sweep (already rotating
   * over running pods, thundering-herd-safe), so an env/image change reaches every running pod within
   * one rotation, no button press. Semantics:
   *   - config_hash NULL (fresh pod, or a legacy row from before this feature): BASELINE to the
   *     current hash WITHOUT delivering — the pod already booted with its layer, so a no-op delivery
   *     would just add noise. (Trade-off: a pod whose env changed between its last delivery and this
   *     baseline is not re-synced until the NEXT change — a one-time rollout gap, not ongoing.)
   *   - hash present AND different → DELIVER the current layer in place + record the new hash + emit.
   *   - equal → nothing.
   * Best-effort and gated on a provider that can refresh; a persistently-failing pod is backed off
   * in-memory so it doesn't exec every sweep.
   */
  private async reconcileConfigDrift(rec: PodRecord, prov: SandboxProvider): Promise<void> {
    if (typeof prov.refreshConfig !== "function") return;
    const payload = await this.resolveConfigPayload(rec, { cached: true });
    if (!payload.hash) return; // env didn't resolve — nothing trustworthy to compare
    if (payload.hash === rec.configHash) return; // in sync
    if (rec.configHash === null) {
      // Baseline silently — the pod already has this layer from boot/last delivery.
      await this.store.update(rec.id, { configHash: payload.hash }).catch(() => undefined);
      return;
    }
    // Real drift. Back off a pod that keeps failing so we don't exec it every sweep.
    const now = Date.now();
    const last = this.configDriftAttempt.get(rec.id) ?? 0;
    if (last && now - last < CONFIG_DRIFT_BACKOFF_MS) return;
    this.configDriftAttempt.set(rec.id, now);
    const result = await prov.refreshConfig(rec.id, {
      claudeFiles: payload.claudeFiles,
      permissions: payload.permissions,
      relentless: relentlessSpec(rec),
    });
    // Only record the new hash once the layer was actually delivered; a false record would suppress
    // future retries. `refreshed:false` (image predates the in-pod script) still DELIVERED the bytes,
    // so it counts as synced for hash purposes.
    await this.store.update(rec.id, { configHash: payload.hash }).catch(() => undefined);
    await this.emit(rec, "config_refreshed", {
      refreshed: result.refreshed,
      files: payload.claudeFiles?.length ?? 0,
      auto: true,
      ...(result.note ? { note: result.note } : {}),
    });
  }

  /** UNSCOPED lookup for preview routing (the requester may be anonymous when the
   * pod is public). Returns just what the gateway needs to make the auth + proxy
   * decision, or null if no such pod. Do NOT use for owner-scoped operations. */
  async lookupForPreview(
    id: string,
  ): Promise<{ podId: string; ownerId: string; previewPublic: boolean; previewAppAuth: boolean } | null> {
    const rec = await this.store.get(id);
    return rec
      ? { podId: rec.id, ownerId: rec.ownerId, previewPublic: rec.previewPublic, previewAppAuth: rec.previewAppAuth }
      : null;
  }

  /** Best-effort: unlink the pod's T3 Connect environment from the relay BEFORE the machine is torn
   * down, so a destroyed pod FREES its account slot. Orphaned env links accumulate and hit the
   * per-account tunnel quota — the exact 403 that blocked a fresh connect (2026-08-25). `t3 connect
   * unlink` calls `DELETE /v1/client/environment-links/:id` (frees the slot) AND the relay is flaky
   * (observed 500 upstream_unavailable; the CLI itself says "run again when the relay is reachable"),
   * so RETRY with backoff. Requires the pod still running (to exec + reach its stored token); a
   * stopped pod is skipped. NEVER throws — teardown must proceed even if the unlink can't complete. */
  private async t3UnlinkOnDestroy(rec: PodRecord, id: string): Promise<void> {
    if (!(rec.t3Connected || rec.t3Control) || rec.status !== "running") return;
    const prov = this.providerFor(rec.provider);
    for (let attempt = 1; attempt <= 3; attempt++) {
      const r = await prov
        .exec(id, ["su", "-", "dev", "-c", "npx --yes t3@latest connect unlink --base-dir /home/dev/.t3 2>&1"])
        .catch(() => null);
      const out = `${r?.stdout ?? ""}${r?.stderr ?? ""}`;
      // Retry only the relay's TRANSIENT failures (5xx / upstream_unavailable / "run again when the
      // relay is reachable" / network). A clean exit with none of those = the env record is revoked.
      const transient = /upstream_unavailable|internal_error|reachable|revoke the relay|ECONN|timed?\s*out|\b5\d\d\b/i.test(out);
      if (r && r.exitCode === 0 && !transient) {
        this.log.info("t3_unlink_on_destroy", { podId: id, attempt });
        return;
      }
      this.log.info("t3_unlink_retry", { podId: id, attempt, out: out.slice(0, 160) });
      if (attempt < 3) await new Promise((res) => setTimeout(res, attempt * 3000));
    }
    this.log.warn("t3_unlink_on_destroy_failed", { podId: id, note: "env link may still hold an account slot" });
  }

  async destroy(ownerId: string, id: string): Promise<void> {
    const rec = await this.owned(ownerId, id);
    // Persist the state FIRST: teardown takes 10-20s (machine destroy + volume
    // detach retries) and the UI must keep showing "removing" across refreshes.
    await this.store.update(id, { status: "destroying" });
    // Free the pod's T3 Connect env slot while the machine is still alive to exec (best-effort).
    await this.t3UnlinkOnDestroy(rec, id).catch(() => undefined);
    // Retry once: a teardown racing the pod's own stop/start can fail half-way (Incus deleted the root disk
    // but kept the instance record, 2026-11-23); a second DELETE of that half-deleted instance succeeds.
    // A failure after the retry leaves the row "destroying" (never resurrected) and destroy is idempotent.
    const prov = this.providerFor(rec.provider);
    await prov.destroy(id).catch(async (e) => {
      this.log.warn("destroy_retry", { podId: id, err: (e as Error).message });
      await new Promise((r) => setTimeout(r, DESTROY_RETRY_MS));
      await prov.destroy(id);
    });
    // Emit BEFORE deleting the row: this closes the pod's final awake interval,
    // and it's the one event most likely to be wanted after the pod is gone
    // (what did this actually cost?). pod_events has no FK, so it survives.
    await this.emit(rec, "destroyed", { machineId: rec.machineId });
    await this.store.delete(id);
    await this.config.onPodDestroyed?.(rec).catch((e) => this.log.error("pod_destroyed_hook_failed", { podId: id, err: e }));
  }

  /**
   * Re-enqueue a FAILED pod for provisioning (owner-scoped). Resets the durable
   * job state to a fresh, unleased claim so the provisioner loop rebuilds it on
   * its next tick — createPod is idempotent by pod id, so any partial machine is
   * adopted rather than duplicated. Throws on a non-error pod so a stale Retry
   * button can't disturb a healthy one.
   */
  async retryProvision(ownerId: string, id: string): Promise<PodRecord> {
    const rec = await this.owned(ownerId, id);
    if (rec.status !== "error") {
      throw new ControlError(`pod ${id} is not in a failed state`, "invalid");
    }
    return this.store.update(id, {
      status: "provisioning",
      provisionError: null,
      provisionAttempts: 0,
      provisionLeaseUntil: null,
    });
  }

  /** Live resource metrics for ONE pod (Stats tab), owner-scoped. Null when the
   * pod isn't running or its agent is unreachable / too old to serve /metrics. */
  async podMetrics(
    ownerId: string,
    id: string,
    windowMs?: number,
  ): Promise<MetricsSnapshot | null> {
    const rec = await this.owned(ownerId, id);
    if (rec.status !== "running") return null;
    return this.providerFor(rec.provider)
      .fetchMetrics(id, windowMs)
      .catch(() => null);
  }

  /** A PNG thumbnail of the pod's own preview app, captured pod-side. Owner-scoped; null when the pod
   * isn't running, nothing serves the port, or the agent can't produce one. */
  async podPreviewShot(ownerId: string, id: string): Promise<Buffer | null> {
    const rec = await this.owned(ownerId, id);
    if (rec.status !== "running") return null;
    return this.providerFor(rec.provider)
      .previewShot(id)
      .catch(() => null);
  }

  /**
   * Usage for ONE pod, derived from its event log. Owner-scoped (the cockpit's
   * Stats tab). Users see usage; cost stays in the backoffice (decided 2026-07-17).
   */
  async podUsage(ownerId: string, id: string): Promise<PodUsage | null> {
    const rec = await this.owned(ownerId, id);
    // Pass the pod's live status so a trailing interval the log couldn't observe
    // (a suspend from before the event log existed) reflects reality, not "running".
    return usageForPod(await this.store.listEvents(id), Date.now(), rec.status);
  }

  /**
   * Apply a new pod image IN PLACE, keeping the volume — `~/work`, the agent's
   * plan/data and the Claude login all survive (docs/plans/pre-alpha-plan.md P2.5).
   * A running pod cold-restarts (its live conversation ends; the agent resumes via
   * `claude --continue` + the greeter's resume nudge). A suspended pod is left
   * asleep and picks the image up on its next wake — we never wake one to update it.
   */
  /**
   * App bundle update (fast-ship-loop D4): switch a running pod to `bundle` without recreating it. On
   * success the pod row records the bundle it now runs; any outcome is an event. A provider without bundle
   * support (self-host) answers `unsupported`, and the caller offers the image update instead.
   */
  async applyPodBundle(ownerId: string, id: string, bundle: BundleDelivery): Promise<BundleApplyResult> {
    const rec = await this.owned(ownerId, id);
    const prov = this.providerFor(rec.provider);
    if (!prov.applyBundle) return { ok: false, reason: "unsupported", detail: "this provider has no bundle updates" };
    const r = await prov.applyBundle(id, bundle);
    if (r.ok) {
      await this.store.update(id, { bundleId: r.bundleId });
      await this.emit(rec, "bundle_applied", { bundle: r.bundleId, pushedParts: r.pushedParts });
    } else {
      await this.emit(rec, "bundle_failed", { bundle: bundle.id, reason: r.reason, detail: r.detail });
    }
    return r;
  }

  /** Put the current app bundle on a just-provisioned pod whose image's own bundle is behind it (the same
   * bundleBehind rule as the Quick update, via latestBundleFor). Same switch + events as applyPodBundle
   * (bundle_applied / bundle_failed; the provider switches back when pod-agent does not return), without the
   * update progress view. Takes the bundle claim so no other bundle path switches the pod meanwhile. A
   * failure leaves the pod running on its image's files, offering the Quick update. Never throws. Self-host
   * (local provider) has no bundles: skipped. */
  private async bundleNewPod(id: string): Promise<void> {
    if (!this.config.latestBundleFor || this.bundleClaims.has(id)) return;
    this.bundleClaims.add(id);
    try {
      const rec = await this.store.get(id);
      if (!rec || rec.status !== "running" || rec.updatingSince || rec.provider === "local") return;
      const b = await this.config.latestBundleFor(rec);
      if (!b) return;
      const r = await this.applyPodBundle(rec.ownerId, id, b);
      this.log.info("new_pod_bundle", { podId: id, bundle: b.id, ok: r.ok, ...(r.ok ? {} : { reason: r.reason }) });
    } catch (e) {
      this.log.warn("new_pod_bundle_failed", { podId: id, err: String(e) });
    } finally {
      this.bundleClaims.delete(id);
    }
  }

  /**
   * The owner's Update click when only the app bundle is behind (fast-ship-loop D4): the same progress
   * fields and events as an image update (updatingSince → `updated` / `update_failed`), so the cockpit's
   * progress view and its failure line need no second path. Returns at once; the switch runs detached.
   */
  async startPodBundleUpdate(ownerId: string, id: string, bundle: BundleDelivery): Promise<void> {
    const rec = await this.claimBundleUpdate(ownerId, id, bundle);
    if (!rec) throw new Error("This pod is already updating.");
    void this.box(rec.provider).gate.run(`bundle:${id}`, () => this.runBundleUpdate(ownerId, rec, id, bundle), { bypass: true });
  }

  /** Mark a bundle update in flight, or return null when the pod is ALREADY updating (image or bundle).
   * Every bundle path (the Update click, the night run, the admin route) takes this, so two can never
   * switch one pod at once. ponytail: read-then-write on one gateway process; a DB compare-and-swap
   * (like claimProvisioning) if bundle updates ever run from more than one process. */
  private async claimBundleUpdate(ownerId: string, id: string, bundle: BundleDelivery): Promise<PodRecord | null> {
    // Synchronous check-and-add first: the row read below is async, so two sweeps could both see "not
    // updating" before either writes. The row check then covers an image update already in flight.
    if (this.bundleClaims.has(id)) return null;
    this.bundleClaims.add(id);
    try {
      const rec = await this.owned(ownerId, id);
      if (rec.updatingSince) {
        this.bundleClaims.delete(id);
        return null;
      }
      await this.store.update(id, {
        updatingSince: new Date().toISOString(),
        maintenanceKind: "update",
        ...this.opStartPatch("quick", "handoff"),
        updateQueuedSince: null,
        updateWhenIdleSince: null,
      });
      await this.emit(rec, "update_started", { to: bundle.id, kind: "bundle" });
      return rec;
    } catch (e) {
      this.bundleClaims.delete(id);
      throw e;
    }
  }

  /** Run a claimed bundle update to the end: the switch, then clear the in-flight flag and emit
   * `updated` / `update_failed` (the cockpit's progress and failure line). Never rejects. */
  private async runBundleUpdate(ownerId: string, rec: PodRecord, id: string, bundle: BundleDelivery, auto?: AutoRun): Promise<BundleApplyResult> {
    // The switch restarts the pod-agent, which ends the agent's background tasks (a server it started):
    // hand off first, like an image update, so the agent notes them and starts them again (owner, 2026-11-11).
    const handoff = await requestHandoff({ provider: this.providerFor(rec.provider), podId: id, log: this.log }).catch(
      (e) => ({ written: [], outcome: "skipped" as const, reason: String(e) }),
    );
    await this.opStep(id, "handoff", handoff.outcome === "written" ? "done" : "skipped", handoff.reason);
    await this.opStep(id, "switch", "active");
    const r = await this.applyPodBundle(ownerId, id, bundle).catch(
      (e): BundleApplyResult => ({ ok: false, reason: "failed", detail: String(e) }),
    );
    await this.opDrain(id);
    await this.store.update(id, { updatingSince: null, updateStage: null, maintenanceKind: null }).catch(() => undefined);
    this.bundleClaims.delete(id);
    if (r.ok) await this.opFinish(id, "ok");
    else
      await this.opFinish(
        id,
        r.reason === "rolled_back" ? "rolled_back" : "failed",
        r.reason === "rolled_back"
          ? "The new version did not start, so your pod went back to the version it had."
          : r.reason === "refused"
            ? `The update could not start: ${r.detail}`
            : "The update did not finish.",
      );
    if (r.ok) {
      await this.emit(rec, "updated", { from: rec.bundleId ?? null, to: r.bundleId, kind: "bundle" });
    } else {
      const message =
        r.reason === "rolled_back"
          ? "The new version did not start, so your pod went back to the version it had."
          : r.reason === "refused"
            ? UNTOUCHED_MSG
            : "The update did not finish. If the pod misbehaves, click Update again.";
      const meta = { error: r.reason === "refused" ? r.detail : message, message, kind: "bundle", reason: r.reason, touched: r.reason !== "refused" };
      if (auto) {
        await this.emit(rec, "update_deferred", { ...meta, attempt: auto.attempt });
        await this.checkAutoUpdateStreak(rec, meta.error);
      } else await this.emit(rec, "update_failed", meta);
    }
    return r;
  }

  /**
   * Start an image update and RETURN IMMEDIATELY. The recreate takes minutes
   * (stop → recreate → boot → re-push spec → agent ready); awaiting it inside a
   * server action held Next's action queue, which blocked every navigation in
   * the dashboard — the cockpit appeared frozen (reported 2026-07-24). The work
   * runs detached and reports progress through pod_events, which the cockpit
   * polls, so the UI stays live and can show the real stage + elapsed time.
   */
  async startPodImageUpdate(ownerId: string, id: string, image: string): Promise<void> {
    const rec = await this.owned(ownerId, id);
    // Mark the update in-flight ON THE ROW before returning. This is the render
    // source of truth: the pods list and the cockpit both read updatingSince, so
    // the pod shows "Updating…" straight from the backend and survives a
    // navigate-away/refresh — NOT client-only state (regression fixed 2026-07-24).
    await this.markUpdateStarted(rec, id, image);
    // Detached on purpose: no await. Failures land as an update_failed event AND
    // clear the in-flight flag, so the UI reports them instead of the caller.
    void this.runPodImageUpdate(rec, id, image, "bypass").catch((e) => this.clearUpdateFailure(rec, id, e));
  }

  /** Flag the row "updating" (the render source of truth) + emit update_started. */
  private async markUpdateStarted(rec: PodRecord, id: string, image: string): Promise<void> {
    this.refuseWithoutMachine(rec);
    await this.store.update(id, {
      updatingSince: new Date().toISOString(),
      maintenanceKind: "update",
      // The hand-off is the FIRST step; this used to write "starting" (step 4) and then "handoff",
      // so every update's progress jumped backwards (honest-pod-progress).
      ...this.opStartPatch("update", rec.status === "running" ? "handoff" : "stop"),
      // This pod's turn has come: it is updating now, not waiting. Cleared HERE rather than in
      // the batch loop, so it is cleared on every path into an update — a single pod's Update
      // button included — and a stale "queued" badge cannot outlive the thing it describes.
      updateQueuedSince: null,
      updateWhenIdleSince: null,
    });
    await this.emit(rec, "update_started", { to: image });
  }

  /** On a failed recreate: clear the in-flight flag and record it — `update_failed` (the owner's click, the
   * cockpit reports it) or, for an automatic run, a quiet `update_deferred`. Returns whether the pod was
   * touched (the provider reached its stop step); an untouched pod still runs its old version. */
  private async clearUpdateFailure(
    rec: PodRecord,
    id: string,
    e: unknown,
    outcome: OperationOutcome = "failed",
    auto?: AutoRun,
  ): Promise<"touched" | "untouched"> {
    this.log.error("update_pod_image_failed", { podId: id, err: e });
    await this.opDrain(id);
    // Touched = the provider reported a stage (its first is "stopping"). None → it failed before it stopped
    // the pod (2026-11-30: `incus GET` timed out on an overloaded box). An interrupted (hung) update counts
    // as touched: we cannot know how far it got.
    const touched = this.updateStaged.delete(id) || outcome !== "failed";
    await this.store
      .update(id, { updatingSince: null, updateStage: null, maintenanceKind: null })
      .catch(() => undefined);
    await this.opFinish(id, outcome, (e as Error)?.message ?? String(e));
    // A FAILED UPDATE MUST NOT LEAVE THE POD OFF. The update stops the pod before recreating it, so
    // anything that throws in between leaves a pod that WAS running powered down — and nothing else
    // ever turns it back on. That is strictly worse than not updating: the owner asked for a newer
    // image and got an offline machine, with only an `update_failed` event to say so. It happened on
    // 2026-09-06 (life-architect sat stopped after a half-dead instance failed its graceful stop).
    //
    // Best-effort and never rethrows: this runs on the failure path, and a pod we could not restart
    // must still record the ORIGINAL failure rather than be masked by a second one.
    // Only when the update got as far as stopping it: a wake on an overloaded box can time out too, and
    // that must not read as "the pod is off" for a pod that never stopped.
    let off = false;
    if (rec.status === "running" && touched) {
      try {
        const info = await this.providerFor(rec.provider).wake(id);
        await this.store.update(id, { status: info.status }).catch(() => undefined);
        this.log.info("update_failure_pod_restarted", { podId: id, status: info.status });
      } catch (restartErr) {
        off = true;
        this.log.error("update_failure_pod_restart_failed", { podId: id, err: restartErr });
      }
    }
    const error = (e as Error)?.message ?? String(e);
    const message = !touched
      ? UNTOUCHED_MSG
      : off
        ? "The update did not finish and the pod did not start again. Restart it from Settings."
        : "The update did not finish. Your pod started again on the version it had.";
    if (auto) await this.emit(rec, "update_deferred", { error, message, touched, attempt: auto.attempt });
    else await this.emit(rec, "update_failed", { error, message, touched });
    if (off) this.recheckLeftOff(rec, error);
    else if (auto) await this.checkAutoUpdateStreak(rec, error);
    return touched ? "touched" : "untouched";
  }

  /** Automatic updates of this pod failed on 3 separate nights with no success since → tell the owner. */
  private async checkAutoUpdateStreak(rec: PodRecord, error: string): Promise<void> {
    const events = await this.store.listEvents(rec.id).catch(() => [] as PodEvent[]);
    const lastOk = Math.max(0, ...events.filter((x) => x.type === "updated").map((x) => Date.parse(x.at)));
    const fails = events
      .filter((x) => x.type === "update_deferred" && x.meta?.reason !== "box_busy" && Date.parse(x.at) > lastOk)
      .map((x) => Date.parse(x.at))
      .sort((a, b) => a - b);
    // A "night" = failures within 12 h of the first of them (the same-night retry can cross midnight UTC).
    let nights = 0;
    let start = -Infinity;
    for (const t of fails) if (t - start > 12 * 3600_000) (nights++, (start = t));
    if (nights >= 3) await this.tellOwnerAboutUpdate(rec, "update-keeps-failing", error, true);
  }

  /** The restart after a failed update threw — but a busy box often brings the pod up minutes later, or the
   * update itself finished (2026-12-01: 12 "did not start again" emails, every pod running). Look again
   * after `leftOffRecheckMs`; tell the owner only if the provider says it is not running or its agent is
   * unreachable. Can't ask the provider → no email. ponytail: an in-process timer; a gateway restart in
   * the window drops the email (the cockpit still shows the failure). */
  private recheckLeftOff(rec: PodRecord, error: string): void {
    const t = setTimeout(() => {
      void (async () => {
        const prov = this.providerFor(rec.provider);
        let up: boolean;
        try {
          const info = await prov.getPod(rec.id);
          up = info.status === "running" && (await prov.agentReady(rec.id).catch(() => false));
          if (up) await this.store.update(rec.id, { status: "running" }).catch(() => undefined);
        } catch (err) {
          this.log.warn("update_left_off_recheck_failed", { podId: rec.id, err });
          return;
        }
        if (up) return this.log.info("update_left_off_recovered", { podId: rec.id });
        await this.tellOwnerAboutUpdate(rec, "update-left-pod-off", error, false);
      })().catch(() => undefined);
    }, this.config.leftOffRecheckMs ?? 10 * 60_000);
    t.unref?.();
  }

  /** In flight: two concurrent failure paths for one pod (the hung-update sweep runs twice) must not both send. */
  private readonly updateNotifying = new Set<string>();

  /** One `update_attention` event + one owner email per pod and issue per 24 h (like agent_stuck). */
  private async tellOwnerAboutUpdate(rec: PodRecord, issue: UpdateIssue, error: string, oldVersion: boolean): Promise<void> {
    const key = `${rec.id} ${issue}`;
    if (this.updateNotifying.has(key)) return;
    this.updateNotifying.add(key);
    try {
      const now = Date.now();
      const events = await this.store.listEvents(rec.id).catch(() => null);
      if (!events) return; // can't check the 24 h gate → don't risk a repeat email
      if (events.some((x) => x.type === "update_attention" && x.meta?.issue === issue && now - Date.parse(x.at) < 24 * 3600_000)) return;
      await this.emit(rec, "update_attention", { issue, error });
      this.log.warn("update_owner_told", { podId: rec.id, issue });
      await this.config.onUpdateNeedsOwner?.(rec, { issue, oldVersion }).catch(() => undefined);
    } finally {
      this.updateNotifying.delete(key);
    }
  }

  /** AWAITABLE image update — same as startPodImageUpdate but it does NOT detach the recreate, so a
   * caller (the bulk-update batch) can bound how many run at once. Its failure handling is identical,
   * so a failed pod never rejects this and never stalls the batch. */
  private async applyPodImageUpdate(ownerId: string, id: string, image: string, auto?: AutoRun): Promise<"ok" | "touched" | "untouched"> {
    const rec = await this.owned(ownerId, id);
    await this.markUpdateStarted(rec, id, image);
    try {
      await this.runPodImageUpdate(rec, id, image, auto ? "held" : "queue");
      return "ok";
    } catch (e) {
      return this.clearUpdateFailure(rec, id, e, "failed", auto);
    }
  }

  // ---- Pod operations: the ordered, forward-only step log the progress screen renders
  // (honest-pod-progress). Writes are serialized per pod in call order, because provider stage
  // reports arrive as sync fire-and-forget callbacks; each write re-reads the row and only moves the
  // log forward (@podway/shared/pod-operation `advance`). ponytail: in-process chain; a DB
  // compare-and-swap if operations ever run from two processes at once.
  private readonly opChains = new Map<string, Promise<void>>();
  /** Pods whose running image update reached a provider stage (the pod was touched). Cleared on finish/fail. */
  private readonly updateStaged = new Set<string>();

  private opWrite(id: string, fn: (rec: PodRecord) => Partial<PodRecord> | null): Promise<void> {
    const prev = this.opChains.get(id) ?? Promise.resolve();
    const next = prev.then(async () => {
      const rec = await this.store.get(id);
      const patch = rec ? fn(rec) : null;
      if (patch) await this.store.update(id, patch);
    }).catch((e) => this.log.warn("pod_operation_write_failed", { podId: id, err: String(e) }));
    this.opChains.set(id, next);
    return next;
  }

  /** Wait for every queued step write, so a finishing write cannot be overtaken by a late stage. */
  private async opDrain(id: string): Promise<void> {
    await this.opChains.get(id);
  }

  /** The row patch that opens an operation at its first step. */
  private opStartPatch(kind: OperationKind, firstStep: string): Partial<PodRecord> {
    const now = new Date().toISOString();
    const operation = advanceOp(newOperation(randomUUID(), kind, now), firstStep, "active", now);
    return { operation, updateStage: firstStep };
  }

  /** Open an operation only if none is open (the admin/batch image paths skip markUpdateStarted). */
  private opEnsure(id: string, kind: OperationKind, firstStep: string): Promise<void> {
    return this.opWrite(id, (rec) => (rec.operation && !rec.operation.finishedAt ? null : this.opStartPatch(kind, firstStep)));
  }

  private opStep(id: string, key: string, state: StepState, reason?: string): Promise<void> {
    return this.opWrite(id, (rec) => {
      const op = rec.operation;
      if (!op || op.finishedAt) return null;
      const next = advanceOp(op, key, state, new Date().toISOString(), reason);
      return next === op ? null : { operation: next, updateStage: currentStepKey(next) };
    });
  }

  private opFinish(id: string, outcome: OperationOutcome, reason?: string): Promise<void> {
    return this.opWrite(id, (rec) => {
      const op = rec.operation;
      if (!op || op.finishedAt) return null;
      return { operation: finishOp(op, outcome, new Date().toISOString(), reason) };
    });
  }

  /** Whether an update is in flight for this pod, and the stage it's on — read
   * from the DURABLE row fields (updatingSince/updateStage), so it's consistent
   * with what the list shows and refresh-safe. Reconcile still owns `status`;
   * these fields are orthogonal. `error` is the last failure since the pod isn't
   * updating and its image is still behind (surfaced by the caller if wanted). */
  async podUpdateProgress(
    ownerId: string,
    id: string,
  ): Promise<{
    active: boolean;
    stage: string | null;
    startedAt: string | null;
    error: string | null;
    operation?: PodRecord["operation"];
    /** Out-of-memory kills in the last 24 h — the progress screen warns that steps can be slow. */
    oomLast24h?: number;
  }> {
    const rec = await this.owned(ownerId, id);
    if (rec.updatingSince) {
      const since = Date.now() - 24 * 3600_000;
      const oomLast24h = (await this.store.listEvents(id).catch(() => []))
        .filter((e) => e.type === "oom_killed" && Date.parse(e.at) >= since).length;
      return {
        active: true,
        stage: rec.updateStage,
        startedAt: rec.updatingSince,
        error: null,
        operation: rec.operation ?? null,
        oomLast24h,
      };
    }
    // Not updating: surface the most recent update_failed (if any) so the cockpit
    // can show why the last attempt didn't take, even after a reload.
    const events = await this.store.listEvents(id);
    // Only if no update started or finished SINCE: a month-old failure was shown again after a later
    // update succeeded (ogo.co.il growth, 2026-10-13). A resize ends it too (the resize progress view reads
    // this, and showed a night-update failure after a resize, 2026-11-30); a dismissed one stays gone.
    const marks = new Set(["update_failed", "updated", "update_started", "resize_started", "resized", "resume_failed", "machine_rebuilt"]);
    const last = [...events].reverse().find((e) => marks.has(e.type));
    if (last?.type === "resume_failed") return { active: false, stage: null, startedAt: null, error: RESUME_FAILED_MSG };
    const lastFailed = last?.type === "update_failed" && !last.dismissedAt ? last : undefined;
    return {
      active: false,
      stage: null,
      startedAt: null,
      // Plain words only — the raw provider error stays in the event meta and the logs.
      error: lastFailed ? updateFailureMessage(lastFailed.meta) : null,
    };
  }

  private async runPodImageUpdate(
    rec: PodRecord,
    id: string,
    image: string,
    /** recreateGate: wait for a slot, bypass the wait (the owner's single click; still counts), or the
     * caller already holds one (an automatic lane). */
    slot: "queue" | "bypass" | "held" = "queue",
  ): Promise<PodRecord> {
    const from = rec.imageDigest;
    // Same as suspend: the recreate kills the agent mid-task. Ask for a handoff before
    // the provider touches the instance. This sits INSIDE the detached runner so the
    // brief wait is covered by the durable update-progress the cockpit already renders,
    // rather than making the owner's click feel hung.
    // This pod's turn has come, so it is updating — not waiting. Cleared HERE because this is the
    // ONE write EVERY image-update path makes, the admin API included. It used to be cleared only in
    // markUpdateStarted(), which adminUpdatePodImage() never calls — so updating the fleet through
    // the admin API stamped every pod "queued" and had no way to unstamp them. A queued stamp BLOCKS
    // the cockpit, so that locked five of the owner's pods out for 24 minutes (2026-09-07).
    //
    // Cleared BEFORE the provider is touched, so even an update that FAILS cannot strand a pod
    // behind a stamp nobody clears. Deliberately NOT in resizePod(): a resize is not an update, and
    // a pod still waiting for its batch must keep the stamp.
    await this.store.update(id, { updateQueuedSince: null }).catch(() => undefined);
    // Every image-update path reaches here, the admin API included (which never calls
    // markUpdateStarted): open the operation if none is open yet.
    await this.opEnsure(id, "update", rec.status === "running" ? "handoff" : "stop");
    if (rec.status === "running") {
      const handoff = await requestHandoff({ provider: this.providerFor(rec.provider), podId: id, log: this.log });
      await this.opStep(id, "handoff", handoff.outcome === "written" ? "done" : "skipped", handoff.reason);
    }
    // Resolve the env FRESH so the update delivers the CURRENT .claude layer
    // (skills/rules) to the pod — an update used to refresh only the image, so a
    // skill shipped after pod-creation never reached existing pods (2026-07-28).
    // Best-effort: an env renamed out from under a live pod must not fail its
    // image update — that pod just keeps its existing layer.
    let claudeFiles: { guest_path: string; raw_value: string }[] | undefined;
    // Freshly-resolved permission preset, so an update refreshes a pod's permissions from
    // current code instead of the frozen preset it was created with (see updateImage /
    // refreshSpecPermissions). Same resolve as the .claude layer below — one call.
    let permissions: unknown;
    try {
      const envDir = path.join(this.config.environmentsRoot, rec.environmentName);
      const resolved = await resolveWithConfig(envDir);
      permissions = resolved.permissions;
      const files = await buildInitFiles({
        id,
        resolved,
        envDir,
        name: rec.name ?? undefined,
        githubRepo: rec.githubRepo ?? undefined,
        agents: (rec.agents as never) ?? undefined,
        relentlessHold: rec.relentlessHold, // the relentless rule + skill follow the switch
      });
      claudeFiles = files.filter((f) => f.guest_path.startsWith("/etc/podway/claude/"));
    } catch (e) {
      this.log.warn("update_claude_layer_resolve_failed", { podId: id, err: e });
    }
    const recreate = () => this.providerFor(rec.provider).updateImage(
      id,
      image,
      (stage) => {
        this.updateStaged.add(id);
        // Persist the phase to the operation's step log (render truth; forward-only, serialized per
        // pod) AND keep the event for audit.
        const key = stepForProviderStage(stage);
        if (key) void this.opStep(id, key, "active");
        void this.emit(rec, "update_stage", { stage });
      },
      // Pass the CURRENT display name so updateImage refreshes the preserved spec's podName from the
      // DB — otherwise a dashboard rename is frozen on-pod and the Claude-app session reverts (2026-08-30).
      // agentAuth travels with the update for the same reason `name` does: the pod-spec is preserved
      // verbatim across a recreate, so the DB is the only thing that can correct a drifted value.
      {
        claudeFiles,
        permissions,
        name: rec.name ?? null,
        agentAuth: rec.agentAuth ?? null,
        relentless: relentlessSpec(rec),
      },
    );
    const info = slot === "held" ? await recreate() : await this.box(rec.provider).gate.run(`update:${id}`, recreate, { bypass: slot === "bypass" });
    const to = info.imageDigest ?? image.split("@")[1] ?? null;
    // The recreate just delivered this env's current layer — record its hash so the drift sweep
    // sees the pod as in-sync and doesn't redundantly re-deliver. Only when it resolved (null hash =
    // env didn't resolve = we delivered no layer, so leave the prior hash untouched).
    const cfgHash = configLayerHash(claudeFiles, permissions);
    // Retry this ONE write. It is the write that ENDS the update, and losing it strands the pod
    // mid-flight: the row keeps saying "Booting the pod" forever from the owner's side even though
    // the machine is up and healthy. That happened on 2026-09-07 — a transient blip reset every
    // web→postgres connection at once ("Connection terminated unexpectedly" one side, "connection
    // reset by peer" the other; postgres itself never restarted), and the pod sat stuck until the
    // 8-minute stale sweep caught it.
    //
    // The sweep is the safety net and it worked. This is so the net is rarely needed: one immediate
    // retry costs nothing and covers exactly the failure observed — a connection dropped between two
    // healthy processes, where the very next attempt succeeds on a fresh one.
    const finish = {
      imageDigest: to,
      // A new image boots on the bundle it carries (fast-ship-loop D4): any bundle applied earlier is gone.
      // Set to the latest bundle below when it is applied right after the image.
      bundleId: null as string | null,
      ...(cfgHash ? { configHash: cfgHash } : {}),
      machineId: info.machineId ?? rec.machineId,
      status: info.status,
      // Update finished — clear the in-flight flag so the row stops reading
      // "updating" and the digest/status below become authoritative again.
      updatingSince: null,
      updateStage: null,
      maintenanceKind: null,
      // The pod restarts, so the OLD bridge session is dead. Clearing this stops
      // the cockpit handing out a link to a session that no longer exists;
      // reconcile repopulates it once the greeter re-enables RC.
      sessionUrl: null,
    };
    // The latest app bundle, right after the image (same operation, step "bundle"). A failed switch does
    // not undo the image: the update still succeeds and the pod then offers the Quick update.
    if (info.status === "running" && this.config.latestBundleFor) {
      const b = await this.config.latestBundleFor({ ...rec, imageDigest: to, bundleId: null }).catch(() => null);
      if (b) {
        await this.store.update(id, { imageDigest: to, bundleId: null }).catch(() => undefined);
        void this.opStep(id, "bundle", "active");
        const r = await this.applyPodBundle(rec.ownerId, id, b).catch(
          (e): BundleApplyResult => ({ ok: false, reason: "failed", detail: String(e) }),
        );
        await this.opStep(id, "bundle", r.ok ? "done" : "skipped", r.ok ? undefined : "the app files did not switch — Update again for them");
        if (r.ok) finish.bundleId = r.bundleId;
      } else {
        await this.opStep(id, "bundle", "skipped", "already current");
      }
    }
    let updated: PodRecord;
    await this.opDrain(id);
    try {
      updated = await this.store.update(id, finish);
    } catch (e) {
      this.log.warn("update_finish_write_failed_retrying", { podId: id, err: String(e) });
      updated = await this.store.update(id, finish);
    }
    await this.opFinish(id, "ok");
    this.updateStaged.delete(id);
    // Incus recreates the instance from a FRESH root fs on an image update, so
    // /etc/podway/secrets.env is gone — re-inject from the vault (DB is the source
    // of truth; the app reads secrets at start, and the post-update restart picks
    // them up). Best-effort; a later reconcile/wake also re-injects.
    if (info.status === "running" && this.config.secretVault) {
      const keys = await this.config.secretVault.listKeys(id).catch(() => [] as string[]);
      if (keys.length > 0) {
        // NOT swallowed. This failing means the pod comes back WITHOUT its secrets, and until
        // 2026-09-07 that was invisible: the ops pod ran for hours with no APIFY/TELEGRAM keys,
        // its jobs failed, and it told its owner the secrets were "gone" — they were safe in the
        // vault the whole time. A pod running without its secrets must never look healthy.
        await this.pushSecrets(id).catch((e) => {
          this.log.error("secret_reinject_after_update_failed", { podId: id, error: String(e) });
        });
      }
    }
    // from→to is the rollback target and the failure detector (docs P2.5).
    await this.emit(rec, "updated", { from, to });
    return updated;
  }

  /**
   * The agent's REAL last-activity for a pod whose image doesn't report `lastActivityMs` on /healthz
   * (older images): exec a tiny reader in the pod that scans the Claude transcripts + Codex rollouts —
   * the SAME source the new image reads natively — so an un-updated pod still shows honest agent time
   * WITHOUT a recreate. Throttled per pod (~60s) so a frequent dashboard poll doesn't hammer the box;
   * the cached value ages forward between probes. As pods take the new image this path falls away.
   * Returns ms since the newest transcript entry, or null (fresh pod / no transcript / read failed). */
  private readonly agentActivityCache = new Map<string, { at: number; ms: number | null }>();
  private async transcriptActivityMs(prov: SandboxProvider, id: string): Promise<number | null> {
    const now = Date.now();
    const cached = this.agentActivityCache.get(id);
    if (cached && now - cached.at < 60_000) {
      return cached.ms === null ? null : cached.ms + (now - cached.at); // age it forward
    }
    if (typeof prov.exec !== "function") return cached?.ms ?? null;
    try {
      const r = await prov.exec(id, ["bash", "-lc", AGENT_ACTIVITY_SCRIPT]);
      const n = Number.parseInt((r.stdout ?? "").trim(), 10);
      const ms = Number.isFinite(n) && n >= 0 ? n : null;
      this.agentActivityCache.set(id, { at: now, ms });
      return ms;
    } catch {
      return cached?.ms ?? null;
    }
  }

  /** The honest activity signal for a pod: `lastActivityMs` from the new image, else the agent
   * transcript read via exec for older images. Ms since the agent's newest transcript entry, or null. */
  private async agentActivityMs(
    prov: SandboxProvider,
    id: string,
    health: PodHealth,
  ): Promise<number | null> {
    if (typeof health.lastActivityMs === "number" && Number.isFinite(health.lastActivityMs) && health.lastActivityMs >= 0) {
      return health.lastActivityMs;
    }
    return this.transcriptActivityMs(prov, id);
  }

  /**
   * Advance lastActiveAt to the agent's real last activity (`activityMs` = ms since its newest
   * TRANSCRIPT entry — message, tool call, or tool result, the same source the agent app shows) when
   * that's newer than recorded. `lastActiveAt` tracks the AGENT DOING REAL WORK — deliberately NOT
   * terminal traffic: a running app or a spinner streams terminal output every second, which pinned an
   * idle pod to "active now" (makore.app prod, 2026-08-19). Terminal traffic no longer bumps it (the
   * gateway's `markActive`/`touch` path was removed), and we do NOT fall back to the flickery
   * `agentStatus === "busy"`. Never regresses; margin-throttled; best-effort. */
  private async bumpLastActive(rec: PodRecord, activityMs: number | null): Promise<void> {
    if (activityMs === null || !Number.isFinite(activityMs) || activityMs < 0) return;
    const activeAt = Date.now() - activityMs;
    // Only when meaningfully newer than recorded — avoids a write per tick and never regresses.
    if (activeAt - Date.parse(rec.lastActiveAt) < 30_000) return;
    await this.store
      .update(rec.id, { lastActiveAt: new Date(activeAt).toISOString() })
      .catch(() => undefined);
  }

  /**
   * Prune published base images beyond a retention count (image-manifest spec).
   * NEVER deletes an image that is in `protect` (e.g. the manifest's current) nor
   * one still referenced by a live pod's `imageDigest`; keeps the newest `keepRecent`
   * plus those. Returns the fingerprints it deleted so the caller can drop their
   * manifest rows. No-op if no provider manages a base-image store. Every box prunes its own store by the
   * same rule (multi-box-us D7: each box holds a copy of every promoted image); the result is the union.
   */
  async pruneImages(opts: {
    keepRecent: number;
    protect: string[];
  }): Promise<{ deleted: string[]; kept: string[] }> {
    const provs = new Set([this.provider, ...Object.values(this.config.providers ?? {})]);
    const referenced = new Set(
      (await this.store.list()).map((p) => p.imageDigest).filter((d): d is string => !!d),
    );
    const protect = new Set(opts.protect);
    const deleted = new Set<string>();
    const keep = new Set<string>();
    for (const prov of provs) {
      if (!prov.listBaseImages || !prov.deleteBaseImage) continue;
      const images = (await prov.listBaseImages()).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      const boxKeep = new Set(images.slice(0, Math.max(0, opts.keepRecent)).map((i) => i.fingerprint));
      for (const i of images) {
        if (referenced.has(i.fingerprint) || protect.has(i.fingerprint)) boxKeep.add(i.fingerprint);
      }
      boxKeep.forEach((f) => keep.add(f));
      for (const img of images) {
        if (boxKeep.has(img.fingerprint)) continue;
        try {
          await prov.deleteBaseImage(img.fingerprint);
          deleted.add(img.fingerprint);
        } catch (e) {
          this.log.warn("image_prune_delete_failed", { fingerprint: img.fingerprint, err: e });
        }
      }
    }
    this.log.info("images_pruned", { deleted: deleted.size, kept: keep.size });
    return { deleted: [...deleted], kept: [...keep] };
  }

  /** Activation milestones already recorded (or being recorded) by this process: skips the event read. */
  private readonly milestones = new Set<string>();

  /** Append an activation milestone event at most once per pod (activation funnel). Best-effort. */
  private async recordOnce(rec: PodRecord, type: "app_opened" | "agent_first_message", meta?: Record<string, unknown>): Promise<void> {
    const key = `${rec.id} ${type}`;
    if (this.milestones.has(key)) return;
    this.milestones.add(key);
    const events = await this.store.listEvents(rec.id).catch(() => null);
    if (!events) return void this.milestones.delete(key); // unknown → try again next time, never twice
    if (!events.some((e) => e.type === type)) await this.emit(rec, type, meta);
  }

  /** The owner opened the pod's app from the dashboard (activation funnel). Owner-gated; once per pod. */
  async recordAppOpened(ownerId: string, id: string): Promise<void> {
    await this.recordOnce(await this.owned(ownerId, id), "app_opened");
  }

  /** Record that the pod's agent has logged in (onboarding milestone). Idempotent
   * — set once; a later re-login on the same pod doesn't move the timestamp. The
   * gateway calls this when it observes the authed status frame. */
  async recordAuthed(ownerId: string, id: string): Promise<void> {
    const rec = await this.owned(ownerId, id);
    if (rec.authedAt) return;
    // Login done → the captured sign-in URL is spent; clear it so a stale link
    // never shows.
    await this.store.update(id, { authedAt: new Date().toISOString(), authUrl: null });
  }

  /** Record the Claude sign-in URL captured from the pod terminal during first
   * login (onboarding milestone), so the cockpit's Sign-in step shows it from
   * durable state and survives a refresh. Ignored once the pod is authed (the URL
   * is spent). Idempotent by value. */
  async recordAuthUrl(ownerId: string, id: string, authUrl: string): Promise<void> {
    const rec = await this.owned(ownerId, id);
    if (rec.authedAt || rec.authUrl === authUrl) return;
    await this.store.update(id, { authUrl });
  }

  /** Record the pod's remote-control session deep link (onboarding milestone).
   * Idempotent for a given URL; the gateway calls this when it observes the
   * session URL in a links frame. Powers the durable "Open in Claude app". */
  async recordSessionUrl(ownerId: string, id: string, sessionUrl: string): Promise<void> {
    const rec = await this.owned(ownerId, id);
    // Defensive: an older pod-agent scraped the session URL with a trailing sentence-period glued on
    // (…/session_x.), so the "Open in Claude" link 404s. Strip it here too so EXISTING pods heal on
    // the next reconcile without waiting for an image update (the pod-agent extractLinks fix covers
    // new pods at the source).
    const clean = sessionUrl.replace(/[.,;:!?]+$/, "");
    if (rec.sessionUrl === clean) return;
    await this.store.update(id, { sessionUrl: clean });
  }

  /** Validate launch-time secrets against the env's declared set: reject keys the
   * env doesn't declare (typo/injection guard), trim values and drop blanks. Returns
   * the cleaned values or undefined when empty. Required-ness is enforced in the
   * launch UI (Launch is disabled until required fields are filled), not here — the
   * server still allows launching with a required secret unset so the "run now, add
   * it later" path keeps working. Throws before any provisioning. */
  private validateLaunchSecrets(
    declared: { key: string; required: boolean }[],
    provided: Record<string, string> | undefined,
  ): Record<string, string> | undefined {
    const declaredKeys = new Set(declared.map((d) => d.key));
    const out: Record<string, string> = {};
    for (const [key, value] of Object.entries(provided ?? {})) {
      if (!declaredKeys.has(key)) {
        throw new ControlError(`unknown secret for this environment: ${key}`, "invalid");
      }
      const v = (value ?? "").trim();
      if (v) out[key] = v;
    }
    return Object.keys(out).length ? out : undefined;
  }

  // --- app secrets (opsx pod-secrets) ---

  /** The env's declared secrets crossed with which the owner has set (never the
   * values). Drives the write-only secrets panel. Owner-scoped. */
  async listSecrets(ownerId: string, podId: string): Promise<SecretStatus[]> {
    const rec = await this.owned(ownerId, podId);
    const declared = await this.declaredSecrets(rec.environmentName);
    const setKeys = this.config.secretVault
      ? new Set(await this.config.secretVault.listKeys(podId))
      : new Set<string>();
    const out: SecretStatus[] = declared.map((d) => ({
      key: d.key,
      description: d.description,
      required: d.required,
      set: setKeys.has(d.key),
      url: d.url,
      declared: true,
    }));
    // Surface any set-but-no-longer-declared key so the owner can still clear it —
    // EXCEPT the reserved BYO-repo clone token, which is internal plumbing, not a
    // user-facing app secret.
    const declaredKeys = new Set(declared.map((d) => d.key));
    for (const k of setKeys) {
      if (RESERVED_SECRET_KEYS.has(k)) continue;
      if (!declaredKeys.has(k))
        out.push({ key: k, description: null, required: false, set: true, url: null, declared: false });
    }
    return out;
  }

  /** Set an app secret for a pod (encrypted at rest). Owner-scoped. When the pod
   * is running, the new value is pushed live; otherwise it lands on next wake. */
  async setSecret(ownerId: string, podId: string, key: string, value: string): Promise<void> {
    const rec = await this.owned(ownerId, podId);
    if (!this.config.secretVault) throw new ControlError("secrets are not configured", "invalid");
    if (!/^[A-Z][A-Z0-9_]*$/.test(key)) {
      throw new ControlError(`invalid secret key: ${key}`, "invalid");
    }
    // Reserved namespace: PODWAY_* keys are platform-managed (the reserved agent API keys
    // `PODWAY_AGENT_*`, the `PODWAY_GH_CLONE_TOKEN`). They're hidden from the listing, but the
    // owner could still WRITE one and clobber platform state — reject on the write side too.
    if (/^PODWAY_/.test(key)) {
      throw new ControlError(`'${key}' is a reserved platform secret and cannot be set`, "invalid");
    }
    await this.config.secretVault.set(podId, key, value);
    if (rec.status === "running") {
      await this.pushSecrets(podId);
      // Saving a requested key FULFILS the request: drop it from the pod's queue, so it can't come back
      // if the value is later cleared. Best-effort — the pod already hides a request whose key is set.
      await this.providerFor(rec.provider).removeSecretRequest(podId, key).catch(() => undefined);
    }
  }

  /** Decrypt and return ONE app secret value for the OWNER's cockpit reveal.
   *
   * This is the ONLY path that returns a plaintext secret to a browser, so it is
   * deliberately narrow: owner-scoped (never the admin/support view), one key at a
   * time (never a bulk list), and AUDITED (`secret_revealed`). It exposes nothing
   * new to the owner — they can already read the same value from their pod terminal
   * (`printenv KEY`, `podway secrets get KEY`, `/etc/podway/secrets.env`); it just
   * saves them from copying secrets into a second store to verify one. */
  async revealSecret(ownerId: string, podId: string, key: string): Promise<string> {
    const rec = await this.owned(ownerId, podId);
    if (!this.config.secretVault) throw new ControlError("secrets are not configured", "invalid");
    const value = await this.config.secretVault.retrieve(podId, key);
    if (value === null) throw new ControlError(`secret not set: ${key}`, "not_found");
    await this.emit(rec, "secret_revealed", { key });
    return value;
  }

  /** Reveal ALL currently-set app secrets as a KEY→value map, for a bulk `.env` export. Includes
   * declared + arbitrary added vars but NOT reserved internal keys (same filter as listSecrets).
   * Emits ONE `secrets_exported` audit event rather than N reveals. Owner-scoped. */
  async revealAllSecrets(ownerId: string, podId: string): Promise<Record<string, string>> {
    const rec = await this.owned(ownerId, podId);
    if (!this.config.secretVault) throw new ControlError("secrets are not configured", "invalid");
    const out: Record<string, string> = {};
    for (const s of await this.listSecrets(ownerId, podId)) {
      if (!s.set) continue;
      const value = await this.config.secretVault.retrieve(podId, s.key);
      if (value !== null) out[s.key] = value;
    }
    await this.emit(rec, "secrets_exported", { count: Object.keys(out).length });
    return out;
  }

  /** Clear an app secret. Owner-scoped. Pushes the remaining set live if running. */
  async clearSecret(ownerId: string, podId: string, key: string): Promise<void> {
    const rec = await this.owned(ownerId, podId);
    if (!this.config.secretVault) return;
    await this.config.secretVault.clear(podId, key);
    if (rec.status === "running") await this.pushSecrets(podId);
  }

  /** Whether an env declares any secrets — drives whether the UI offers a
   * secrets panel for pods of that env. */
  async environmentDeclaresSecrets(environmentName: string): Promise<boolean> {
    return (await this.declaredSecrets(environmentName)).length > 0;
  }

  /** Resolve an env's declared secrets; empty when the env is unknown/invalid. */
  private async declaredSecrets(
    environmentName: string,
  ): Promise<{ key: string; description: string | null; required: boolean; url: string | null }[]> {
    if (!isSafeName(environmentName)) return [];
    try {
      const resolved = await resolveWithConfig(path.join(this.config.environmentsRoot, environmentName));
      return resolved.secrets;
    } catch {
      return [];
    }
  }

  /** Push the pod's current secret set to the running pod as env vars (system op).
   * Best-effort: a failure leaves the DB as source of truth for the next wake. */
  /** Per-pod throttle for the secrets-file check — one cheap exec, not one per reconcile tick. */
  private readonly secretsCheckedAt = new Map<string, number>();
  private warnedNoVault = false;

  /**
   * Ensure the pod's `/etc/podway/secrets.env` actually exists, and restore it from the vault when
   * it does not.
   *
   * The vault is the source of truth and the in-pod file is a MATERIALISATION of it, so the only
   * honest question is "is the file there?". The previous design asked "did the status just
   * change?" — a proxy that silently stopped matching the moment a recreate left the pod in the
   * same status it started in.
   */
  private async reinjectSecretsIfMissing(
    rec: PodRecord,
    prov: SandboxProvider,
  ): Promise<void> {
    if (rec.status !== "running") return;
    if (!this.config.secretVault) {
      // A repair that cannot run must SAY it cannot run. This exact branch returned silently on
      // every reconcile sweep because the gateway — where the sweep lives — was never given a
      // vault, so the fix shipped, was correct, and did nothing at all. Once per process is
      // enough: it is a deployment fault, not a per-pod one.
      if (!this.warnedNoVault) {
        this.warnedNoVault = true;
        this.log.error("secrets_selfheal_disabled_no_vault", {
          note: "reconcile cannot restore pod secrets — this process has no secretVault configured",
        });
      }
      return;
    }
    const CHECK_EVERY_MS = 10 * 60_000;
    const last = this.secretsCheckedAt.get(rec.id) ?? 0;
    if (Date.now() - last < CHECK_EVERY_MS) return;
    this.secretsCheckedAt.set(rec.id, Date.now());

    const keys = await this.config.secretVault.listKeys(rec.id).catch(() => [] as string[]);
    if (keys.length === 0) return; // nothing to restore; no exec for this pod at all

    const probe = await prov
      .exec(rec.id, ["test", "-s", "/etc/podway/secrets.env"])
      .catch(() => null);
    if (!probe) return; // couldn't ask — say nothing rather than guess
    if (probe.exitCode === 0) {
      // Present — but a pod whose file survived every boot since the key list shipped (#350) never got
      // a push, so it has no `secrets-keys`, and its NEXT update-recreate would hand boot scripts an
      // empty env without `podway secrets env` knowing to wait (podway dev, 2026-09-28). Backfill once.
      const keysProbe = await prov
        .exec(rec.id, ["test", "-s", "/home/dev/.podway/secrets-keys"])
        .catch(() => null);
      if (keysProbe && keysProbe.exitCode !== 0) {
        this.log.info("secrets_keys_backfilled", { podId: rec.id, keys: keys.length });
        await this.pushSecrets(rec.id);
      }
      return;
    }

    this.log.error("secrets_file_missing_restoring", { podId: rec.id, keys: keys.length });
    await this.pushSecrets(rec.id);
    await this.emit(rec, "secrets_restored", { keys: keys.length }).catch(() => undefined);
  }

  /**
   * Run a best-effort REPAIR and swallow its failure — but never silently.
   *
   * Swallowing is usually right on these paths: one pod's failure must not stall a fleet sweep, and
   * a failed repair must not break the user action that triggered it. What is NOT right is the
   * failure vanishing. Three separate outages on 2026-09-07 were invisible for exactly this reason
   * — approval email that never sent, a pod running with no secrets, and the re-push that was
   * supposed to fix it — each behind a bare `.catch(() => undefined)`.
   *
   * So: same control flow, but the failure reaches the log with the pod it belongs to.
   */
  private async bestEffort(what: string, podId: string, run: () => Promise<unknown>): Promise<void> {
    try {
      await run();
    } catch (e) {
      const error = (e as Error)?.message ?? String(e);
      this.log.warn("best_effort_failed", { what, podId, error });
      // ...and PAGE for the repairs whose silent failure actually costs the owner something (his
      // call, 2026-09-07: "a log line nobody reads is not a fix"). Deliberately NOT every
      // best-effort call — only the ones that leave a pod stuck in a state it cannot leave. Paging
      // on self-correcting failures would train him to ignore the channel.
      if (ALERTING_REPAIRS.has(what)) {
        const rec = await this.store.get(podId).catch(() => null);
        if (rec) {
          this.config.onIncident?.({ podId, ownerId: rec.ownerId, title: `repair failed: ${what} — ${error}` });
        }
      }
    }
  }

  private async pushSecrets(podId: string): Promise<void> {
    if (!this.config.secretVault) return;
    const secrets = await this.config.secretVault.retrieveAll(podId);
    try {
      const prov = await this.providerOf(podId);
      await prov.injectSecrets(podId, secrets);
      // The key NAMES (never values) on the PERSISTENT home volume: after an update-recreate wipes
      // /etc/podway/secrets.env, `podway secrets env` sees secrets are expected and WAITS for this push
      // instead of handing boot-time scripts an empty environment (makore.app prod, 2026-09-25).
      const names = Object.keys(secrets).filter((k) => /^[A-Z][A-Z0-9_]*$/.test(k));
      await prov
        .exec(podId, [
          "bash",
          "-c",
          names.length
            ? `mkdir -p /home/dev/.podway && printf '%s\\n' ${names.join(" ")} > /home/dev/.podway/secrets-keys && chown dev:dev /home/dev/.podway/secrets-keys 2>/dev/null; true`
            : "rm -f /home/dev/.podway/secrets-keys",
        ])
        .catch(() => undefined);
    } catch (e) {
      // Log AND RETHROW. A second swallow beneath the reporting layer defeats it entirely: every
      // caller believed the push had succeeded — including the self-heal, whose whole job is to
      // notice that it had not — so the alert could never fire. The CALLER decides what a failure
      // means; this only reports it.
      this.log.warn("secret_inject_failed", { podId, error: (e as Error).message });
      throw e;
    }
  }

  /** Refresh a record's status from provider truth (system op, not owner-scoped). */
  async reconcile(id: string): Promise<PodRecord> {
    let record = await this.store.get(id);
    if (!record) throw new ControlError(`pod ${id} not found`, "not_found");
    // "provisioning" is the provisioner worker's to own — its machine may not
    // exist yet, and the worker is the authority that flips it to running or
    // error. Never let a reconcile (e.g. from listPods) clobber it.
    if (record.status === "provisioning") return record;
    // A pod being deleted is destroy()'s to own: its teardown force-stops the VM, and a reconcile
    // reading that as "suspended" (or worse, "crashed" → restart) resurrected a deleted pod.
    if (record.status === "destroying") return record;
    // Podway removed this suspended pod's machine (or is building it again): the provider answers "gone",
    // which is true of the machine and false of the pod.
    if (record.machineDroppedAt && (record.status === "suspended" || record.updatingSince)) return record;
    const prov = this.providerFor(record.provider);
    const info = await prov.getPod(id);
    const status = await this.liveStatus(id, info.status, prov);
    await this.watchUnresponsive(record, info.status, status).catch(() => undefined);
    if (status === "running") await this.watchUsage(record, prov).catch(() => undefined);
    else this.usageWatch.forget(id);
    // Backfill the authoritative machine identity for LEGACY rows created before
    // these columns existed (both null on pods predating them). machineId powers
    // duplicate-prevention on re-provision; imageDigest powers update-detection —
    // without it a legacy pod can never be offered an update. Fill only when null
    // so we never fight updatePodImage or the provisioner, which own these for
    // managed pods. Cheap: the provider read already happened above.
    const backfill: { machineId?: string; imageDigest?: string } = {};
    if (!record.machineId && info.machineId) backfill.machineId = info.machineId;
    if (!record.imageDigest && info.imageDigest) backfill.imageDigest = info.imageDigest;
    if (backfill.machineId || backfill.imageDigest) {
      record = await this.store.update(id, backfill);
    }
    // Capture/refresh the remote-control session URL server-side. The gateway only
    // sees it when a client is proxying the pod, but the boot greeter enables RC
    // with no client watching — so without this the "Open in Claude app" link never
    // lands. We must also REFRESH it, not just fill it once: every cold boot mints a
    // NEW bridge session, so a pod that restarts (wake, or an in-place image update)
    // would otherwise serve a DEAD link forever. Verified live 2026-07-17: an image
    // update changed session_013kWzFQ… → session_01GXQRNG….
    if (status === "running") {
      // Clean a trailing sentence-period an older pod-agent glued onto the scraped URL (…/session_x.
      // → 404). Done at the SOURCE so the guard below re-records a clean URL over an existing dotted
      // one — otherwise dotted==dotted short-circuits and the bad link never heals.
      const url = (await prov.agentSessionUrl(id).catch(() => null))?.replace(/[.,;:!?]+$/, "") ?? null;
      if (url && url !== record.sessionUrl) {
        await this.recordSessionUrl(record.ownerId, id, url).catch(() => undefined);
        record = { ...record, sessionUrl: url };
      }
      // Onboarding state (sign-in URL, and the transition to authed) normally reaches the DB via
      // the pod-agent PUSHING it over the control link to the gateway. A self-host (no gateway) has
      // no push, so PULL it from /healthz here. Idempotent, so in cloud this is harmless
      // belt-and-suspenders (recordAuthed/recordAuthUrl no-op once set).
      const health = await prov.podHealth(id).catch(() => null);
      // Onboarding follows the pod's LISTED primary (agents[0]), not the pod-side window order: after a
      // set-up switch to Codex the pod still runs its unsigned Claude first (switchAgent).
      const agent = health?.agents?.find((a) => a.id === record?.agents?.[0]) ?? health?.agents?.[0];
      // Persist the Claude login's hard expiry for the reminder sweep (login-expiry-reminders): the
      // sweep reads the DB hourly instead of probing every pod. Written only when it changed.
      const claude = health?.agents?.find((a) => a.id === "claude-code");
      const exp = claude?.expiresAt ? new Date(claude.expiresAt).toISOString() : null;
      // Sub-hour moves are the CLI rewriting the same login (sub-second jitter) — not a new login.
      const prevExp = record.claudeLoginExpiresAt ?? null;
      const moved = exp === null || prevExp === null ? exp !== prevExp : Math.abs(Date.parse(exp) - Date.parse(prevExp)) > 3_600_000;
      if (claude && moved) {
        await this.store.update(id, { claudeLoginExpiresAt: exp }).catch(() => undefined);
        record = { ...record, claudeLoginExpiresAt: exp };
        // Renewed (moved forward): retract any reminder the pod got for the old login.
        if (prevExp && exp && Date.parse(exp) > Date.parse(prevExp))
          await this.config.onClaudeRenewed?.(record, prevExp, exp).catch(() => undefined);
      }
      const st = claude?.authState;
      if (st?.state === "needs-login" && (st.reason === "expired" || st.reason === "rejected") && exp && Date.parse(exp) > Date.now()) {
        await this.config.onClaudeSignedOut?.(record).catch(() => undefined);
      }
      // RECONNECT: the row thinks the pod is authed (authedAt/sessionUrl set from a PRIOR login), but
      // the live agent is unauthed again with a fresh sign-in URL (or reports expired/needs-reauth) —
      // its login was wiped/expired. Reset the stale authed markers + dead session URL and capture the
      // new authUrl, so the sign-in wizard surfaces it. Without this, EVERY reconnect of a pod that was
      // ever signed in hangs on "Getting the sign-in link…" while the URL sits unread (owner, makore.app
      // dev, 2026-08-26) — the onboarding pull below is gated on !authedAt && !sessionUrl and never runs.
      const reconnecting =
        record.authedAt != null &&
        agent != null &&
        !agent.authed &&
        (agent.authUrl != null || agent.loginExpired === true || agent.needsReauth === true);
      if (reconnecting) {
        await this.store
          .update(id, { authedAt: null, sessionUrl: null, authUrl: agent!.authUrl ?? null })
          .catch(() => undefined);
        record = { ...record, authedAt: null, sessionUrl: null, authUrl: agent!.authUrl ?? null };
      } else if (!record.sessionUrl) {
        if (agent?.authed && !record.authedAt) {
          await this.recordAuthed(record.ownerId, id).catch(() => undefined);
          record = { ...record, authedAt: new Date().toISOString(), authUrl: null };
        } else if (!record.authedAt && agent?.authUrl && agent.authUrl !== record.authUrl) {
          await this.recordAuthUrl(record.ownerId, id, agent.authUrl).catch(() => undefined);
          record = { ...record, authUrl: agent.authUrl };
        } else if (record.authUrl && agent?.connected === false && !agent.authUrl) {
          // Its login stopped (idle) or is only starting: the stored link is dead, and Connect must not show it.
          await this.store.update(id, { authUrl: null }).catch(() => undefined);
          record = { ...record, authUrl: null };
        }
      }
    }
    // Ingest the pod's self-repairs into the event log. The watchdog logs to the
    // pod's journal, which only an operator with box access can read — the OWNER
    // needs "Claude restarted twice while I was away" in their timeline.
    //
    // Deduped against the log ITSELF (emit only repairs newer than the newest
    // recorded one) rather than a new column: no migration, and the log is already
    // the thing we would compare against. Consequence, accepted: repairs surface
    // when something reconciles the pod (cockpit load, dashboard, admin) rather
    // than the instant they happen — the pod's live state always shows them
    // immediately via /healthz.
    if (status === "running") {
      await this.bestEffort("ingest_repairs", record.id, () => this.ingestRepairs(record, prov));
      await this.exchangeFetchMemory(record, prov).catch(() => undefined);
      await this.exchangeSecretPushes(record, prov).catch(() => undefined);
      await this.exchangeMessages(record, prov).catch(() => undefined);
      await this.exchangeChat(record, prov).catch((e) => this.log.warn("chat_exchange_failed", { podId: record.id, err: (e as Error).message }));
      await this.collectReports(record, prov).catch(() => undefined);
      // Auto-sync the config layer if the env drifted from what this pod last received — the
      // reconcile hook that replaces the manual "Sync config" button (best-effort; see the method).
      await this.bestEffort("reconcile_config_drift", record.id, () => this.reconcileConfigDrift(record, prov));
      // SELF-HEAL the in-pod secrets file. This used to hang off `status !== record.status`, i.e.
      // only on a status TRANSITION — but an image update takes a pod running → running, so the
      // condition was false exactly when the file had just been destroyed by the recreate. The pod
      // then ran indefinitely with no secrets and nothing noticed (owner report, 2026-09-07).
      //
      // Checking the FILE instead of inferring from status is the whole point: it is true or false,
      // where a status transition was only ever a guess about it. Throttled, and skipped entirely
      // for pods with no secrets, so it costs nothing on the common path.
      await this.bestEffort("reinject_secrets", record.id, () => this.reinjectSecretsIfMissing(record, prov));
    }

    // Our own update/resize stops and starts the machine. Reporting that as "suspended" / "back online"
    // made the timeline lie (twice, from concurrent reconciles, 2026-11-04); the operation owns the
    // status until it finishes (honest-pod-progress).
    if (status !== record.status && record.updatingSince) return record;
    if (status !== record.status) {
      // Re-read before writing: `record` is seconds old (the provider + agent calls above), and a Delete
      // that landed meanwhile must win. The QA "Delete does not delete" (2026-11-23): a reconcile that read
      // "waking" saw destroy's force-stopped VM and wrote "suspended" over "destroying".
      // ponytail: read-then-write, not a CAS; the window is now one round-trip instead of seconds.
      const current = await this.store.get(id);
      if (!current || current.status === "destroying") return current ?? record;
      // On a real TRANSITION (wake/boot) push unconditionally: a secret set while the pod slept has
      // never reached it, so the file can exist and still be stale — a existence check would miss
      // that. This is kept ALONGSIDE the self-heal above, not replaced by it; deleting it broke
      // "re-injects on wake for a pod whose secret was set while asleep", which was right to fail.
      if (status === "running" && this.config.secretVault) {
        const keys = await this.config.secretVault.listKeys(id).catch(() => [] as string[]);
        if (keys.length > 0) await this.pushSecrets(id);
      }
      // The out-of-band catcher: Fly restarted/suspended the machine, it crashed,
      // or someone ran `fly` by hand. Without emitting here the timeline lies for
      // every transition we didn't personally cause.
      if (status === "running" || status === "suspended") {
        await this.emit(record, status, { reason: "reconciled", from: record.status });
      }
      const updated = await this.store.update(id, { status });
      // running → stopped that nobody asked for (sleep() writes "suspended" itself, and updates return above):
      // the machine died. The box's OOM killer stopped ogo.co.il prod and the sweep only relabelled it
      // "suspended" — 77 minutes down, no alert (2026-11-15). Start it again and tell the operator.
      if (record.status === "running" && status === "suspended") return this.reviveCrashed(updated, prov);
      return updated;
    }
    return record;
  }

  /** podId → start times of crash restarts in the last hour. In memory: a gateway restart forgets them,
   * which costs at most one extra restart round per pod. */
  private readonly crashRestarts = new Map<string, number[]>();

  /** A pod that stopped on its own: start it again, at most CRASH_RESTARTS_PER_HOUR times an hour (a pod
   * that keeps dying, e.g. on a box out of memory, must not be thrown back at it forever), and alert. */
  private async reviveCrashed(rec: PodRecord, prov: SandboxProvider, now = Date.now()): Promise<PodRecord> {
    const recent = (this.crashRestarts.get(rec.id) ?? []).filter((t) => now - t < 3_600_000);
    const restart = recent.length < CRASH_RESTARTS_PER_HOUR;
    this.log.error("pod_crashed", { podId: rec.id, restart, restartsLastHour: recent.length });
    await this.emit(rec, "pod_crashed", { restarted: restart }).catch(() => undefined);
    let out = rec;
    if (restart) {
      try {
        await prov.wake(rec.id);
        recent.push(now);
        out = await this.store.update(rec.id, { status: "waking" });
      } catch (e) {
        this.log.error("pod_crash_restart_failed", { podId: rec.id, err: (e as Error).message });
      }
    }
    this.crashRestarts.set(rec.id, recent);
    await this.config.onPodCrashed?.(rec, { restarted: out.status === "waking", restartsLastHour: recent.length }).catch(() => undefined);
    return out;
  }

  /** Fly "started" only means the machine is on; hold "waking" until the
   * pod-agent actually accepts a connection, so "running" means connectable. */
  /**
   * A VM that runs while its agent never answers is a FROZEN guest, not a pod "resuming". On 2026-09-29
   * three pods sat on "resuming…" for hours with no error and no alert. After UNRESPONSIVE_MS this
   * records `pod_unresponsive` on the pod's timeline and alerts ops, once per episode; recovery is
   * recorded too. In-memory per process: a gateway restart re-arms it (worst case a late alert).
   */
  private readonly usageWatch = new UsageWatch();
  private async watchUsage(rec: PodRecord, prov: SandboxProvider): Promise<void> {
    if (!prov.usageCounters || !this.config.onPodUsageAlert) return;
    const c = await prov.usageCounters(rec.id);
    if (!c) return;
    for (const alert of this.usageWatch.sample(rec.id, { t: Date.now(), ...c }, POD_TIERS[rec.size].cpus)) {
      this.log.warn("pod_usage_alert", { podId: rec.id, kind: alert.kind, detail: alert.detail });
      await this.emit(rec, "pod_usage_alert", { kind: alert.kind, detail: alert.detail }).catch(() => undefined);
      await this.config.onPodUsageAlert(rec, alert).catch(() => undefined);
    }
  }

  private readonly unresponsiveSince = new Map<string, number>();
  private readonly unresponsiveAlerted = new Set<string>();
  private async watchUnresponsive(rec: PodRecord, vm: PodStatus, live: PodStatus, now = Date.now()): Promise<void> {
    if (vm === "running" && live === "waking") {
      const since = this.unresponsiveSince.get(rec.id) ?? now;
      this.unresponsiveSince.set(rec.id, since);
      const minutes = Math.round((now - since) / 60_000);
      if (now - since < UNRESPONSIVE_MS) return;
      if (!this.unresponsiveAlerted.has(rec.id)) {
        this.unresponsiveAlerted.add(rec.id);
        this.log.error("pod_unresponsive", { podId: rec.id, minutes });
        await this.emit(rec, "pod_unresponsive", { minutes }).catch(() => undefined);
        const autoRestart = !!this.providerFor(rec.provider).forceRestart;
        await this.config.onPodUnresponsive?.(rec, { minutes, recovered: false, autoRestart }).catch(() => undefined);
      }
      await this.recoverFrozen(rec, since, now);
      return;
    }
    const since = this.unresponsiveSince.get(rec.id);
    this.unresponsiveSince.delete(rec.id);
    this.frozenNotRestarted.delete(rec.id);
    this.frozenGivenUp.delete(rec.id);
    if (this.unresponsiveAlerted.delete(rec.id) && live === "running") {
      await this.emit(rec, "pod_responsive_again", {}).catch(() => undefined);
      const minutes = since === undefined ? 0 : Math.round((now - since) / 60_000);
      const autoRestart = !!this.providerFor(rec.provider).forceRestart;
      await this.config.onPodUnresponsive?.(rec, { minutes, recovered: true, autoRestart }).catch(() => undefined);
    }
  }

  /** pod id → when Podway last force-restarted it (frozen-pod recovery). In-memory: a gateway restart re-arms it. */
  private readonly frozenRestartAt = new Map<string, number>();
  private readonly frozenRestarting = new Set<string>();
  /** Pods whose restarts did not help (restartsHelp): left alone until they answer or stop. */
  private readonly frozenGivenUp = new Set<string>();
  /** False once FROZEN_MAX_RESTARTS forced restarts in a row brought no answer. From the event log, so a gateway
   * restart does not start over. 2026-12-25: a user had turned pod-agent off; Podway restarted the pod 71 times. */
  private async restartsHelp(rec: PodRecord): Promise<boolean> {
    const events = await this.store.listEvents(rec.id).catch(() => [] as PodEvent[]);
    let inARow = 0;
    for (const e of events) {
      if (e.type === "pod_auto_restarted") inARow++;
      else if (e.type === "running" || e.type === "pod_responsive_again") inARow = 0;
    }
    return inARow < FROZEN_MAX_RESTARTS;
  }
  /**
   * Frozen 10 min (VM running, agent silent): ONE forced restart, on a healthy box only, inside the global
   * recreate ceiling, at most once per pod per 2 h. Many pods frozen at once means the box itself is sick (an
   * incusd outage) — then nothing is restarted. Still frozen 10 min after the restart → the owner is told
   * (once per 24 h). 2026-12-01: a pod sat frozen on "Resuming…" for an hour until ops restarted it by hand.
   */
  private async recoverFrozen(rec: PodRecord, since: number, now: number): Promise<void> {
    const prov = this.providerFor(rec.provider);
    if (!prov.forceRestart) return; // self-host without restart: report only
    const last = this.frozenRestartAt.get(rec.id);
    if (last !== undefined && last >= since && now - last >= UNRESPONSIVE_MS) await this.tellFrozen(rec);
    if (this.frozenRestarting.has(rec.id)) return;
    if (last !== undefined && now - last < FROZEN_RESTART_EVERY_MS) {
      // Frozen AGAIN within 2 h of the last restart: no second restart, so nobody would hear of it otherwise.
      if (last < since) await this.tellNotRestarted(rec, "it froze again less than 2 h after Podway restarted it");
      return;
    }
    if (this.frozenGivenUp.has(rec.id)) return;
    if (!(await this.restartsHelp(rec))) {
      this.frozenGivenUp.add(rec.id);
      this.log.warn("frozen_restart_given_up", { podId: rec.id });
      await this.tellNotRestarted(rec, `${FROZEN_MAX_RESTARTS} restarts in a row did not help`);
      return;
    }
    // A pod we gave up on says nothing about the box.
    const frozen = [...this.unresponsiveSince].filter(([id, t]) => now - t >= UNRESPONSIVE_MS && !this.frozenGivenUp.has(id)).length;
    if (frozen >= FROZEN_BOX_SUSPECT) {
      this.log.warn("frozen_restart_skipped_box", { podId: rec.id, frozen });
      await this.tellNotRestarted(rec, `${frozen} pods are frozen at once, so the box itself looks sick`);
      return;
    }
    const bad = await this.boxUnhealthy(prov);
    if (bad) {
      this.log.warn("frozen_restart_skipped_box", { podId: rec.id, reason: bad });
      await this.tellNotRestarted(rec, `the box is unhealthy (${bad})`);
      return;
    }
    this.frozenRestarting.add(rec.id);
    // Detached: the gate may queue it behind updates, and reconcile must not wait for that.
    void this.box(rec.provider)
      .gate.run(`frozen-restart:${rec.id}`, async () => {
        this.frozenRestartAt.set(rec.id, Date.now()); // counted even if it fails: never a restart loop
        await prov.forceRestart!(rec.id);
        this.log.warn("pod_auto_restarted", { podId: rec.id });
        await this.emit(rec, "pod_auto_restarted", {}).catch(() => undefined);
        await this.config.onPodFrozen?.(rec, { stage: "restarted" }).catch(() => undefined);
      })
      .catch((e) => this.log.error("pod_auto_restart_failed", { podId: rec.id, err: String(e) }))
      .finally(() => this.frozenRestarting.delete(rec.id));
  }

  /** Pods told "frozen and not restarted" this freeze (cleared when it answers): once per freeze, not per sweep. */
  private readonly frozenNotRestarted = new Set<string>();
  private async tellNotRestarted(rec: PodRecord, reason: string): Promise<void> {
    if (this.frozenNotRestarted.has(rec.id)) return;
    this.frozenNotRestarted.add(rec.id);
    await this.config.onPodFrozen?.(rec, { stage: "not-restarted", reason }).catch(() => undefined);
  }

  /**
   * One ops alert per pod per problem per 24 h (ops-alert-noise, 2026-12-02): true = none went out for
   * `key` in the last 24 h, and this one is now recorded as an `ops_alert` event. Durable, so a gateway
   * restart or a problem that flaps on and off does not page again. Unknown pod / unreadable events → true.
   */
  async opsAlertOnce(podId: string, key: string, now = Date.now()): Promise<boolean> {
    const rec = await this.store.get(podId).catch(() => null);
    if (!rec) return true;
    const events = await this.store.listEvents(podId).catch(() => [] as PodEvent[]);
    if (events.some((e) => e.type === "ops_alert" && e.meta?.key === key && now - Date.parse(e.at) < OPS_ALERT_EVERY_MS)) return false;
    await this.emit(rec, "ops_alert", { key });
    return true;
  }

  /**
   * Custom-domain uptime (domain-uptime.ts): record `uptime_down` / `uptime_up` on the pod's timeline. For a
   * down event, true = no emailed `uptime_down` for this pod in the last 24 h, so the caller emails the owner
   * (recorded as meta.emailed — durable across deploys, like agent_stuck). Unreadable events → false (never
   * risk a repeat email); unknown pod → false.
   */
  async uptimeEvent(podId: string, type: "uptime_down" | "uptime_up", meta: Record<string, unknown>, now = Date.now()): Promise<boolean> {
    const rec = await this.store.get(podId).catch(() => null);
    if (!rec) return false;
    if (type === "uptime_up") return void (await this.emit(rec, type, meta)), false;
    const events = await this.store.listEvents(podId).catch(() => null);
    const email = !!events && !events.some((e) => e.type === "uptime_down" && e.meta?.emailed && now - Date.parse(e.at) < 24 * 3600_000);
    await this.emit(rec, "uptime_down", { ...meta, emailed: email });
    return email;
  }

  private async tellFrozen(rec: PodRecord): Promise<void> {
    const events = await this.store.listEvents(rec.id).catch(() => [] as PodEvent[]);
    if (events.some((x) => x.type === "pod_still_unresponsive" && Date.now() - Date.parse(x.at) < 24 * 3600_000)) return;
    this.log.error("pod_still_unresponsive", { podId: rec.id });
    await this.emit(rec, "pod_still_unresponsive", {});
    await this.config.onPodFrozen?.(rec, { stage: "still-frozen" }).catch(() => undefined);
  }

  private async liveStatus(
    id: string,
    flyStatus: PodStatus,
    prov: SandboxProvider = this.provider,
  ): Promise<PodStatus> {
    if (flyStatus !== "running") return flyStatus;
    return (await prov.agentReady(id)) ? "running" : "waking";
  }

  /** Maintenance wake: wake pods dormant (asleep + untouched) beyond `dormantMs`,
   * so the agent CLI gets a chance to refresh its rotating login before it expires
   * (~30d) and the pod doesn't deep-archive. Capped at `maxPerSweep` to bound cost;
   * waking resets lastActiveAt, so each pod is maintenance-woken at most once per
   * `dormantMs`. always-on pods are already up and are skipped. System op. Best-effort.
   * Disabled unless the gateway passes a positive `dormantMs`. */
  async maintenanceWakePods(dormantMs: number, maxPerSweep = 5, now = Date.now()): Promise<string[]> {
    if (!(dormantMs > 0)) return [];
    const woken: string[] = [];
    for (const r of await this.store.list()) {
      if (woken.length >= maxPerSweep) break;
      if (r.keepAwake) continue;
      if (r.status !== "suspended" || r.updatingSince || r.machineDroppedAt) continue;
      if (now - Date.parse(r.lastActiveAt) < dormantMs) continue;
      try {
        await this.providerFor(r.provider).wake(r.id);
        await this.store.update(r.id, {
          status: "waking",
          lastActiveAt: new Date(now).toISOString(),
        });
        woken.push(r.id);
        this.log.info("maintenance_wake", { podId: r.id });
      } catch {
        /* best-effort — a failed wake is retried next sweep */
      }
    }
    // Claude Code only refreshes lazily on activity, so a bare wake won't renew the
    // login. Once each woken pod is reachable, trigger one trivial CLI call to force
    // the on-demand refresh (verified), then it idle-sleeps normally — M1 captures
    // the rotated token on that sleep. Best-effort, bounded.
    await Promise.all(woken.map((id) => this.forceTokenRefresh(id)));
    return woken;
  }

  /** DISABLED (agent-auth-lifecycle, 2026-08-23) — this was a NO-OP that gave false confidence.
   *
   * The premise ("run a trivial `claude -p` so the CLI refreshes the login before hard-expiry") is
   * WRONG: verified live on podway first10 that a real `claude -p` turn — and the access-token refresh
   * that ran the same day — left `refreshTokenExpiresAt` unmoved. A subscription `/login` has a FIXED
   * ~monthly hard expiry that only a full re-login resets; activity does not extend it. So this sweep
   * could never prevent the lapse it claimed to. Kept as a no-op stub (the gateway still calls it) so
   * nothing reports a near-expiry login as "kept alive". The real answer is the renewal/reminder UX
   * (detect + cockpit/pods-list + batched email) and, for pods that don't need native RC, the ~1-year
   * `claude setup-token` mode. See docs/strategy/agent-auth-lifecycle.md. */
  async refreshRunningIdlePods(_idleMs: number, _maxPerSweep = 5, _now = Date.now()): Promise<string[]> {
    return [];
  }

  /** Wait (bounded) for a woken pod to be reachable, then run one tiny headless
   * agent call so the CLI refreshes its rotating login. Best-effort. */
  private async forceTokenRefresh(id: string, timeoutMs = 90_000): Promise<void> {
    const prov = await this.providerOf(id);
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (await prov.agentReady(id).catch(() => false)) {
        await prov
          .exec(id, ["su", "-", "dev", "-c", "timeout 45 claude -p 'ok' >/dev/null 2>&1 || true"])
          .catch(() => undefined);
        return;
      }
      await new Promise((r) => setTimeout(r, 5_000));
    }
  }

  /** A memorable slug not already used by a pod record. */
  private async uniqueSlug(): Promise<string> {
    for (let i = 0; i < 8; i++) {
      const slug = generateSlug();
      if (!(await this.store.get(slug))) return slug;
    }
    throw new ControlError("could not allocate a unique pod slug", "invalid");
  }

  private async owned(ownerId: string, id: string): Promise<PodRecord> {
    const record = await this.store.get(id);
    // Cross-owner (or missing) is reported as not-found — don't leak existence.
    if (!record || record.ownerId !== ownerId) {
      throw new ControlError(`pod ${id} not found`, "not_found");
    }
    return record;
  }
}

/** Prevent path traversal in environment names. */
function isSafeName(name: string): boolean {
  return /^[a-z0-9]+(-[a-z0-9]+)*$/.test(name);
}

/** User-facing message when a pod's environment no longer exists (renamed or
 * removed). Says what's wrong and what to do — the pod can't be rebuilt from a
 * vanished template, so the only path is to launch a new one. */
export function envMissingMessage(environmentName: string): string {
  return (
    `The environment “${environmentName}” no longer exists — it was renamed or removed, ` +
    `so this pod can’t be rebuilt from it. Nothing you can do here will bring it back; ` +
    `delete this pod and launch a new one from the current catalog.`
  );
}

/** 60 days: an offer's free pod counts as abandoned after this long with no activity. */
export const FREE_POD_IDLE_MS = 60 * 24 * 60 * 60_000;

/** Idle = BOTH signals agree: no client traffic since `lastActiveAt` (terminal/preview) AND no agent turn
 * (`agentIdleMs`, the session-file age). An unknown agent signal (null) never counts as idle — when in
 * doubt, keep the pod running. */
/** The pod's first update hold still in force at `now`, or null. The pod-agent already drops expired
 * and dead-pid holds; the `until` check here covers a cached signal that outlived its hold. */
export function activeUpdateHold(l: Pick<PodLiveSignals, "updateHolds"> | undefined, now: number): UpdateHold | null {
  return l?.updateHolds?.find((h) => Date.parse(h.until) > now) ?? null;
}

export function freePodIdle(lastActiveAt: string, agentIdleMs: number | null, now: number, idleMs: number): boolean {
  if (agentIdleMs == null) return false;
  return now - Date.parse(lastActiveAt) >= idleMs && agentIdleMs >= idleMs;
}
