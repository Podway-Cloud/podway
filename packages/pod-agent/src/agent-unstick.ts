/**
 * Unstick a wedged agent without the owner (owner ask, 2026-11-30: people rarely open the cockpit, so a
 * stuck agent is fixed automatically, and the owner gets an EMAIL only when Podway can't fix it).
 *
 * The incident: on The Observatory, Claude sat 5 days on the Remote Control menu ("Disconnect this
 * session / Show QR code / ❯ Continue"); the Claude app showed "thinking…" and every message vanished.
 * One Esc fixed it.
 *
 * Pure: one step per watchdog tick, so the rules are tested with fake pane text and a fake clock.
 *  1. A known SAFE menu (only the Remote Control menu: Esc = Continue) open ≥ 60 s → close it. At most
 *     DISMISSES_PER_HOUR; past that it keeps coming back, so tell the owner.
 *  2. Claude "busy" (a turn running, no menu) with no transcript progress for ≥ 15 min → restart it with
 *     --continue, at most once an hour and twice in 2 h; past that, tell the owner.
 *  3. An unknown screen ≥ 10 min → tell the owner. Questions (AskUserQuestion) and permission prompts
 *     are never touched and never emailed: they reach the owner's Claude app on their own.
 * The other known gates (sign-in, bypass, folder-trust, "press Enter to continue") stay with
 * menuWatchdog, which already answers them.
 */
import { agentGone, classifyGate } from "@podway/shared/pane";
import { parseQuestionScreen } from "./autopilot.js";

export const DISMISS_AFTER_MS = 60_000;
export const DISMISSES_PER_HOUR = 4;
export const OWNER_ALERT_AFTER_MS = 10 * 60_000;
export const STALL_MS = 15 * 60_000;
export const RESTART_GAP_MS = 60 * 60_000;
export const RESTART_WINDOW_MS = 2 * 60 * 60_000;
export const RESTARTS_PER_WINDOW = 2;
const HOUR = 60 * 60_000;

export type Screen = "rc-menu" | "question" | "unknown" | null;
export type StuckIssue = "unknown-screen" | "menu-loop" | "stalled";

/** Claude's own sign-in and first-run screens. The pod waits for the owner's sign-in there and the
 * product already asks for it — never "stuck" (2026-11-30: the Login/paste-code screen emailed three
 * owners who had simply not signed in yet). */
const SIGN_IN_OR_ONBOARDING =
  /paste code here if prompted|use the url below to sign in|claude\.ai\/oauth\/authorize|choose the text style|let's get started|security notes:/i;

/** What is up in the agent's terminal, as far as unsticking goes. `waitingFor` is Claude's own
 * "blocked on" flag (session file) — pass it only for the agent that file belongs to. */
export function readScreen(pane: string, waitingFor?: string): Screen {
  if (!pane || agentGone(pane)) return null;
  const gate = classifyGate(pane);
  if (gate === "rc-menu") return "rc-menu";
  if (gate) return null; // menuWatchdog's: it answers or surfaces the other known gates
  if (SIGN_IN_OR_ONBOARDING.test(pane)) return null; // waiting for the owner's first sign-in: not stuck
  if (parseQuestionScreen(pane).kind !== "other") return "question";
  if (waitingFor || (/❯\s*\d/.test(pane) && /enter to (select|confirm)|esc to /i.test(pane))) return "unknown";
  return null;
}

/** What /healthz reports as Claude's "blocked on". The CLI says "dialog open" for the Remote Control menu,
 * which the dashboard read as "Needs you — asking to approve a command" (emailprices.com, 2026-12-01).
 * It is not the owner's: Podway closes it within a minute, so name it. */
export const RC_MENU_WAITING_FOR = "remote control menu";
export function reportedWaitingFor(waitingFor: string | undefined, screen: Screen | undefined): string | null {
  return screen === "rc-menu" ? RC_MENU_WAITING_FOR : (waitingFor ?? null);
}

export interface UnstickState {
  screen: Screen;
  hash: string;
  /** When this exact screen appeared (or was last acted on). */
  since: number;
  dismissals: number[];
  restarts: number[];
  /** When the current uninterrupted "busy" stretch began; null when not busy. */
  busySince: number | null;
  alert: { issue: StuckIssue; since: number } | null;
}

export const freshUnstick = (now: number): UnstickState => ({
  screen: null, hash: "", since: now, dismissals: [], restarts: [], busySince: null, alert: null,
});

export interface UnstickObservation {
  now: number;
  screen: Screen;
  /** Hash of the pane: a screen that changes is someone (or something) working it. */
  hash: string;
  /** Claude says a turn is running (status "busy" and "esc to interrupt" on screen). */
  busy: boolean;
  /** ms since the newest transcript entry (any session, subagents too); null = unknown. */
  activityAgeMs: number | null;
}

export type UnstickAction = "none" | "dismiss" | "restart";

export function stepUnstick(s0: UnstickState, o: UnstickObservation): { action: UnstickAction; state: UnstickState } {
  const { now } = o;
  const s: UnstickState = {
    ...s0,
    dismissals: s0.dismissals.filter((t) => now - t < HOUR),
    restarts: s0.restarts.filter((t) => now - t < RESTART_WINDOW_MS),
  };
  if (o.screen !== s.screen || o.hash !== s.hash) {
    s.screen = o.screen;
    s.hash = o.hash;
    s.since = now;
  }
  const open = now - s.since;
  s.busySince = o.busy && !o.screen ? (s.busySince ?? now) : null;

  // Clear an alert once its cause is gone.
  if (s.alert) {
    const gone =
      s.alert.issue === "stalled" ? s.busySince === null
      : s.alert.issue === "menu-loop" ? o.screen !== "rc-menu" && s.dismissals.length < DISMISSES_PER_HOUR
      : o.screen !== "unknown";
    if (gone) s.alert = null;
  }
  const raise = (issue: StuckIssue) => {
    if (s.alert?.issue !== issue) s.alert = { issue, since: now };
  };

  if (o.screen === "rc-menu" && open >= DISMISS_AFTER_MS) {
    if (s.dismissals.length >= DISMISSES_PER_HOUR) {
      raise("menu-loop");
      return { action: "none", state: s };
    }
    s.dismissals.push(now);
    s.since = now; // still open after this → wait another full minute
    return { action: "dismiss", state: s };
  }
  if (o.screen === "unknown" && open >= OWNER_ALERT_AFTER_MS) raise("unknown-screen");

  const stalled =
    s.busySince !== null && now - s.busySince >= STALL_MS && o.activityAgeMs !== null && o.activityAgeMs >= STALL_MS;
  if (stalled) {
    const last = s.restarts.length ? s.restarts[s.restarts.length - 1]! : null;
    if (s.restarts.length >= RESTARTS_PER_WINDOW || (last !== null && now - last < RESTART_GAP_MS)) {
      raise("stalled"); // restarting did not hold — the owner has to look
      return { action: "none", state: s };
    }
    s.restarts.push(now);
    s.busySince = null;
    return { action: "restart", state: s };
  }
  return { action: "none", state: s };
}

/** Owner-facing wording for an alert: what is wrong, then what to do (cockpit issue + email). */
export function stuckIssueText(issue: StuckIssue, agent: string): { title: string; detail: string } {
  switch (issue) {
    case "unknown-screen":
      return {
        title: `${agent} is stuck on a screen in its terminal`,
        detail: `${agent} has been stopped at a screen in its terminal for over 10 minutes, and Podway can't tell whether it is safe to close. Until it is answered, ${agent} can't read or reply to your messages.`,
      };
    case "menu-loop":
      return {
        title: `${agent}'s Remote Control menu keeps reopening`,
        detail: `The Remote Control menu keeps reopening in ${agent}'s terminal. Podway closed it ${DISMISSES_PER_HOUR} times this hour and stopped, so it doesn't loop. While it is open, ${agent} can't read your messages.`,
      };
    case "stalled":
      return {
        title: `${agent} keeps freezing`,
        detail: `${agent} showed "thinking" for over 15 minutes without doing anything. Podway restarted it, and it froze again.`,
      };
  }
}
