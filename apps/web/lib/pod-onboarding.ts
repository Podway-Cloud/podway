/**
 * Where a pod is in the launch flow, DERIVED from durable DB state (status +
 * onboarding milestones) rather than any client state. The server computes this
 * on every load so the wizard survives refresh/close/reopen — and even a sleep —
 * showing the same step. The client refines it live from agent signals, but the
 * DB is the source of truth.
 */

export type SetupStep = "creating" | "login" | "agent" | "ready";

/** Full launch progression including the pre-pod configure step (for the bar). */
export const WIZARD_STEPS = ["configure", "creating", "login", "agent", "ready"] as const;
export type WizardStep = (typeof WIZARD_STEPS)[number];
/** An app pod (cloud `kind: app`) opens on its running app; the agent is an optional later step
 * (app-first, owner 2026-11-10), so its bar has no Connect/Start. */
export const APP_WIZARD_STEPS: readonly WizardStep[] = ["configure", "creating", "ready"];
export const WIZARD_STEP_LABELS: Record<WizardStep, string> = {
  configure: "Name it",
  creating: "Build",
  login: "Connect",
  agent: "Start",
  ready: "Ready",
};

/** After login, give remote control this long to surface its session URL before
 * we call the pod "ready" anyway (RC is best-effort and needs a subscription). */
export const RC_WAIT_MS = 90_000;

/** Codex has NO remote-control session URL to wait for — once it's authed the
 * kickoff respawns and it's usable within seconds. So instead of sitting on the
 * full RC_WAIT_MS fallback (which left the cockpit on "Starting your agent" for
 * 90s while Codex was already answering in the terminal), give just a short grace
 * for the respawn, then call it ready. */
export const CODEX_READY_GRACE_MS = 6_000;

export interface OnboardingFields {
  status: string;
  authedAt: string | null;
  sessionUrl: string | null;
  /** Active agent (agents[0]) — Codex has no RC, so its ready signal differs. */
  agent?: string | null;
  /** When the pod was created. An old pod is past first-time setup even when a reconnect cleared its
   * authedAt/sessionUrl. */
  createdAt?: string | null;
  /** A cloud app pod: ready as soon as it runs — the agent sign-in is optional, not a setup step. */
  appFirst?: boolean;
}

/** A pod older than this is never in first-time setup. ponytail: age as a proxy for "finished setup
 * once" — add a durable setupCompletedAt column if a slow first setup ever trips it. */
export const SETUP_WINDOW_MS = 60 * 60 * 1000;

/** How long after login we linger on "agent" before calling the pod ready, given
 * the agent: Claude waits for its RC session URL (RC_WAIT_MS), Codex only needs
 * the respawn grace since it has no session URL. */
export function readyWaitMsForAgent(agent: string | null | undefined): number {
  return agent === "codex" ? CODEX_READY_GRACE_MS : RC_WAIT_MS;
}

/** The current step from durable fields alone. sessionUrl ⇒ ready; logged-in ⇒
 * "agent" briefly then "ready"; agent reachable (running) but not logged-in ⇒
 * "login"; anything earlier ⇒ "creating". */
export function deriveSetupStep(p: OnboardingFields, now = Date.now()): SetupStep {
  if (p.sessionUrl) return "ready";
  if (p.appFirst) return p.status === "running" || p.authedAt ? "ready" : "creating";
  if (p.authedAt) {
    return now - Date.parse(p.authedAt) < readyWaitMsForAgent(p.agent) ? "agent" : "ready";
  }
  if (p.status === "running") {
    // A reconnect clears authedAt/sessionUrl so the sign-in link can surface. For an OLD pod that must
    // not mean "first-time setup": the full-page wizard hides the cockpit, incl. Settings → Update (t3tt,
    // 2026-09-25). It opens the cockpit instead; its agent card offers the sign-in wizard.
    const created = p.createdAt ? Date.parse(p.createdAt) : NaN;
    if (!Number.isNaN(created) && now - created > SETUP_WINDOW_MS) return "ready";
    return "login";
  }
  return "creating";
}
