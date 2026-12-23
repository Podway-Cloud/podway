/**
 * The SHARED pod visual-state derivation — one source of truth for the dashboard card AND the pod
 * page, so a pod reads the same (status word, dot colour, agent activity) in both places. Pure
 * functions over lifecycle status + live signals; no React, no JSX, so it's trivially testable.
 */

import type { AgentAuthState } from "@podway/shared";

type LiveAgentAuth = { id?: string; authed: boolean; expiresAt?: number | null; loginExpired?: boolean; needsReauth?: boolean; authState?: AgentAuthState };

/** A Claude nobody ever signed in to: its login link ran out unused, which the pod reports as "login-exited" like
 * an ended login. A Claude that WAS signed in still has its login's expiry date. Without this, every pod whose owner
 * skipped Claude said "Claude signed out. This happens about once a month" (45 of 45 checked, 2026-12-23). Codex
 * reports no expiry, so it cannot be told apart and keeps the reconnect wording. */
export function claudeNeverSignedIn(a: LiveAgentAuth): boolean {
  const s = a.authState;
  return a.id === "claude-code" && s?.state === "needs-login" && s.reason === "login-exited" && a.expiresAt == null && !a.needsReauth && !a.loginExpired;
}

/** Needs a NEW login (was signed in; expired, rejected, or its login ended). Reads the ONE classified
 * `authState` (agent-auth-state) so the dashboard and the cockpit can never disagree; the raw fields
 * are only the fallback for a response without it. */
export function agentNeedsReconnect(a: LiveAgentAuth): boolean {
  const s = a.authState;
  return s ? s.state === "needs-login" && s.reason !== "never" && !claudeNeverSignedIn(a) : !!(a.loginExpired || a.needsReauth);
}

/** Needs a FIRST sign-in, a sign-in in progress, or a subscription sign-in (wrong-mode). */
export function agentNeedsSignin(a: LiveAgentAuth): boolean {
  const s = a.authState;
  if (s) return s.state === "login-pending" || s.state === "wrong-mode" || (s.state === "needs-login" && s.reason === "never") || claudeNeverSignedIn(a);
  return !a.authed && !a.loginExpired && !a.needsReauth;
}

/** Signed in (the classified state; raw `authed` only as the fallback). */
export function agentSignedIn(a: LiveAgentAuth): boolean {
  return a.authState ? a.authState.state === "signed-in" : a.authed && !a.loginExpired && !a.needsReauth;
}

/** Live signals for one pod, serialized from control-plane PodLiveSignals. All fields degrade to
 * null/absent when the pod didn't answer or runs an older image — callers then render from lifecycle
 * status alone and CLAIM nothing live. */
export interface PodCardLive {
  /** Server lifecycle status at poll time — keeps status current between full reloads. */
  status?: string;
  updating?: boolean;
  /** Secrets the pod is waiting on from the owner. null/undefined = unknown (unreachable pod or an
   * older agent) and must NOT be read as "none pending". */
  secretRequests?: number | null;
  agentStatus: string | null;
  /** Codex activity (`busy` | `idle` | null) from its rollout-log mtime. */
  codexStatus?: string | null;
  agentWaitingFor: string | null;
  /** Background tasks of an IDLE Claude (a server it started, …). 0/undefined = none or an older pod. */
  agentBackgroundTasks?: number;
  /** Memory-pressure (kernel PSI "some" avg10, %): sustained high = the pod is thrashing into swap.
   * Drives the "under memory pressure — size up" badge. Undefined/0 on pre-pressure agents. */
  memPressurePct?: number;
  /** The env's own current first-boot deploy milestone (add-deploy-progress), while its `setup`
   * runs — e.g. "Pulling baserow…". Null once setup is done or on an older image. Onboarding-only
   * signal (the dashboard card doesn't render it), carried through here so the cockpit's
   * narrowed `PodCardLive` doesn't silently drop it. */
  setupProgress?: string | null;
  /** The agent's true idle duration in ms (session-file mtime) — the accurate basis for the
   * idle-update dwell + label; null when the pod doesn't report it. */
  agentIdleMs?: number | null;
  agents: { id: string; authed: boolean; loginExpired?: boolean; needsReauth?: boolean; expiresAt?: number | null; authState?: AgentAuthState; plan?: string | null; connected?: boolean }[];
  appListening: boolean | null;
  criticalIssue: { title: string; detail: string } | null;
  unreachable: boolean;
  /** Active update holds (a running job); absent on older images. Drives the Update confirm's warning. */
  updateHolds?: { reason: string; since: string; until: string }[];
}

/** One visual state for the spine + pill, derived from lifecycle + live signals. */
export function deriveState(
  status: string,
  updating: boolean,
  live: PodCardLive | null | undefined,
  hasClaude: boolean,
  opts?: { starting?: boolean } | null,
  /** A cloud APP pod (app-first): its app runs without an agent, so a Claude that never signed in is an
   * optional extra there, not a setup step. */
  app = false,
): {
  spine: string;
  chip: { label: string; className: string; dot: string; pulse?: boolean } | null; // null → lifecycle badge
  activity: { text: string; dot: string } | null; // the agent line, in words
  ribbon: string | null;
  /** How alarming the ribbon is: "info" (a normal next step), "warn" (needs the owner soon), "bad". */
  ribbonTone?: "info" | "warn" | "bad";
} {
  const NEED = { chip: "border-warning/45 bg-warning/10 text-warning", dot: "bg-warning" };
  const SETUP = { chip: "border-primary/40 bg-primary/10 text-primary", dot: "bg-primary" };
  const WORK = { chip: "border-success/40 bg-success/10 text-success", dot: "bg-success" };
  const WAIT = { chip: "border-sky-400/35 bg-sky-400/10 text-sky-400", dot: "bg-sky-400" };
  const IDLE = { chip: "border-border bg-white/[0.04] text-muted-foreground", dot: "bg-muted-foreground/70" };
  const BAD = { chip: "border-destructive/40 bg-destructive/10 text-destructive", dot: "bg-destructive" };
  if (status === "running" && !updating && live) {
    if (live.unreachable)
      return {
        spine: "bg-destructive",
        chip: { label: "Unreachable", className: BAD.chip, dot: BAD.dot },
        activity: null,
        ribbon: "The pod isn't answering — it reports as running but its agent can't be reached",
      };
    // A sign-in/reconnect/restart in progress (the agent row shows Sign in · Start · Connect): one calm
    // "Starting" instead of a stale "Needs you" while the steps run (owner, 2026-11-12).
    if (opts?.starting)
      return { spine: "bg-primary", chip: { label: "Starting", className: SETUP.chip, dot: SETUP.dot, pulse: true }, activity: { text: "starting", dot: SETUP.dot }, ribbon: null };
    // An EXPIRED agent login outranks activity: a logged-out agent reads as "idle" from its status
    // signal, so without this the card would call a signed-out pod fine. Show it as a "needs you"
    // state (amber, pulsing) so it's visible from the dashboard, not just deep in the cockpit.
    // A sign-out is normal (Claude logins last about a month), so it is amber with a calm reason, not
    // red. A reconnect IN PROGRESS reads as login-pending, i.e. like a first sign-in — but an agent
    // that was ever signed in still has its login's expiry date, a new one has none (owner, 2026-10-27).
    // Signed in, but with a login that cannot run remote control (a setup-token: authState "wrong-mode").
    // It works; it is not signed out. Its expiresAt put it in the "signed out, once a month" branch below
    // (test:2, 2026-11-05).
    const wrongMode = live.agents?.find((a) => a.authState?.state === "wrong-mode");
    if (wrongMode) {
      const who = wrongMode.id === "codex" ? "Codex" : "Claude";
      return {
        spine: "bg-warning",
        chip: { label: "Needs you", className: NEED.chip, dot: NEED.dot, pulse: true },
        activity: { text: `${who} — no remote control with this login`, dot: NEED.dot },
        ribbon: `${who}'s login can't use remote control. Sign in again to use it from the ${who} app.`,
        ribbonTone: "warn",
      };
    }
    const expiredAgent =
      live.agents?.find(agentNeedsReconnect) ?? live.agents?.find((a) => agentNeedsSignin(a) && a.expiresAt != null);
    if (expiredAgent) {
      const who = expiredAgent.id === "codex" ? "Codex" : "Claude";
      return {
        spine: "bg-warning",
        chip: { label: "Signed out", className: NEED.chip, dot: NEED.dot, pulse: true },
        activity: { text: `${who} — reconnect to keep working`, dot: NEED.dot },
        ribbon: `${who} signed out. This happens about once a month.`,
        ribbonTone: "warn",
      };
    }
    // An agent that is simply NOT SIGNED IN (authed:false, and not the expired case above) sits at the
    // /login screen — a "needs sign-in", NOT a command approval. Its `agentWaitingFor:"dialog open"` is
    // the LOGIN dialog; without catching it here it fell through to the generic dialog branch below and
    // mislabeled a signed-out pod as "asking to approve a command" (first10, 2026-08-24).
    const signInAgent = live.agents?.find(agentNeedsSignin);
    // App-first (owner, 2026-11-17): an app pod with Claude not connected reads as its running app.
    const appWithoutClaude = app && signInAgent != null && signInAgent.id !== "codex";
    if (signInAgent && !appWithoutClaude) {
      const who = signInAgent.id === "codex" ? "Codex" : "Claude";
      // The FIRST sign-in is the last setup step of a new pod, not a fault: calm blue, no red.
      return {
        spine: "bg-primary",
        chip: { label: "Setup", className: SETUP.chip, dot: SETUP.dot },
        activity: { text: `${who} — not connected yet`, dot: SETUP.dot },
        ribbon: `Last step: connect your ${who === "Codex" ? "ChatGPT" : "Claude"} account.`,
        ribbonTone: "info",
      };
    }
    // A login nearing its hard expiry (but not yet expired) — a subtle amber ribbon so the pod still
    // shows its real activity, but "reconnect soon" is visible from the dashboard. ~7-day window; the
    // pod-agent's own tiered warning drives the cockpit. See docs/strategy/agent-auth-lifecycle.md.
    const EXPIRING_MS = 7 * 24 * 60 * 60 * 1000;
    const expiring = live.agents?.find(
      (a) => agentSignedIn(a) && a.expiresAt != null && a.expiresAt > Date.now() && a.expiresAt - Date.now() < EXPIRING_MS,
    );
    // Under a day it is urgent: say the hours and "now" (login-expiry-reminders' last-day step).
    const leftMs = expiring ? expiring.expiresAt! - Date.now() : 0;
    const who2 = expiring?.id === "codex" ? "Codex" : "Claude";
    const expiringRibbon = !expiring
      ? null
      : leftMs < 24 * 60 * 60 * 1000
        ? `${who2}'s login expires in ${Math.max(1, Math.round(leftMs / 3_600_000))}h — reconnect now in the Control tab`
        : `${who2}'s login expires in ~${Math.max(1, Math.round(leftMs / (24 * 60 * 60 * 1000)))}d — reconnect soon in the Control tab`;
    // A pod BLOCKED waiting on the owner for a secret. It is not a health fault — the pod is fine,
    // it just cannot continue — but it is the one state where the pod is stuck and only the owner can
    // unstick it, and until now it was invisible from the dashboard (owner, 2026-09-06). Ranked BELOW
    // a critical issue (something is broken beats something is waiting) and ABOVE an expiring login
    // (which has days of slack, while this pod is stopped right now).
    const waitingForSecrets = typeof live.secretRequests === "number" && live.secretRequests > 0;
    const secretsRibbon = waitingForSecrets
      ? `Waiting for you: ${live.secretRequests} secret${live.secretRequests === 1 ? "" : "s"} requested — add ${live.secretRequests === 1 ? "it" : "them"} in the pod's Secrets tab`
      : null;
    const ribbon = live.criticalIssue
      ? live.criticalIssue.title
      : (secretsRibbon ?? expiringRibbon);
    const ribbonTone: "warn" | "bad" | undefined = live.criticalIssue ? "bad" : ribbon ? "warn" : undefined;
    // Only a genuine CRITICAL issue reddens the spine; a merely-expiring login stays its normal colour.
    const spineFor = (base: string) => (live.criticalIssue ? "bg-destructive" : base);
    if (appWithoutClaude)
      return {
        // Lifecycle "running" badge (chip null) once the app answers; "Setting up" while it deploys.
        spine: spineFor(live.appListening === false ? "bg-primary" : "bg-success/60"),
        chip: live.appListening === false ? { label: "Setting up", className: SETUP.chip, dot: SETUP.dot } : null,
        activity: { text: "optional, not connected", dot: IDLE.dot },
        ribbon, ribbonTone,
      };
    // agentStatus/agentWaitingFor is CLAUDE's activity signal — never apply it to a Codex-only pod
    // (which has none). Its state comes from codexStatus instead, and the SPINE must match the
    // codexChip the render shows: green when Working, the same soft grey as Claude-idle when Idle.
    if (!hasClaude)
      return {
        spine: spineFor(live.codexStatus === "busy" ? "bg-success" : "bg-[#526079]"),
        chip: null,
        activity: null,
        ribbon, ribbonTone,
      };
    // The Remote Control menu (pod-agent names it; the CLI only says "dialog open"): Podway closes it within
    // a minute, so it is not the owner's to answer. It read as "Needs you — approve a command" (2026-12-01).
    if (live.agentWaitingFor === "remote control menu")
      return {
        spine: spineFor("bg-[#526079]"),
        chip: { label: "Idle", className: IDLE.chip, dot: IDLE.dot },
        activity: { text: "Remote Control menu open, closing it", dot: IDLE.dot },
        ribbon, ribbonTone,
      };
    const dialog = typeof live.agentWaitingFor === "string" && /dialog/i.test(live.agentWaitingFor);
    if (dialog)
      return {
        spine: spineFor("bg-warning"),
        chip: { label: "Needs you", className: NEED.chip, dot: NEED.dot, pulse: true },
        activity: { text: "asking to approve a command", dot: NEED.dot },
        ribbon, ribbonTone,
      };
    switch (live.agentStatus) {
      // `shell` (the agent running a shell command) IS working — fold it into busy so
      // it's green "Working", not a separate sky state that collided with "Waiting".
      case "busy":
      case "shell":
        return {
          spine: spineFor("bg-success"),
          chip: { label: "Working", className: WORK.chip, dot: WORK.dot, pulse: true },
          activity: { text: "working", dot: WORK.dot },
          ribbon, ribbonTone,
        };
      case "waiting":
        return {
          spine: spineFor("bg-sky-400"),
          chip: { label: "Waiting for you", className: WAIT.chip, dot: WAIT.dot },
          activity: { text: "waiting for your reply", dot: WAIT.dot },
          ribbon, ribbonTone,
        };
      case "idle":
        return {
          // Idle = running but quiet — a VISIBLE soft grey (was too dim, read as
          // suspended). Suspended (below) gets the dimmer tone; the two are swapped.
          spine: spineFor("bg-[#526079]"),
          chip: { label: "Idle", className: IDLE.chip, dot: IDLE.dot },
          activity: { text: "idle", dot: IDLE.dot },
          ribbon, ribbonTone,
        };
      default:
        return { spine: spineFor("bg-success/50"), chip: null, activity: null, ribbon, ribbonTone };
    }
  }
  // Not running with usable live signals: lifecycle drives the card. The spine tone
  // MIRRORS StatusDot's tones (pod-status.tsx) so the card and the pod page agree — and
  // an in-flight update is AMBER while a suspended pod is muted grey, never the same.
  if (updating) return { spine: "bg-warning", chip: null, activity: null, ribbon: null };
  const spine =
    status === "error" || status === "gone"
      ? "bg-destructive"
      : status === "suspended"
        ? "bg-border" // dim/off — resting, and dimmer than idle (swapped per feedback)
        : status === "running"
          ? "bg-success/60"
          : "bg-warning"; // provisioning / waking / destroying
  return { spine, chip: null, activity: null, ribbon: null };
}

/** Codex's own pill — the SAME Working/Idle vocabulary Claude gets (pairing shows separately as
 * device pills). Only for a reachable, non-onboarding, Codex-ONLY pod; null otherwise. */
export function codexChipFor(input: {
  reachable: boolean;
  onboarding: boolean;
  hasClaude: boolean;
  agents: string[];
  codexStatus: string | null;
}): { label: string; className: string } | null {
  if (!(input.reachable && !input.onboarding && !input.hasClaude && input.agents.includes("codex")))
    return null;
  return input.codexStatus === "busy"
    ? { label: "Working", className: "text-success bg-success/12" }
    : { label: "Idle", className: "text-muted-foreground bg-white/[0.05]" };
}


/** The small line under an Idle Claude that still has background tasks (owner chose design A, 2026-11-11). */
export function backgroundTasksLabel(live: Pick<PodCardLive, "agentStatus" | "agentBackgroundTasks"> | null | undefined): string | null {
  const n = live?.agentStatus === "idle" ? (live.agentBackgroundTasks ?? 0) : 0;
  return n > 0 ? `${n} background task${n === 1 ? "" : "s"}` : null;
}
