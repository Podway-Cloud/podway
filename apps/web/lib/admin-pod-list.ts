import type { BoxStats } from "@podway/shared";
import { POD_TIERS, isPodSize } from "@podway/shared";
import type { FleetPodSignal } from "@podway/control-plane";
import { isTestPod, type Fleet } from "./fleet";

/**
 * The /admin/pods list (owner pick 2026-11-04, "B + pills"): one flat table, saved-view tabs with live
 * counts, refined by search + owner + app + agent. Everything lives in the URL (server-side, shareable).
 */
type FleetPod = Fleet["pods"][number];

export interface PodRow {
  p: FleetPod;
  ownerLabel: string;
  sizeGb: number;
  /** RAM the pod's VM holds on the box (the box's own number), null = unknown. */
  ramMb: number | null;
  uptimeMs: number | null;
  idleMs: number | null;
  /** null = the pod did not answer the health sweep (not running, or unreachable). */
  sig: FleetPodSignal | null;
}

export const pct = (used: number | null | undefined, total: number | null | undefined): number | null =>
  used != null && total ? Math.min(100, Math.round((used / total) * 100)) : null;
/**
 * RAM the pod itself uses (total − MemAvailable, sent by the pod-agent). What the VM HOLDS on the box
 * includes page cache and memory the guest already freed, so it sits near 100% on a healthy pod
 * (ogo.co.il prod: 15.8 GB held, 3.3 GB used, 2026-11-04). Older pod-agents send no memory — then we
 * fall back to the held number, and `own: false` lets the UI say so.
 */
export function podRam(r: PodRow): { usedMb: number | null; totalMb: number; own: boolean } {
  const u = r.sig?.usage;
  if (u?.memUsedMb != null && u.memTotalMb) return { usedMb: u.memUsedMb, totalMb: u.memTotalMb, own: true };
  return { usedMb: r.ramMb, totalMb: r.sizeGb * 1024, own: false };
}
export const ramPct = (r: PodRow) => {
  const m = podRam(r);
  return pct(m.usedMb, m.totalMb);
};
export const diskPct = (r: PodRow) => pct(r.sig?.usage?.homeUsedMb, r.sig?.usage?.homeTotalMb);
export const cpuPct = (r: PodRow) => r.sig?.usage?.cpuPct ?? null;

export function buildPodRows(
  pods: FleetPod[],
  o: { boxes: BoxStats[]; signals: Record<string, FleetPodSignal>; owners: Map<string, string>; now: number },
): PodRow[] {
  const onBox = new Map(o.boxes.flatMap((b) => b.pods.map((bp) => [bp.id, bp] as const)));
  return pods.map((p) => {
    const bp = onBox.get(p.pod.id);
    return {
      p,
      ownerLabel: o.owners.get(p.pod.ownerId) ?? p.pod.ownerId,
      sizeGb: isPodSize(p.pod.size) ? POD_TIERS[p.pod.size].memoryGb : 0,
      ramMb: bp?.ramUsedMb ?? null,
      uptimeMs: bp?.startedAt ? o.now - Date.parse(bp.startedAt) : null,
      idleMs: p.pod.status === "running" && p.pod.lastActiveAt ? o.now - Date.parse(p.pod.lastActiveAt) : null,
      sig: o.signals[p.pod.id] ?? null,
    };
  });
}

const WEEK = 7 * 86_400_000;
export const POD_VIEWS = ["all", "attention", "heavy", "idle", "suspended", "update", "test"] as const;
export type PodView = (typeof POD_VIEWS)[number];
export const POD_VIEW_LABEL: Record<PodView, string> = {
  all: "All",
  attention: "Needs attention",
  heavy: "Heavy",
  idle: "Idle 7d+",
  suspended: "Suspended",
  update: "Needs update",
  test: "Test pods",
};
/** What each view means — shown as the tab's title so the rule is never a guess. */
export const POD_VIEW_HINT: Record<PodView, string> = {
  all: "Every pod",
  attention: "Error, an out-of-memory kill today, or RAM above 90% of its size",
  heavy: "RAM or CPU above 80%, or an out-of-memory kill today",
  idle: "Running, and its agent has not worked for 7 days or more",
  suspended: "Suspended",
  update: "Running an older image than the pinned one",
  test: "Designated test pods (name starts with test:)",
};
const over = (n: number | null, limit: number) => n != null && n > limit;
const inView: Record<PodView, (r: PodRow) => boolean> = {
  all: () => true,
  attention: (r) => r.p.pod.status === "error" || r.p.oomToday > 0 || over(ramPct(r), 90),
  heavy: (r) => over(ramPct(r), 80) || over(cpuPct(r), 80) || r.p.oomToday > 0,
  idle: (r) => r.idleMs != null && r.idleMs >= WEEK,
  suspended: (r) => r.p.pod.status === "suspended",
  update: (r) => r.p.stale,
  test: (r) => isTestPod(r.p.pod),
};

export const POD_AGENTS = ["claude", "codex", "none"] as const;
export type PodAgentFilter = (typeof POD_AGENTS)[number];
export const POD_AGENT_LABEL: Record<PodAgentFilter, string> = { claude: "Claude signed in", codex: "Codex signed in", none: "No agent signed in" };
const agentIs: Record<PodAgentFilter, (r: PodRow) => boolean> = {
  claude: (r) => r.sig?.claude === true,
  codex: (r) => r.sig?.codex === true,
  // Only pods we actually heard from: an unreachable pod is "unknown", not "no agent".
  none: (r) => r.sig != null && r.sig.claude !== true && r.sig.codex !== true,
};

export const POD_SORT_KEYS = ["pod", "owner", "environment", "size", "status", "memory", "cpu", "disk", "oom", "idle", "uptime", "version"] as const;
export type PodSortKey = (typeof POD_SORT_KEYS)[number];
const key = (r: PodRow, k: PodSortKey): string | number => {
  switch (k) {
    case "owner": return r.ownerLabel.toLowerCase();
    case "environment": return r.p.pod.environmentName;
    case "size": return r.sizeGb;
    case "status": return r.p.pod.status;
    case "memory": return ramPct(r) ?? -1;
    case "cpu": return cpuPct(r) ?? -1;
    case "disk": return diskPct(r) ?? -1;
    case "oom": return r.p.oomToday;
    case "idle": return r.idleMs ?? -1;
    case "uptime": return r.uptimeMs ?? -1;
    case "version": return r.p.machineCount > 1 ? 2 : r.p.stale ? 1 : 0;
    default: return (r.p.pod.name?.trim() || r.p.pod.id).toLowerCase();
  }
};
const NUMERIC = new Set<PodSortKey>(["size", "memory", "cpu", "disk", "oom", "idle", "uptime"]);

export interface PodQuery {
  view: PodView;
  owner: string;
  app: string;
  agent: PodAgentFilter | "";
  q: string;
  sort: PodSortKey;
  dir: "asc" | "desc";
}

export function parsePodQuery(sp: Record<string, string | undefined>): PodQuery {
  const one = (v: string | undefined) => (v ?? "").trim().slice(0, 100);
  const sort: PodSortKey = (POD_SORT_KEYS as readonly string[]).includes(sp.sort ?? "") ? (sp.sort as PodSortKey) : "pod";
  return {
    view: (POD_VIEWS as readonly string[]).includes(sp.view ?? "") ? (sp.view as PodView) : "all",
    owner: one(sp.owner),
    app: one(sp.app),
    agent: (POD_AGENTS as readonly string[]).includes(sp.agent ?? "") ? (sp.agent as PodAgentFilter) : "",
    q: one(sp.q),
    sort,
    // numbers read best biggest-first, names A→Z
    dir: sp.dir === "asc" ? "asc" : sp.dir === "desc" ? "desc" : NUMERIC.has(sort) ? "desc" : "asc",
  };
}

/** Refine (search + owner + app + agent), count every view over the refined set (so a tab's number is
 * what you get when you click it), then keep the active view and sort. */
export function listPods(rows: PodRow[], o: PodQuery) {
  const q = o.q.toLowerCase();
  const refined = rows.filter(
    (r) =>
      (!o.owner || r.p.pod.ownerId === o.owner) &&
      (!o.app || r.p.pod.environmentName === o.app) &&
      (!o.agent || agentIs[o.agent](r)) &&
      (!q || [r.p.pod.name ?? "", r.p.pod.id, r.ownerLabel, r.p.pod.environmentName].some((s) => s.toLowerCase().includes(q))),
  );
  const counts = Object.fromEntries(POD_VIEWS.map((v) => [v, refined.filter(inView[v]).length])) as Record<PodView, number>;
  const out = refined.filter(inView[o.view]).sort((a, b) => {
    const ka = key(a, o.sort), kb = key(b, o.sort);
    const c = typeof ka === "number" && typeof kb === "number" ? ka - kb : String(ka).localeCompare(String(kb));
    return o.dir === "asc" ? c : -c;
  });
  return { rows: out, counts };
}
