import "server-only";
import { AgentMessages, agentJobNoticePrefix } from "@podway/control-plane";
import { createAppDb } from "@podway/db";
import { agentJobOf } from "@podway/shared";

/**
 * Admin › Pod health's grey row says "Claude was told · 2 h ago" for an agent's own failing job
 * (alerts option B). The told-time is the podway notice the reconcile routed (agent-job-notice.ts),
 * read back from agent_messages. Callers have already checked access to the pod.
 */
export async function withToldAt<T extends { id: string }>(podId: string, issues: T[]): Promise<(T & { toldAt?: string | null })[]> {
  if (!issues.some((i) => agentJobOf(i.id))) return issues;
  const msgs = new AgentMessages(createAppDb());
  return Promise.all(
    issues.map(async (i) => {
      const slug = agentJobOf(i.id);
      if (!slug) return i;
      const at = await msgs.lastSystemNotice(podId, agentJobNoticePrefix(podId, slug)).catch(() => null);
      return { ...i, toldAt: at ? at.toISOString() : null };
    }),
  );
}
