/**
 * Fleet health alerts (owner, 2026-10-13): every 15 min the gateway reads each running pod's /healthz and
 * tells ops Telegram when a pod newly has a problem. Pure of I/O, like app-watch.ts.
 * ops-alert-noise (2026-12-02): at most once per pod per problem per 24 h (`once`, durable — a gateway
 * restart or a flapping problem no longer re-alerts), a "resolved" line only when it lasted over 30 min,
 * disk only below 500 MB free, held jobs only with the job's name and reason. Each ends with "What to do:".
 */
import type { PodHealth } from "@podway/provider";
import { agentJobOf } from "@podway/shared";
import { OPS_DISK_ALERT_FREE_MB, OPS_RESOLVED_AFTER_MS, opsPodLabel, opsText } from "./ops-alert.js";

export interface FleetPod {
  id: string;
  name: string | null;
  health: PodHealth;
}

export interface FleetHealthDeps {
  listPods: () => Promise<FleetPod[]>;
  notify: (text: string) => Promise<void>;
  /** true = not alerted for this pod + problem in 24 h (and now recorded). Absent → always true. */
  once?: (podId: string, problem: string) => Promise<boolean>;
  now?: () => number;
}

export const JOBS_OVERDUE_MS = 2 * 60 * 60_000;

type Problem = "rc-down" | "agent-dead" | "jobs-overdue" | "job-alert-held" | "disk-low" | "unreachable" | "waiting-on-you";

/** Problem → [sweeps in a row before alerting, what to do]. */
const PROBLEMS: Record<Problem, [number, string]> = {
  "rc-down": [1, "Restart the pod from its admin page; Remote Control comes back on boot."],
  "agent-dead": [2, "Open the pod's terminal; if the agent does not come back, restart the pod."],
  "jobs-overdue": [1, "If it is your pod, answer the agent in its terminal. Owners see this on the pod's Control tab."],
  "job-alert-held": [1, "If it is your pod, answer the agent in its terminal. Owners see this on the pod's Control tab."],
  "disk-low": [1, "Run Repair on the pod; if it stays full, resize it."],
  unreachable: [2, "Restart the pod from its admin page if it does not answer within the hour."],
  "waiting-on-you": [1, "Open the pod's terminal and answer the prompt, or press Esc."],
};

const freeMb = (used: number | null | undefined, total: number | null | undefined): number | null =>
  total && used != null ? total - used : null;

/** Each current problem with its plain words. */
export function problemsOf(h: PodHealth): [Problem, string][] {
  if (h.reachable === false) return [["unreachable", "the pod-agent does not answer"]];
  const out: [Problem, string][] = [];
  // Claude only: its `down` means auto-restore gave up. Codex reads `down` for a moment while its
  // daemon starts after a restart (test:1, 2026-10-14) — that is not worth paging ops.
  if (h.agents.some((a) => a.id === "claude-code" && a.rcState === "down")) out.push(["rc-down", "Remote Control is down (auto-restore gave up)"]);
  if (
    h.issues.some(
      (i) =>
        i.id === "session-dead" ||
        i.id.startsWith("agent-not-running:") ||
        i.id.startsWith("agent-dead:") || // exited to a bare shell (doctor-gaps, 2026-11-05)
        i.id.startsWith("post-update-down:") ||
        (i.id.startsWith("repair-gave-up:") && !agentJobOf(i.id)), // an agent's own job is the agent's (it is messaged)
    )
  )
    out.push(["agent-dead", "the agent is not running"]);
  if (h.issues.some((i) => i.id.startsWith("agent-menu-stuck:")))
    out.push(["waiting-on-you", "the agent is stopped at a prompt in its terminal and waits for an answer"]);
  // Only chat jobs are ever held back, and only a signed-in agent can take one: with none signed in (an app
  // pod without Claude/Codex) the job waits for an agent, it is not overdue. `authed` covers images before authState.
  // Only with the job's name and why (the pod's `job-held` issue, #857): a bare "jobs overdue" told ops nothing.
  const signedIn = h.agents.some((a) => (a.authState ? a.authState.state === "signed-in" : a.authed));
  const held = h.issues.find((i) => i.id === "job-held");
  if ((h.jobsOverdueMs ?? 0) > JOBS_OVERDUE_MS && signedIn && held?.title)
    out.push(["jobs-overdue", `a scheduled job is held over 2 h: ${held.title}`]);
  if (h.issues.some((i) => i.id === "job-alert-held"))
    out.push(["job-alert-held", "a failed scheduled job's alert has waited over 30 min for the agent (busy or at a question)"]);
  // Disk: only under 500 MB free. Above that the pod's bundle gc/trim and boot cleanup free space on their own,
  // and the same 3 pods paged every few hours (2026-12-02). An older pod-agent without usage: its critical issues.
  const u = h.usage;
  const disks: [string, number | null][] = u
    ? [["home disk", freeMb(u.homeUsedMb, u.homeTotalMb)], ["system disk", freeMb(u.rootUsedMb, u.rootTotalMb)]]
    : [];
  const full = disks.find(([, mb]) => mb !== null && mb < OPS_DISK_ALERT_FREE_MB);
  if (full) out.push(["disk-low", `disk is almost full: ${Math.max(0, Math.round(full[1]!))} MB free on the ${full[0]}`]);
  else if (!u && h.issues.some((i) => i.id === "disk-critical" || (i.id === "root-disk-low" && i.severity === "critical")))
    out.push(["disk-low", "disk is almost full (under 5% free)"]);
  return out;
}

interface Seen {
  n: number;
  since: number;
  text: string;
  /** Decided: true = alert sent this episode, false = already alerted in the last 24 h. */
  alerted?: boolean;
}

export class FleetHealthService {
  private seen = new Map<string, Map<Problem, Seen>>();
  constructor(private deps: FleetHealthDeps) {}

  async sweep(): Promise<{ checked: number; alerts: number }> {
    const pods = await this.deps.listPods();
    const t = this.deps.now?.() ?? Date.now();
    let alerts = 0;
    for (const pod of pods) {
      const s = this.seen.get(pod.id) ?? new Map<Problem, Seen>();
      this.seen.set(pod.id, s);
      const now = new Map(problemsOf(pod.health));
      const label = opsPodLabel(pod);
      for (const [p, text] of now) {
        const st = s.get(p) ?? { n: 0, since: t, text };
        s.set(p, st);
        if (st.alerted !== undefined || ++st.n < PROBLEMS[p][0]) continue;
        st.text = text;
        st.alerted = this.deps.once ? await this.deps.once(pod.id, p).catch(() => true) : true;
        if (!st.alerted) continue;
        alerts++;
        await this.deps.notify(opsText(`⚠️ Pod health: ${label} — ${text}.`, PROBLEMS[p][1])).catch(() => undefined);
      }
      for (const [p, st] of s) {
        if (now.has(p) || (now.has("unreachable") && p !== "unreachable")) continue; // unknown ≠ fixed
        s.delete(p);
        if (st.alerted && t - st.since > OPS_RESOLVED_AFTER_MS)
          await this.deps.notify(opsText(`✅ Resolved: ${label} — ${st.text}.`, "Nothing.")).catch(() => undefined);
      }
    }
    const ids = new Set(pods.map((p) => p.id));
    for (const id of this.seen.keys()) if (!ids.has(id)) this.seen.delete(id); // stopped/deleted pods
    return { checked: pods.length, alerts };
  }
}
