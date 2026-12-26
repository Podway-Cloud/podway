import { track } from "./track";

/**
 * After the owner pastes a sign-in code (Claude) or link (Codex), the screen shows a result within 30 s:
 * signed in, a specific failure, or a timeout with one next step (activation funnel, 2026-12: 2 of 4 pastes
 * ended with no result, and one owner pasted twice and left 7 s later each time).
 */
export const PASTE_TIMEOUT_MS = 30_000;

export type PasteFail = "rejected" | "expired" | "timeout";

/** The caller's failure reason as one of the three outcomes: "timeout"/"expired" as is, any other reason = rejected. */
export function pasteFail(reason: string | false | null | undefined): PasteFail | null {
  if (!reason) return null;
  return reason === "timeout" || reason === "expired" ? reason : "rejected";
}

/** One event per paste: paste_ok | paste_rejected (reason) | paste_timeout. Never the code itself. */
export function trackPaste(outcome: "ok" | PasteFail, agent: "claude" | "codex", reason?: string): void {
  if (outcome === "ok") return track("paste_ok", { agent });
  if (outcome === "timeout") return track("paste_timeout", { agent });
  track("paste_rejected", { agent, reason: outcome === "expired" ? "expired" : (reason ?? "rejected") });
}

/** The owner's words for a failed paste. Plain, one next step. */
export function pasteFailMessage(fail: PasteFail, agent: "claude" | "codex"): string {
  const what = agent === "codex" ? "link" : "code";
  const who = agent === "codex" ? "ChatGPT" : "Claude";
  if (fail === "expired") return "That link expired. Get a new link and sign in again."; // also shown when no code was pasted
  if (fail === "timeout") return "That didn’t connect. Get a new link and try again.";
  return `${who} did not accept that ${what}. Get a new link and sign in again.`;
}
