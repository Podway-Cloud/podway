import { agentJobOf, type PodIssue } from "@podway/shared/protocol";

/**
 * Alerts option B (owner, 2026-11-15): the Control tab shows ONLY problems the owner would notice or
 * must act on — a whitelist, so a new check never reaches the owner by default. Each card is one plain
 * sentence (what is wrong + what Podway already did) and one button.
 *
 * Deliberately NOT here:
 *  - an agent's own startup job (`agentJobOf`): the agent gets one pod message; Admin › Pod health shows
 *    a quiet grey row. Old bundles report these as critical — the id alone decides, not the severity.
 *  - sign-in expired / needs sign-in / Remote Control down: the agent's CARD already shows them with its
 *    one button (Reconnect / Restore remote control); a second card here would say it twice.
 *  - `agent-not-running`: Podway restarts it within a tick; if that fails it becomes repair-gave-up.
 */

export type OwnerAction = "terminal" | "resize" | "claude" | "update";

export interface OwnerCard {
  id: string;
  /** critical = red (the pod/app is not working), warn = amber (it waits for you). */
  tone: "critical" | "warn";
  text: string;
  action: OwnerAction;
}

const label = (agent: string): string => (agent === "codex" ? "Codex" : agent === "claude-code" ? "Claude" : agent);

export function ownerCard(issue: Pick<PodIssue, "id" | "severity"> & { title?: string }): OwnerCard | null {
  const { id } = issue;
  if (agentJobOf(id)) return null;
  const [kind, ...rest] = id.split(":");
  const target = rest.join(":");
  const card = (tone: OwnerCard["tone"], text: string, action: OwnerAction): OwnerCard => ({ id, tone, text, action });

  if (id === "session-dead") return card("critical", "Nothing is running on this pod right now — Podway is restarting it.", "terminal");
  if (id === "repair-gave-up:session")
    return card("critical", "This pod's session keeps stopping, and Podway's automatic restarts did not bring it back.", "terminal");
  if (id === "repair-gave-up:startup:dev-server")
    return card("critical", "Your app keeps crashing — Podway restarted it several times and is now retrying every few minutes.", "claude");
  if (id === "disk-critical" || (id === "root-disk-low" && issue.severity === "critical"))
    return card("critical", "This pod is almost out of disk, so installs, builds and saves will start failing.", "resize");
  if (kind === "repair-gave-up" && target)
    return card("critical", `${label(target)} stopped, and Podway's automatic restarts did not bring it back.`, "terminal");
  if (kind === "agent-dead" && target)
    return card("critical", `${label(target)} stopped running — Podway could not restart it on its own.`, "terminal");
  if (kind === "post-update-down" && target)
    return card("critical", `${label(target)} did not come back after the last update, even after Podway restored it once.`, "terminal");
  // The pod's software is too old to run Codex remote control (its bundle has no standalone build to copy in).
  // An Update installs it; restarting Codex can't (dedistock.com, 2026-12-01).
  if (id === "codex-runtime-missing") return card("warn", "Codex can't connect on this pod until the pod is updated.", "update");
  // A scheduled chat job held over an hour: the pod's own line names the job and what holds it
  // ("Morning brief is waiting: Claude has an open question"), podway ops 2026-12-02.
  if (id === "job-held") return card("warn", `${issue.title || "A scheduled job is waiting for Claude"}.`, "claude");
  if (kind === "agent-menu-stuck" && target)
    return card("warn", `${label(target)} is waiting for your answer to a question.`, "claude");
  return null;
}

export function ownerCards(issues: (Pick<PodIssue, "id" | "severity"> & { title?: string })[]): OwnerCard[] {
  // A too-old pod's dead Codex is the same problem, and only the Update fixes it: one card, not "could not restart".
  const needsUpdate = issues.some((i) => i.id === "codex-runtime-missing");
  return issues
    .filter((i) => !(needsUpdate && (i.id === "agent-dead:codex" || i.id === "repair-gave-up:codex")))
    .map(ownerCard)
    .filter((c): c is OwnerCard => c !== null);
}
