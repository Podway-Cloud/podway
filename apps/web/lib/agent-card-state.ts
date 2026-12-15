/**
 * The agent-card state machine, as pure functions so it can be TESTED.
 *
 * Extracted after three UI regressions in one day, two of which were decision
 * bugs (not styling): the pairing wizard auto-opened on a pod that already had a
 * paired device, because "devices haven't loaded yet" was indistinguishable from
 * "no devices". A regex over the component can't catch that; a unit test can.
 */

import type { AgentAuthState } from "@podway/shared";
import type { RcState } from "@podway/shared/protocol";

export type LiveAgent = {
  id: string;
  window: number | null;
  authed: boolean;
  /** Was signed in, token hard-expired → distinct from never-signed-in (needs-signin). */
  loginExpired?: boolean;
  /** A LIVE mid-session logout (from the terminal), which the file-based loginExpired misses. Same
   * "reconnect" treatment. */
  needsReauth?: boolean;
  /** The login's HARD expiry (ms since epoch) — past which no refresh is possible. Drives the
   * "expiring soon · Reconnect" affordance while the login is still valid. */
  expiresAt?: number | null;
  rcActive: boolean;
  authUrl?: string | null;
  sessionUrl?: string | null;
  /** The shared RC lifecycle classification (rc-state.ts), independent of `rcActive` (which is
   * Codex-specific). Optional: absent on a pod image older than rc-reconnect-hardening — treat as
   * "no better evidence than the existing URL/auth signals", never as a state of its own. */
  rcState?: RcState;
  /** Whether this agent's CURRENT login can drive Remote Control at all (see PodAgentState's own
   * doc comment in protocol.ts) — Claude on an api-key/setup-token login never can, no matter how
   * long RC-restore is retried. Optional: absent on an older pod image ⇒ treat as capable (true),
   * same back-compat posture as `rcState`. */
  rcCapable?: boolean;
  /** The ONE classified sign-in state (agent-auth-state). When present it decides every sign-in card;
   * the raw fields above are only the fallback for a response that lacks it. */
  authState?: AgentAuthState;
  /** The Claude login's plan ("pro", "max", "team", "enterprise"); absent on older images. */
  plan?: string | null;
  /** Claude refused Remote Control: "disabled by your organization's policy". */
  rcOrgDisabled?: boolean;
  /** Its window is a bare shell (the agent exited); absent on older images. */
  exited?: boolean;
};

/** Where an Owner of a Claude Team/Enterprise organization turns Remote Control on (Claude Code docs). */
export const ORG_RC_ADMIN_URL = "https://claude.ai/admin-settings/claude-code";

/** "Team"/"Enterprise" when this signed-in Claude login's Remote Control is off because it is on an
 * organization plan — RC needs an Owner to enable it there first (a new user, 2026-10-17, waited on
 * "couldn't be verified" with no reason given). null otherwise. */
export function orgPlanRcOff(
  l: { authed: boolean; rcActive?: boolean; plan?: string | null; rcOrgDisabled?: boolean } | null | undefined,
): string | null {
  if (!l || !l.authed || l.rcActive) return null;
  if (l.plan === "team") return "Team";
  if (l.plan === "enterprise") return "Enterprise";
  return l.rcOrgDisabled ? "organization" : null; // Claude itself said the org's policy blocks it
}

export type CardState =
  | "starting"
  | "not-running"
  | "needs-signin"
  | "login-expired"
  | "claude-ready"
  | "claude-linked"
  | "codex-on"
  | "codex-off"
  // rc-reconnect-hardening: Claude's rcState lifecycle, each distinctly named so it can never be
  // confused with the PRE-EXISTING "unknown" below (which means "the pod hasn't answered at all" —
  // a different situation with a different fix). Deliberately NOT reusing "unknown" for
  // rcState:"unknown" was the whole point of writing the mapping tests before naming these.
  | "claude-down" // rcState "down", valid login — Restore remote control is the fix.
  | "claude-recovering" // rcState "recovering" — bounded progress, no second concurrent action.
  | "claude-rc-unknown" // rcState "unknown" — RC could not be verified; never a spinner, never success.
  // A Claude login that CAN'T do RC at all (api-key/setup-token — rcCapable:false), distinct from
  // claude-down (a subscription login where RC merely isn't up right now): "Restore remote control"
  // can't fix this, only signing in with a subscription login can. Takes precedence over both
  // login-expired and claude-down so an authed-but-incapable login always shows the real fix.
  | "needs-subscription-signin"
  | "unknown";

/** How long a missing agent reads as "starting" before it reads as "not running". */
export const SPAWN_GRACE_MS = 30_000;

export function agentCardState(input: {
  id: string;
  /** null = the pod hasn't answered yet. */
  live: LiveAgent[] | null;
  primaryAgent: string;
  /** Pod-level fallbacks, for images predating per-agent reporting. */
  sessionUrl: string | null;
  authedAt: string | null;
  legacyCodexRc: boolean;
  running: boolean;
  /** When this agent was first seen missing from a non-empty report. */
  missingSince?: number;
  /** An add/start is in flight for this agent. */
  startingNow: boolean;
  now: number;
}): CardState {
  const { id, live, running } = input;
  if (!running) return "unknown";

  const l = live?.find((s) => s.id === id);
  if (l?.authState && l.authState.state !== "unknown") {
    // agent-auth-state: sign-in is decided ONCE, by the shared classifier — no re-derivation here.
    const a = l.authState;
    if (a.state === "wrong-mode") return "needs-subscription-signin";
    if (a.state === "login-pending") return "needs-signin";
    if (a.state === "needs-login") return a.reason === "never" ? "needs-signin" : "login-expired";
    // Signed in but its window is a bare shell: not started, whatever RC says (Start ✓ over a dead Codex,
    // dedistock.com 2026-12-01).
    if (l.exited) return "not-running";
    // signed-in: only the remote-control picture is left to decide.
    if (id === "codex") return l.rcActive ? "codex-on" : "codex-off";
    if (l.rcCapable === false) return "needs-subscription-signin"; // setup-token: no native RC
    // The RC classifier saw a login gate (OAuth retry / login menu) the credential file cannot show.
    if (l.rcState === "login-required") return "login-expired";
    if (l.rcState === "down") return "claude-down";
    if (l.rcState === "recovering") return "claude-recovering";
    if (l.rcState === "unknown") return "claude-rc-unknown";
    return l.sessionUrl || input.sessionUrl ? "claude-linked" : "claude-ready";
  }
  if (l) {
    // Fallback: a response without authState (should not happen once the control plane fills it in).
    // An AUTHED Claude whose login itself can never drive RC (api-key/setup-token) — checked before
    // login-expired/claude-down so it always wins over both: neither "Reconnect" (re-login on the
    // SAME incapable mode) nor "Restore remote control" (retrying a bridge that will never come up)
    // is the real fix here, only signing in with a subscription login is. Codex is unaffected —
    // its rcCapable is always true (see PodAgentState's doc comment).
    if (id !== "codex" && l.authed && l.rcCapable === false) return "needs-subscription-signin";
    // A signed-OUT Codex (no credential) needs a fresh DEVICE sign-in, not a re-pair — the pod-agent
    // hands the one-time device code in `authUrl`, and needs-signin renders it (copy code → open
    // auth.openai.com/codex/device). Codex reports rcState:"login-required" when logged out, which the
    // clause below would map to "login-expired" → the pairing panel, which can't bootstrap a signed-out
    // Codex, so "Reconnect Codex" did nothing (owner hit this on a healthy pod, 2026-09-24). Check
    // !authed FIRST for codex so it routes to the device sign-in that actually works.
    if (id === "codex" && !l.authed) return "needs-signin";
    // token died (file or live), OR the shared classifier says the login itself is blocking RC (a
    // recognized OAuth-retry/login-menu gate can outrank a still-present-looking credential file —
    // test:1's regression) → same Reconnect treatment either way.
    if (l.loginExpired || l.needsReauth || l.rcState === "login-required") return "login-expired";
    if (!l.authed) return "needs-signin";
    if (id === "codex") return l.rcActive ? "codex-on" : "codex-off";
    // Claude's RC lifecycle: when the pod reports it, defer to it for down/recovering/unknown rather
    // than collapsing all three into the old "Signed in — turning on remote control…" catch-all.
    // `active` deliberately falls through to the existing URL-presence check below rather than being
    // special-cased here: the classifier only derives "active" FROM a captured session URL in the
    // first place (rc-state.ts's `hasSessionUrl`), so the URL check is the more precise of the two
    // signals for deciding "claude-linked" (has this exact agent's own link right now?) vs
    // "claude-ready" (evidence is positive but no link to hand off yet) — checking it directly avoids
    // depending on the classifier's URL history being in lockstep with THIS agent's current record.
    if (l.rcState === "down") return "claude-down";
    if (l.rcState === "recovering") return "claude-recovering";
    if (l.rcState === "unknown") return "claude-rc-unknown";
    return l.sessionUrl || input.sessionUrl ? "claude-linked" : "claude-ready";
  }

  // The pod reports per-agent truth but not THIS agent: still spawning, or its
  // window was lost.
  if (live !== null && live.length > 0) {
    if (input.startingNow) return "starting";
    const first = input.missingSince ?? input.now;
    return input.now - first < SPAWN_GRACE_MS ? "starting" : "not-running";
  }

  // Degraded: no per-agent data at all (old image, or first poll pending).
  if (id === input.primaryAgent) {
    if (id === "codex") return input.legacyCodexRc ? "codex-on" : "unknown";
    if (input.sessionUrl) return "claude-linked";
    return input.authedAt ? "claude-ready" : "unknown";
  }
  return "unknown";
}

/**
 * Sign-in / reconnect / restart PROGRESS (owner, 2026-11-12: after a reconnect the row went green → yellow →
 * grey "couldn't be verified" → green, because three sources each showed their own snapshot). While an
 * operation runs, the agent row shows ONE forward-only stepper — Sign in · Start · Connect — instead of the
 * raw state; on Ready it collapses back into the normal row. The operation lives in the browser
 * (sessionStorage), so the pure function below decides everything and is unit-tested.
 */
export const RECONNECT_GRACE_MS = 120_000;
export const AGENT_OP_MAX_MS = 15 * 60_000;
export type ProgressStep = 0 | 1 | 2; // Sign in · Start · Connect
export type AgentOp = { startedAt: number; step: ProgressStep; connectSince: number | null };
export type AgentProgress = { view: "steps"; step: ProgressStep; failed: boolean } | { view: "rest" };

const STEP_OF: Partial<Record<CardState, ProgressStep | 3>> = {
  "needs-signin": 0,
  "login-expired": 0,
  starting: 1,
  "not-running": 1,
  "claude-ready": 2,
  "claude-recovering": 2,
  "claude-rc-unknown": 2,
  "claude-down": 2,
  "codex-off": 2,
  "claude-linked": 3,
  "codex-on": 3,
  "needs-subscription-signin": 3, // a setup-token login is as ready as it gets: "Ready · remote control off"
};

/** One step of the operation: never moves back; Ready ends it; 2 min after the agent was signed in without
 * reaching Ready → failed ("Remote control didn't start" + Retry). Returns the next op to store (null = done). */
export function agentProgress(st: CardState, op: AgentOp | null, now: number): { progress: AgentProgress; op: AgentOp | null } {
  if (!op || now - op.startedAt > AGENT_OP_MAX_MS) return { progress: { view: "rest" }, op: null };
  const s = STEP_OF[st];
  if (s === 3) return { progress: { view: "rest" }, op: null };
  const step = Math.max(op.step, s ?? op.step) as ProgressStep;
  const connectSince = op.connectSince ?? (step >= 1 ? now : null);
  const failed = connectSince != null && now - connectSince > RECONNECT_GRACE_MS;
  return { progress: { view: "steps", step, failed }, op: { ...op, step, connectSince } };
}

const opKey = (slug: string, agent: string) => `podway:agent-op:${slug}:${agent}`;
/** Start (or restart) an operation at `step` — 1 after a finished sign-in, 1 for a restart. */
export function markAgentOp(slug: string, agent: string, step: ProgressStep, now = Date.now()): void {
  writeAgentOp(slug, agent, { startedAt: now, step, connectSince: step >= 1 ? now : null });
}
export function readAgentOp(slug: string, agent: string): AgentOp | null {
  try {
    const raw = window.sessionStorage.getItem(opKey(slug, agent));
    return raw ? (JSON.parse(raw) as AgentOp) : null;
  } catch {
    return null;
  }
}
export function writeAgentOp(slug: string, agent: string, op: AgentOp | null): void {
  try {
    if (op) window.sessionStorage.setItem(opKey(slug, agent), JSON.stringify(op));
    else window.sessionStorage.removeItem(opKey(slug, agent));
  } catch {
    /* storage blocked: the row falls back to the plain state */
  }
}
/** Any agent of this pod mid-operation (the header shows "Starting" meanwhile). */
export function anyAgentOp(slug: string, agents: string[], now = Date.now()): boolean {
  return agents.some((a) => {
    const op = readAgentOp(slug, a);
    return !!op && now - op.startedAt <= AGENT_OP_MAX_MS;
  });
}
