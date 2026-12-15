import { agentJobOf, type PodIssue } from "@podway/shared";

/**
 * Alerts option B (owner, 2026-11-15): a background job the AGENT added (`podway startup add`) that
 * keeps exiting is the agent's problem, not the owner's. Instead of a red card + a "recovered" banner
 * + a bug report, the agent gets ONE pod message from "podway" with the fix.
 *
 * Once per problem, with no new state: the message id is the dedupe key (agent_messages is idempotent
 * on it). It is built from the issue's `since` — when the job's failing episode began, held through
 * flapping and reset only after it has stayed up 10 minutes — so a recurrence after a real fix is a new
 * id and a new message. A pod on an older bundle sends no `since`; then the key is the UTC day.
 * ponytail: the old-bundle fallback re-tells the agent at most once a day while the job stays broken.
 */

export const AGENT_JOB_NOTICE = "agentjob";

/** The id prefix shared by every notice about one job on one pod — the "Claude was told" lookup. */
export function agentJobNoticePrefix(podId: string, slug: string): string {
  return `${AGENT_JOB_NOTICE}_${safe(podId)}_${safe(slug)}_`;
}

export function agentJobNotices(
  podId: string,
  issues: PodIssue[],
  now = Date.now(),
): { id: string; slug: string; body: string }[] {
  const out: { id: string; slug: string; body: string }[] = [];
  for (const i of issues) {
    const slug = agentJobOf(i.id);
    if (!slug) continue;
    const episode = typeof i.since === "number" && i.since > 0 ? String(i.since) : `d${new Date(now).toISOString().slice(0, 10).replace(/-/g, "")}`;
    out.push({ id: `${agentJobNoticePrefix(podId, slug)}${episode}`.slice(0, 128), slug, body: agentJobMessage(slug, i) });
  }
  return out;
}

/** The message the agent reads (`podway msg inbox`). Plain, with the exact commands. */
export function agentJobMessage(slug: string, issue: Pick<PodIssue, "title" | "detail" | "evidence">): string {
  const exit = /exit code: (\S+)/.exec(issue.evidence ?? "")?.[1];
  const what = /folder is gone/i.test(issue.title)
    ? `can't start: ${issue.detail}`
    : `keeps exiting${exit && exit !== "unknown" ? ` (exit code ${exit})` : ""}, so Podway stopped restarting it in a loop and retries it about every 10 minutes. Its log is ~/.podway/startup/${slug}.log.`;
  return (
    `Your startup job '${slug}' ${what} ` +
    `Fix it, then run: podway startup restart ${slug} — or, if it is no longer needed, remove it: podway startup remove ${slug}. ` +
    `Your owner was not alerted; this one is yours. Podway tells you once per problem.`
  );
}

function safe(s: string): string {
  return s.replace(/[^A-Za-z0-9.-]/g, "-").slice(0, 40);
}
