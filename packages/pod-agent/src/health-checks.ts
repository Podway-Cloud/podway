/**
 * What is wrong with this pod, in the owner's terms.
 *
 * Pure so the RULES can be unit-tested without a live pod — the failure mode that
 * matters here is a check that stays quiet while the pod is broken (a false green
 * is worse than no check at all), and that is exactly what tests can pin.
 *
 * Two deliberate constraints:
 *  - **Green is empty.** No issue is emitted for a passing check; a healthy pod
 *    returns `[]` so surfaces can render nothing rather than a wall of green rows.
 *  - **Severity means treatment**, not drama: `critical` = the pod is unusable or
 *    about to be, `warn` = degraded and worth acting on, `info` = worth knowing in
 *    a report but not worth interrupting anyone.
 */
import { stuckIssueText, type StuckIssue } from "./agent-unstick.js";

export type IssueSeverity = "critical" | "warn" | "info";

export interface PodIssue {
  /** Stable id so surfaces can dedupe/route without matching on prose. */
  id: string;
  severity: IssueSeverity;
  /** One line, phrased as the problem — not the check's name. */
  title: string;
  /** What it means / what to do. */
  detail: string;
  /** Whether a repair exists for it (doctor, or a cockpit action). */
  fixable: boolean;
  /** Set when the issue belongs to one agent, so its card can own it. */
  agent?: string;
  /** Raw evidence for a reader with a terminal (doctor, a bug report): e.g. a crash-looping
   * process's exit code and last log lines, already scrubbed of secrets. Not shown in the cockpit. */
  evidence?: string;
  /** When this problem's episode began (epoch ms) — the agent-job notice is deduped on it. */
  since?: number;
}

export interface HealthInput {
  sessionAlive: boolean;
  agents: {
    id: string;
    window: number | null;
    authed: boolean;
    loginExpired?: boolean;
    needsReauth?: boolean;
    stuckGate?: string;
    /** agent-unstick.ts could not fix it (or it keeps coming back): the owner is emailed by the gateway. */
    stuckAlert?: { issue: StuckIssue; since: number };
    contextReset?: boolean;
    expiresAt?: number | null;
    /** The classifier's verdict (shared/agent-auth). `needs-login` reaches an agent whose credentials
     * file is GONE — the case loginExpired/needsReauth never see (6 pods, 2026-11-05). */
    authState?: { state: string; reason?: string };
    /** false = signed out on a pod that starts agents on Connect: no process or window is expected. */
    connected?: boolean;
    /** …and it was never signed in here: optional, so nothing to report. */
    neverConnected?: boolean;
    /** The window exists but the agent exited to a bare shell (PODWAY-AGENT-EXITED in its pane). */
    exited?: boolean;
  }[];
  /** Where the owner signs an agent in again (the pod's cockpit). Absent → the detail names the tab. */
  cockpitUrl?: string | null;
  /** First-boot setup is over. A never-signed-in agent before that is onboarding, not a problem. */
  onboarded?: boolean;
  /** First-boot setup ended with a failed step (signals.ts setupFailedOnDisk). */
  setupFailed?: "failed" | "app-answers" | null;
  /** Last exit code + log lines of each backed-off `startup:<slug>` target (scrubbed). */
  startupEvidence?: Record<string, { exitCode: number | null; tail: string[] }>;
  /** Root filesystem `/`. totalMb 0 = unknown. */
  rootDisk?: { usedMb: number; totalMb: number };
  /** Agents that did not come back after the last bundle/image switch, even after one restore. */
  postUpdateDown?: string[];
  /** Targets the watchdog stopped trying to repair. */
  repairGaveUp: string[];
  /** For a given `startup:<slug>` target, the working directory its command `cd`s into that no
   * longer EXISTS. Such a command can never succeed, so the generic "we backed off, retry it"
   * advice is actively wrong — retrying cannot recreate a directory. Absent for healthy commands. */
  startupMissingDir?: Record<string, string>;
  /** `startup:<slug>` → when its current failing episode began (epoch ms). Survives the job flapping
   * up for a second; cleared only once it has stayed up 10 minutes. Carried as `issue.since`. */
  startupFailingSince?: Record<string, number>;
  /** Home volume. totalMb 0 = unknown (don't invent a disk problem). */
  disk: { usedMb: number; totalMb: number };
  /** RAM. availableMb from /proc/meminfo MemAvailable. Optional/absent → no memory
   * check (older callers, or unknown) — the OOM detector is the definitive signal;
   * this is only the early warning BEFORE a kill. */
  memory?: { availableMb: number; totalMb: number };
  /** The app port and whether anything listens, or null when not applicable.
   * Kept in the input (doctor and future surfaces may want it) but deliberately
   * NOT turned into an issue — see the note in computeIssues. */
  app: { port: number; listening: boolean } | null;
  /** Only meaningful when this pod declares scheduled jobs. */
  scheduler?: { expected: boolean; alive: boolean };
  /** Codex is on this pod and signed in, but its RC daemon binary is missing —
   * the pod CANNOT start remote control, however many times you ask it to. */
  codexRuntimeMissing?: boolean;
  /** Age (ms) of the oldest failed-job notice not yet typed into the agent's session; null = none. */
  jobAlertHeldMs?: number | null;
  /** A chat job held back (scheduler `jobHeld`): its age and the one-line reason; null = none. */
  jobHeld?: { ms: number; why: string } | null;
}

/** A chat job held this long gets ONE owner-visible line naming the job and what holds it. */
export const JOB_HELD_MS = 60 * 60_000;

/** A failed scheduled job's notice older than this has not reached the agent — say so out of band. */
export const JOB_ALERT_HELD_MS = 30 * 60_000;

/** Below this share of free disk the pod is in trouble; most repairs need space. */
export const DISK_CRITICAL_FREE = 0.05;
export const DISK_WARN_FREE = 0.15;

/** Available-memory shares. Lower than disk because memory is dynamic — a build
 * legitimately runs hot — so we only warn when it is persistently tight, and never
 * call it "critical" on a single sample (the OOM kill is the critical signal). */
export const MEM_CRITICAL_FREE = 0.05;
export const MEM_WARN_FREE = 0.12;

const label = (agent: string): string =>
  agent === "codex" ? "Codex" : agent === "claude-code" ? "Claude" : agent;

export function computeIssues(input: HealthInput): PodIssue[] {
  const issues: PodIssue[] = [];

  if (input.setupFailed) {
    issues.push({
      id: "setup-failed",
      severity: "warn",
      title: "Setup did not finish",
      detail:
        input.setupFailed === "app-answers"
          ? "A setup step failed, but the app answers, so Podway left it running. Its admin account may not be yours: ask your agent to check it, and then to run `touch ~/.podway-setup-done`, which clears this warning."
          : "A setup step failed, also after Podway tried it again. Restart the pod to run setup again.",
      fixable: false,
    });
  }

  // Disk first — it breaks the other repairs, so it must be fixed first and is
  // worth saying first.
  if (input.disk.totalMb > 0) {
    const free = (input.disk.totalMb - input.disk.usedMb) / input.disk.totalMb;
    if (free < DISK_CRITICAL_FREE) {
      issues.push({
        id: "disk-critical",
        severity: "critical",
        title: "This pod is almost out of disk",
        detail:
          "Under 5% free on the pod's home volume. Installs, builds and even repairs will start failing — clear caches or resize the pod.",
        fixable: true,
      });
    } else if (free < DISK_WARN_FREE) {
      issues.push({
        id: "disk-low",
        severity: "warn",
        title: "Disk is running low",
        detail: "Under 15% free on the pod's home volume.",
        fixable: true,
      });
    }
  }

  // Root filesystem — packages, logs and caches live here, not on the home volume; a full `/` breaks
  // apt, the journal and tmp files while the home volume reads fine.
  if (input.rootDisk && input.rootDisk.totalMb > 0) {
    const free = (input.rootDisk.totalMb - input.rootDisk.usedMb) / input.rootDisk.totalMb;
    if (free < DISK_WARN_FREE) {
      issues.push({
        id: "root-disk-low",
        severity: free < DISK_CRITICAL_FREE ? "critical" : "warn",
        title: "The pod's system disk is almost full",
        detail: `Under ${free < DISK_CRITICAL_FREE ? 5 : 15}% free on the system disk (/). Package installs and logs start failing — Repair clears package and log caches.`,
        fixable: true,
      });
    }
  }

  // Memory — the early warning before an OOM kill. Warn only (a build runs hot on
  // purpose); the actual kill is reported separately as a critical incident.
  if (input.memory && input.memory.totalMb > 0) {
    const free = input.memory.availableMb / input.memory.totalMb;
    if (free < MEM_CRITICAL_FREE) {
      issues.push({
        id: "memory-critical",
        severity: "warn",
        title: "This pod is nearly out of memory",
        detail:
          "Under 5% of RAM available. A build or a headless browser can push it over and the kernel will kill a process — consider resizing the pod.",
        fixable: false,
      });
    } else if (free < MEM_WARN_FREE) {
      issues.push({
        id: "memory-low",
        severity: "warn",
        title: "Memory is running low",
        detail: "Under 12% of RAM available; heavy builds may run out.",
        fixable: false,
      });
    }
  }

  if (!input.sessionAlive) {
    issues.push({
      id: "session-dead",
      severity: "critical",
      title: "The pod's terminal session died",
      detail:
        "Nothing is running on this pod. Podway restarts it automatically; if it persists, suspend and resume the pod from the dashboard.",
      fixable: true,
    });
  }

  // A target the watchdog GAVE UP on outranks "not running": it says the pod
  // cannot fix itself, which is the thing the owner must know.
  for (const target of input.repairGaveUp) {
    // `startup:<slug>` = a supervised non-agent process (dev server / `podway startup`
    // command) that kept dying — name it by the owner's own slug, and do NOT tag it as
    // an agent (that would make the cockpit render a phantom agent card).
    const startupSlug = target.startsWith("startup:") ? target.slice("startup:".length) : null;
    const missingDir = input.startupMissingDir?.[target];
    const ev = input.startupEvidence?.[target];
    issues.push({
      id: `repair-gave-up:${target}`,
      severity: "critical",
      title:
        target === "session"
          ? "Podway couldn't restart this pod's session"
          : startupSlug
            ? missingDir
              ? `'${startupSlug}' can't start — its folder is gone`
              : `${startupSlug === "dev-server" ? "The dev server" : `'${startupSlug}'`} keeps failing to start`
            : `Podway couldn't restart ${label(target)}`,
      // Backing off ≠ given up: podway retries on a spaced schedule, and the owner (or `doctor --fix`)
      // can recover it immediately. Point at real actions — NOT "restart the pod" (there is no such
      // button; the cockpit has Suspend/Resume).
      detail: startupSlug
        ? missingDir
          ? // A deleted working directory is not a flake — retrying is futile, so say what is
            // actually wrong and give the two fixes that CAN work.
            `Its folder ${missingDir} no longer exists, so it fails every time it starts — retrying won't help. Recreate that folder, or remove the command with 'podway startup remove ${startupSlug}'.`
          : startupSlug === "dev-server"
            ? "It kept failing, so podway backed off — it retries automatically. Recover it now with 'podway dev restart' (or 'podway doctor --fix')."
            : // An agent-added job (alerts option B): doctor does NOT restart it — a restart of a job that
              // exits at once only produced a fake "fixed". The agent fixes or removes it.
              `It keeps exiting, so podway backed off — it retries about every 10 minutes. Fix it, then 'podway startup restart ${startupSlug}', or remove it with 'podway startup remove ${startupSlug}'.`
        : "It was restarted several times and kept failing, so Podway backed off. Run 'podway doctor --fix', or suspend and resume the pod from the dashboard.",
      // Only the dev server is doctor-fixable (doctor --fix restarts it). An agent job is the agent's to
      // fix; a missing folder is not fixable by a restart; the session case isn't self-fixable from here.
      fixable: startupSlug === "dev-server" && !missingDir,
      ...(target === "session" || startupSlug ? {} : { agent: target }),
      // Retrying again tells nobody WHY it fails; the last exit code and log lines usually do.
      ...(ev ? { evidence: [`exit code: ${ev.exitCode ?? "unknown"}`, ...ev.tail].join("\n") } : {}),
      ...(input.startupFailingSince?.[target] ? { since: input.startupFailingSince[target] } : {}),
    });
  }

  for (const a of input.agents) {
    if (a.neverConnected) continue;
    // An EXPIRED login is invisible otherwise: the agent's window still exists and its credentials
    // file is still there, but its token is dead — it can't run or connect. This is the blind spot
    // that hid a logged-out claude on a prod pod for weeks (2026-08-22). Fires regardless of window.
    if (a.loginExpired) {
      issues.push({
        id: `agent-login-expired:${a.id}`,
        severity: "warn",
        title: `${label(a.id)} sign-in expired`,
        detail: `${label(a.id)}'s login has expired — it can't work or connect until you reconnect it (Control → Reconnect ${label(a.id)}). Other agents and the pod are unaffected.`,
        fixable: false,
        agent: a.id,
      });
    } else if (a.stuckAlert && a.authed) {
      // Only a signed-in agent can be stuck: one that never signed in is waiting for the owner's sign-in.
      // id prefix `agent-stuck:` is what the gateway emails on (once per pod and issue per 24 h).
      issues.push({
        id: `agent-stuck:${a.id}:${a.stuckAlert.issue}`,
        severity: "warn",
        ...stuckIssueText(a.stuckAlert.issue, label(a.id)),
        fixable: false,
        agent: a.id,
        since: a.stuckAlert.since,
      });
    } else if (a.stuckGate) {
      // The menu watchdog found the agent stuck at a gate it can't safely auto-answer (an owner
      // decision, or one that survived the drive cap) — surface it instead of a silent hang (3b).
      issues.push({
        id: `agent-menu-stuck:${a.id}`,
        severity: "warn",
        title: `${label(a.id)} is waiting on you`,
        detail: `${label(a.id)} is stopped at ${a.stuckGate} in its terminal and can't continue until you answer it (open the terminal tab).`,
        fixable: false,
        agent: a.id,
      });
    } else if (a.contextReset) {
      // The context-overflow guard recovered the agent but had to start a FRESH conversation (the
      // session couldn't be trimmed back under the limit). Surface it so the owner knows the earlier
      // history is gone — informational, not an action, so "info" severity (agent-context-overflow-guard).
      issues.push({
        id: `agent-context-reset:${a.id}`,
        severity: "info",
        title: `${label(a.id)} conversation was reset`,
        detail: `${label(a.id)} ran out of room and couldn't be trimmed back, so Podway started it on a fresh conversation to get it working again. Earlier history is gone; the work in your repo is untouched.`,
        fixable: false,
        agent: a.id,
      });
    } else if (a.expiresAt != null && a.expiresAt > Date.now() && a.expiresAt - Date.now() < 5 * 24 * 60 * 60 * 1000) {
      // The login is within 5 days of its HARD expiry while the pod is RUNNING — which means the
      // auto-refresh keepalive is NOT keeping it fresh (a used/refreshed login stays weeks out). This
      // is the keepalive-FAILURE fault (velsa's #1): surface only when it's failing, never a routine
      // countdown nudge. Reconnecting now (or letting the agent do real work) refreshes it.
      const days = Math.max(1, Math.round((a.expiresAt - Date.now()) / (24 * 60 * 60 * 1000)));
      issues.push({
        id: `agent-login-expiring:${a.id}`,
        severity: "warn",
        title: `${label(a.id)} login expiring soon`,
        detail: `${label(a.id)}'s login expires in ~${days} day${days === 1 ? "" : "s"}. A subscription login lasts about a month, and only reconnecting resets the clock — keeping the pod running can't extend it. Reconnect ${label(a.id)} in the Control tab before it lapses to avoid an interruption.`,
        fixable: false,
        agent: a.id,
      });
    } else if (a.needsReauth) {
      // A LIVE auth failure the credential-file expiry misses (a mid-session refresh failure while
      // the stored expiry is still in the future) — detected from the terminal, 2026-08-23. Distinct
      // from loginExpired so a still-valid-file logout is caught instead of the pod reporting healthy.
      issues.push({
        id: `agent-needs-reauth:${a.id}`,
        severity: "warn",
        title: `${label(a.id)} signed out`,
        detail: `${label(a.id)} was signed out mid-session and needs to sign in again (Control → Reconnect ${label(a.id)}, or run /login in the terminal). Podway restores remote control automatically once you're back in.`,
        fixable: false,
        agent: a.id,
      });
    } else if (a.authState?.state === "needs-login" && (a.authState.reason !== "never" || input.onboarded)) {
      // No credentials file at all (or a login that exited): loginExpired/needsReauth need a file to
      // see, so a pod whose sign-in was wiped said nothing (6 pods, 2026-11-05). Codex included.
      const where = input.cockpitUrl ? ` Sign in again here: ${input.cockpitUrl}` : ` Sign in again from the Control tab.`;
      issues.push({
        id: `agent-needs-signin:${a.id}`,
        severity: "warn",
        title: `${label(a.id)} needs you to sign in`,
        detail: `${label(a.id)} is not signed in, so it can't work or connect.${where}`,
        fixable: false,
        agent: a.id,
      });
    }
    if (a.connected === false) continue; // no agent process is expected until the owner connects it
    if (a.window !== null) {
      // The window is there but the agent exited to a bare shell — what doctor saw and /healthz did not
      // (technical-chinchilla, 2026-11-05). Same id as doctor's, so doctor's --fix result replaces it.
      if (a.exited && !input.repairGaveUp.includes(a.id)) {
        issues.push({
          id: `agent-dead:${a.id}`,
          severity: "warn",
          title: `${label(a.id)} stopped running`,
          detail: `${label(a.id)}'s window is a plain shell now, so anything typed to it goes nowhere. Use Repair to restart it.`,
          fixable: true,
          agent: a.id,
        });
      }
      continue;
    }
    if (input.repairGaveUp.includes(a.id)) continue; // already reported, louder
    issues.push({
      id: `agent-not-running:${a.id}`,
      severity: "warn",
      title: `${label(a.id)} isn't running`,
      detail: "Its terminal window is gone. Podway is restarting it.",
      fixable: true,
      agent: a.id,
    });
  }

  for (const id of input.postUpdateDown ?? []) {
    issues.push({
      id: `post-update-down:${id}`,
      severity: "warn",
      title: `${label(id)} didn't come back after the update`,
      detail: `Five minutes after the last update ${label(id)} was still not running or not reachable, and one automatic restore did not help. Use Repair, or open the terminal.`,
      fixable: true,
      agent: id,
    });
  }

  if (input.codexRuntimeMissing) {
    issues.push({
      id: "codex-runtime-missing",
      severity: "warn",
      title: "Codex remote control can’t start on this pod",
      detail:
        "The Codex build that pairing needs (~/.codex/packages/standalone) is missing and Podway could not copy it in. Update this pod (Settings → Update) to install it.",
      fixable: false,
      agent: "codex",
    });
  }

  if (input.scheduler?.expected && !input.scheduler.alive) {
    issues.push({
      id: "scheduler-dead",
      severity: "warn",
      title: "Scheduled jobs aren't running",
      detail: "This pod has jobs configured, but the scheduler isn't alive to run them.",
      fixable: true,
    });
  }

  // The scheduler types a failed job's notice only when the agent can take a turn. A question box left
  // open overnight held a time-critical alert 12 h with nobody told (crypto sail club, 2026-11-30).
  if ((input.jobAlertHeldMs ?? 0) > JOB_ALERT_HELD_MS) {
    const min = Math.round(input.jobAlertHeldMs! / 60_000);
    const ago = min < 90 ? `${min} min` : `${Math.round(min / 60)} h`;
    issues.push({
      id: "job-alert-held",
      severity: "warn",
      title: "A failed scheduled job hasn't reached the agent",
      detail: `A scheduled script failed ${ago} ago and the agent hasn't seen it: it is busy, or stopped at a question waiting for your answer. Open the terminal tab; \`podway schedule list\` shows the failure.`,
      fixable: false,
    });
  }

  // A chat job waits (by design) while Claude is at a question — but the owner must learn WHICH job and
  // WHY, not just "jobs overdue" to ops (podway ops morning brief, 3 h behind an AskUserQuestion, 2026-12-02).
  if (input.jobHeld && input.jobHeld.ms > JOB_HELD_MS) {
    const h = Math.round(input.jobHeld.ms / 3_600_000);
    issues.push({
      id: "job-held",
      severity: "warn",
      title: input.jobHeld.why,
      detail: `${input.jobHeld.why} — held ${h} h. It runs as soon as Claude can take a turn; answer it in the terminal tab.`,
      fixable: false,
    });
  }

  // NOTE: "nothing is serving the preview" is deliberately NOT an issue. The
  // preview card states it inline, immediately above, and reporting it here too
  // put the same sentence twice on one page (owner, 2026-07-29). A health report
  // that repeats what the page already says trains people to skim it.

  return issues;
}

/** The worst severity present, or null when the pod is healthy. */
export function worstSeverity(issues: PodIssue[]): IssueSeverity | null {
  if (issues.some((i) => i.severity === "critical")) return "critical";
  if (issues.some((i) => i.severity === "warn")) return "warn";
  if (issues.some((i) => i.severity === "info")) return "info";
  return null;
}
