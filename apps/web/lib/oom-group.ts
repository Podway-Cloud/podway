/** Out-of-memory kills are noisy (a leaking dev server is killed and restarted every few minutes, with
 * a self-repair event each time). The admin timeline shows them as ONE line per day that expands to the
 * individual kills (owner, 2026-11-04). Pure, so it is unit-tested. */
export interface GroupableEvent {
  id: string;
  type: string;
  at: string;
  meta: Record<string, unknown> | null;
}
export type TimelineItem<E extends GroupableEvent> = { kind: "event"; event: E } | { kind: "oom"; day: string; kills: E[]; repairs: number; at: string };

const isRepairAfterOom = (e: GroupableEvent) => e.type === "pod_repaired" && e.meta?.cause === "oom";

/** `events` newest first. Each day's oom_killed events (plus their oom self-repairs) collapse into one
 * item placed where the day's newest kill was. Everything else passes through in order. */
export function groupOomByDay<E extends GroupableEvent>(events: E[]): TimelineItem<E>[] {
  const day = (iso: string) => iso.slice(0, 10);
  const groups = new Map<string, { kills: E[]; repairs: number }>();
  for (const e of events) {
    if (e.type === "oom_killed") {
      const g = groups.get(day(e.at)) ?? { kills: [], repairs: 0 };
      g.kills.push(e);
      groups.set(day(e.at), g);
    } else if (isRepairAfterOom(e)) {
      const g = groups.get(day(e.at)) ?? { kills: [], repairs: 0 };
      g.repairs++;
      groups.set(day(e.at), g);
    }
  }
  const placed = new Set<string>();
  const out: TimelineItem<E>[] = [];
  for (const e of events) {
    const isOom = e.type === "oom_killed" || isRepairAfterOom(e);
    if (!isOom) {
      out.push({ kind: "event", event: e });
      continue;
    }
    const d = day(e.at);
    const g = groups.get(d)!;
    if (g.kills.length === 0) {
      out.push({ kind: "event", event: e }); // a repair with no kill that day: show it as it is
      continue;
    }
    if (placed.has(d)) continue;
    placed.add(d);
    out.push({ kind: "oom", day: d, kills: g.kills, repairs: g.repairs, at: g.kills[0]!.at });
  }
  return out;
}

/** "9 out-of-memory kills today" / "1 out-of-memory kill on Nov 3". */
export function oomSummary(day: string, n: number, now = new Date()): string {
  const today = now.toISOString().slice(0, 10);
  const yesterday = new Date(now.getTime() - 86_400_000).toISOString().slice(0, 10);
  const when = day === today ? "today" : day === yesterday ? "yesterday" : `on ${new Date(`${day}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric" })}`;
  return `${n} out-of-memory kill${n === 1 ? "" : "s"} ${when}`;
}
