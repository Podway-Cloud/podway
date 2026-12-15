/**
 * Ops Telegram wording + cadence (ops-alert-noise, owner 2026-12-02). The owner reads these on a phone:
 * the pod's own NAME with the slug in brackets, and every alert ends with ONE plain "What to do:" line —
 * no runbook paths. A pod problem alerts at most once per pod per problem per 24 h (PodService.opsAlertOnce,
 * durable in pod_events), and a "resolved" line follows only when the problem lasted over 30 min.
 */
export const OPS_ALERT_EVERY_MS = 24 * 60 * 60_000;
export const OPS_RESOLVED_AFTER_MS = 30 * 60_000;
/** Disk alerts only below this much free space (home or system disk); above it the pod's own gc/trim copes. */
export const OPS_DISK_ALERT_FREE_MB = 500;

/** "podway GTM [moderate-peacock-59a7]" — the owner's name for the pod, slug in brackets only. */
export const opsPodLabel = (p: { id: string; name?: string | null }): string => {
  const name = p.name?.trim();
  return name && name !== p.id ? `${name} [${p.id}]` : `[${p.id}]`;
};

/** The alert body with its single closing action line. */
export const opsText = (body: string, todo: string): string => `${body}\nWhat to do: ${todo}`;

export const OPS_NOTHING = "Nothing — Podway is handling it.";

type Pod = { id: string; name?: string | null };

/**
 * The pod-lifecycle ops alerts the gateway sends (frozen, crashed, abuse, incident, secret push), with the
 * silencing rules in one testable place. `once(podId, key)` is PodService.opsAlertOnce (24 h, durable).
 */
export class PodOpsAlerts {
  /** Pods whose frozen alert went out this freeze — only those get an "answers again" line. In memory:
   * a gateway restart drops it, which costs one "resolved" line, never an extra alert. */
  private frozenTold = new Set<string>();
  constructor(
    private deps: {
      notify: (text: string) => Promise<void>;
      once: (podId: string, key: string) => Promise<boolean>;
    },
  ) {}

  private async send(p: Pod, key: string, body: string, todo: string): Promise<boolean> {
    if (!(await this.deps.once(p.id, key).catch(() => true))) return false;
    await this.deps.notify(opsText(body, todo)).catch(() => undefined);
    return true;
  }

  /** VM running, agent silent 10 min. Where Podway force-restarts frozen pods it says nothing here: only
   * a restart that did not help (or did not happen) is news — `frozen` below. */
  async unresponsive(p: Pod, i: { minutes: number; recovered: boolean; autoRestart: boolean }): Promise<void> {
    if (i.recovered) {
      if (this.frozenTold.delete(p.id) && i.minutes * 60_000 > OPS_RESOLVED_AFTER_MS)
        await this.deps.notify(opsText(`✅ ${opsPodLabel(p)} answers again after ${i.minutes} min frozen.`, "Nothing.")).catch(() => undefined);
      return;
    }
    if (i.autoRestart) return;
    if (await this.send(p, "frozen", `🧊 ${opsPodLabel(p)} is frozen: its VM runs, but the pod has not answered for ${i.minutes} min.`, "Restart the pod from its admin page."))
      this.frozenTold.add(p.id);
  }

  async frozen(p: Pod, i: { stage: "restarted" | "still-frozen" | "not-restarted"; reason?: string }): Promise<void> {
    if (i.stage === "restarted") return; // in the daily digest instead
    const sent =
      i.stage === "still-frozen"
        ? await this.send(
            p,
            "frozen",
            `🧊 ${opsPodLabel(p)} is still frozen 10 min after Podway restarted it. The owner was emailed.`,
            "Restart the pod again from its admin page; if it still does not answer, check the box.",
          )
        : await this.send(
            p,
            "frozen",
            `🧊 ${opsPodLabel(p)} is frozen and Podway did not restart it: ${i.reason ?? "unknown reason"}.`,
            "Check the box, then restart the pod from its admin page.",
          );
    if (sent) this.frozenTold.add(p.id);
  }

  /** The machine stopped on its own. Started again → the daily digest; NOT started (restart cap hit) → alert. */
  async crashed(p: Pod, i: { restarted: boolean; restartsLastHour: number }): Promise<void> {
    if (i.restarted) return;
    await this.send(
      p,
      "crashed",
      `💥 ${opsPodLabel(p)} stopped on its own ${i.restartsLastHour} times in an hour and was NOT started again.`,
      "Check the box's free memory, then start the pod from its admin page.",
    );
  }

  async usage(p: Pod, a: { kind: string; detail: string }, owner: string, size: string): Promise<void> {
    await this.send(
      p,
      `usage:${a.kind}`,
      `${a.kind === "cpu" ? "🔥 CPU hog" : "🔥 Possible abuse"}: ${opsPodLabel(p)} — ${a.detail}.\nOwner: ${owner} · size ${size}`,
      `Open https://podway.io/admin/pods/${p.id}: suspend it if it is mining or spam; a real workload needs a bigger size or another box.`,
    );
  }

  async incident(p: Pod, title: string): Promise<void> {
    await this.send(p, `incident:${title}`, `⚠️ ${opsPodLabel(p)}: ${title}.`, "Open the pod's admin page and read its timeline.");
  }
}
