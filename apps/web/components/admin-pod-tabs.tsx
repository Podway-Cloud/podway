"use client";

import { usePathname, useSearchParams } from "next/navigation";
import type { ReactNode } from "react";

/**
 * The admin pod page's tab bar, switched on the CLIENT.
 *
 * Each tab used to be a <Link> to `?tab=…` — a full server navigation that re-ran the page: a live
 * provider reconcile, nine parallel reads (pod health and box stats dial the pod and every box) and
 * the image manifest, all before the tab bar even moved. Every panel's server data is already
 * fetched on that first render, so the panels arrive here as props and a click only swaps which one
 * is mounted. `history.pushState` keeps `?tab=` in the URL (shareable, back/forward work) without a
 * round-trip; Next syncs it into useSearchParams. Panels that load their own data client-side
 * (Health, Usage) show their skeleton while they do — they mount only when their tab is open.
 */
export default function AdminPodTabs({
  tabs,
  panels,
}: {
  tabs: readonly (readonly [string, string])[];
  panels: Record<string, ReactNode>;
}) {
  const sp = useSearchParams();
  const pathname = usePathname();
  const raw = sp.get("tab");
  const first = tabs[0][0];
  const active = tabs.some(([t]) => t === raw) ? (raw as string) : first;

  const hrefFor = (t: string) => {
    const q = new URLSearchParams(sp.toString());
    if (t === first) q.delete("tab");
    else q.set("tab", t);
    const qs = q.toString();
    return qs ? `${pathname}?${qs}` : pathname;
  };

  return (
    <>
      <nav aria-label="Pod sections" className="flex gap-5 overflow-x-auto border-b border-border/60" data-testid="pod-tabs">
        {tabs.map(([t, label]) => (
          <a
            key={t}
            href={hrefFor(t)}
            aria-current={active === t ? "page" : undefined}
            onClick={(e) => {
              // A modified click (new tab/window) keeps the real link behaviour.
              if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
              e.preventDefault();
              window.history.pushState(null, "", hrefFor(t));
            }}
            className={`-mb-px shrink-0 border-b-2 py-2 text-[13px] ${
              active === t ? "border-foreground font-medium text-foreground" : "border-transparent text-muted-foreground hover:text-foreground"
            }`}
          >
            {label}
          </a>
        ))}
      </nav>
      <div key={active} className="contents" data-testid="pod-tab-panel" data-tab={active}>
        {panels[active]}
      </div>
    </>
  );
}
