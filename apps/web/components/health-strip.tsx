"use client";

import { useEffect, useState } from "react";
import { AlertTriangle, ArrowUpRight, OctagonAlert } from "lucide-react";
import type { PodIssue } from "@podway/shared";
import { Button } from "@/components/ui/button";
import { getPodIssues } from "@/lib/actions";
import { HEALTH_ISSUES_EVENT } from "@/lib/incident-cover";
import { ownerCards } from "@/lib/owner-issues";

/**
 * Pod-level health, shown ONLY when something needs the owner.
 *
 * Green is invisible on purpose: the cockpit's happy path is the agent-card stack,
 * and a permanent "all good" banner trains people to ignore the one place we will
 * later need them to look. The strip's presence IS the signal.
 *
 * Alerts option B (owner, 2026-11-15): only the owner WHITELIST in lib/owner-issues.ts reaches this
 * strip — one plain sentence and one button per problem, never a CLI command. An agent's own
 * background job is not here (the agent is messaged; Admin › Pod health shows a grey row).
 */

export default function HealthStrip({
  slug,
  running,
  sessionUrl,
  onResize,
  onUpdate,
}: {
  slug: string;
  running: boolean;
  /** "Open in Claude" target; without one the app-down card offers the terminal. */
  sessionUrl?: string | null;
  /** Takes the owner to the resize control (the Settings tab). */
  onResize?: () => void;
  /** Takes the owner to Update (the Settings tab). */
  onUpdate?: () => void;
}) {
  const [issues, setIssues] = useState<PodIssue[]>([]);

  useEffect(() => {
    if (!running) {
      setIssues([]);
      return;
    }
    let stop = false;
    const poll = () =>
      void getPodIssues(slug)
        .then((i) => {
          if (stop) return;
          setIssues(i);
          // The incident banner above hides a "restarted" notice this strip already covers (one card per process).
          window.dispatchEvent(new CustomEvent(HEALTH_ISSUES_EVENT, { detail: i.map((x) => x.id) }));
        })
        .catch(() => undefined);
    poll();
    const t = setInterval(poll, 20_000);
    return () => {
      stop = true;
      clearInterval(t);
    };
  }, [slug, running]);

  const shown = ownerCards(issues);
  if (shown.length === 0) return null;

  return (
    <div role="status" data-testid="health-strip" className="flex flex-col gap-2.5">
      {shown.map((c) => {
        const action = c.action === "claude" && !sessionUrl ? "terminal" : c.action;
        return (
          <div
            key={c.id}
            data-testid="owner-card"
            className={`flex flex-col gap-2.5 rounded-xl border px-4 py-3 sm:flex-row sm:items-center ${
              c.tone === "critical" ? "border-destructive/50 bg-destructive/[0.06]" : "border-warning/50 bg-warning/[0.06]"
            }`}
          >
            <div className="flex flex-1 items-start gap-2.5">
              {c.tone === "critical" ? (
                <OctagonAlert className="mt-0.5 size-4 shrink-0 text-destructive" />
              ) : (
                <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warning" />
              )}
              <span className="text-[13.5px] leading-relaxed">{c.text}</span>
            </div>
            <div className="shrink-0 pl-6.5 sm:pl-0">
              {action === "resize" || action === "update" ? (
                <Button variant="outline" size="sm" onClick={action === "resize" ? onResize : onUpdate}>
                  {action === "resize" ? "Resize…" : "Update…"}
                </Button>
              ) : (
                <Button asChild size="sm">
                  <a href={action === "claude" ? sessionUrl! : `/pods/${slug}`} target="_blank" rel="noopener">
                    {action === "claude" ? "Open in Claude" : "Open terminal"} <ArrowUpRight />
                  </a>
                </Button>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}
