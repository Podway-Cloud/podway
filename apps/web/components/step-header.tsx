"use client";

import { useSyncExternalStore } from "react";
import { createPortal } from "react-dom";

/** A set-up / sign-in screen's title and its one-line hint (create-wizard-v1). Shared by the cockpit's
 * set-up screens and the sign-in / reconnect wizard so both read the same. */
export function StepHeader({ title, hint }: { title: string; hint?: string }) {
  return (
    <div className="flex flex-col gap-1">
      <h2 className="text-lg font-semibold">{title}</h2>
      {hint && <p className="text-[13px] text-muted-foreground">{hint}</p>}
    </div>
  );
}

/** Puts a row action on the page's "← Dashboard" row, on the right (dashboard-page.tsx #page-back-aside):
 * "Cancel setup", or "Cancel" on a sign-in wizard. Renders nothing outside a DashboardPage. */
export function BackRowAction({ children }: { children: React.ReactNode }) {
  // An external store, not useState + useEffect: the setState never committed while a server action
  // was pending (a wizard fetching its sign-in link, up to ~30 s), so its only "Cancel" was missing
  // the whole time it said it was getting the link (#795, 2026-11-26). The DOM observer
  // also re-finds the slot if the page swaps its back row for a new node.
  const el = useSyncExternalStore(subscribeDom, findAside, () => null);
  return el ? createPortal(children, el) : null;
}

const findAside = () => document.getElementById("page-back-aside");
function subscribeDom(onChange: () => void) {
  const mo = new MutationObserver(onChange);
  mo.observe(document.body, { childList: true, subtree: true });
  return () => mo.disconnect();
}
