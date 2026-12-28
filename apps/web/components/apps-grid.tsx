"use client";

import { useEffect, useRef, useState } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { ChevronDown, Search } from "lucide-react";
import AppCard, { type CardEntry } from "@/components/app-card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

const SCROLL_KEY = "catalog-apps-scroll-y";

/** The nearest scrollable ancestor of `from` (the dashboard shell scrolls an inner <main>, not the
 * window), or `window` if none. */
function scrollContainer(from: HTMLElement | null): HTMLElement | Window {
  let node: HTMLElement | null = from?.parentElement ?? null;
  while (node) {
    const oy = getComputedStyle(node).overflowY;
    if ((oy === "auto" || oy === "scroll") && node.scrollHeight > node.clientHeight) return node;
    node = node.parentElement;
  }
  return window;
}
function getScrollTop(c: HTMLElement | Window): number {
  return c === window ? window.scrollY : (c as HTMLElement).scrollTop;
}
function setScrollTop(c: HTMLElement | Window, y: number): void {
  if (c === window) window.scrollTo(0, y);
  else (c as HTMLElement).scrollTop = y;
}

/**
 * The apps on Create a pod: a search over ALL of them, the popular ones, and a button that shows the rest.
 * Opened = `?all=1&tab=apps` in the URL (the same link "See all apps" uses), so Back from a launch finds the
 * list open; the scroll position is saved on a card click and restored on mount.
 */
export default function AppsGrid({ apps, popular, enabled, publicRef, freeGb = null }: { apps: CardEntry[]; popular: string[]; enabled: boolean; publicRef?: string; freeGb?: number | null }) {
  const ref = useRef<HTMLDivElement>(null);
  const params = useSearchParams();
  const pathname = usePathname();
  const open = params.get("all") === "1" && params.get("tab") === "apps";
  const [q, setQ] = useState("");
  const needle = q.trim().toLowerCase();
  const found = apps.filter((a) => `${a.title} ${a.name} ${a.description ?? ""}`.toLowerCase().includes(needle));
  const top = popular.map((n) => apps.find((a) => a.name === n)).filter((a): a is CardEntry => !!a);
  const rest = apps.filter((a) => !top.includes(a));
  useEffect(() => {
    let y: number | null = null;
    try {
      const s = sessionStorage.getItem(SCROLL_KEY);
      if (s) {
        y = parseInt(s, 10);
        sessionStorage.removeItem(SCROLL_KEY);
      }
    } catch {
      /* sessionStorage may be unavailable — ignore */
    }
    if (y != null && !Number.isNaN(y) && y > 0) {
      // After paint (twice), so the grid has laid out to full height before we restore.
      requestAnimationFrame(() =>
        requestAnimationFrame(() => setScrollTop(scrollContainer(ref.current), y as number)),
      );
    }
  }, []);

  const saveScroll = (e: React.MouseEvent) => {
    if (!(e.target as HTMLElement).closest("a")) return; // a launch only, not the search or the button
    try {
      sessionStorage.setItem(SCROLL_KEY, String(getScrollTop(scrollContainer(ref.current))));
    } catch {
      /* ignore */
    }
  };

  const showAll = () => {
    const p = new URLSearchParams(params.toString());
    p.set("all", "1");
    p.set("tab", "apps");
    // Not router.replace: that waits for the server to render the page again, and visitors clicked over and
    // over (2026-12-23). replaceState updates useSearchParams at once.
    window.history.replaceState(null, "", `${pathname}?${p}`);
  };
  // As many cards as hold a ~320px minimum in the REAL width (narrower than the viewport beside a side panel);
  // min(100%, …) keeps one column inside a phone.
  const grid = (list: CardEntry[]) => (
    <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,320px),1fr))] gap-4">
      {list.map((a) => (
        <li key={a.name}>
          <AppCard entry={a} enabled={enabled} publicRef={publicRef} freeGb={freeGb} />
        </li>
      ))}
    </ul>
  );

  if (apps.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        No apps available yet — self-hosted OSS apps Podway deploys and keeps up to date for you.
      </p>
    );
  }
  return (
    <section ref={ref} onClickCapture={saveScroll} className="flex flex-col gap-4" data-testid="catalog-apps">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-[17px] font-semibold">{needle ? "Apps" : "Popular apps"}</h2>
        <div className="relative w-full sm:max-w-sm">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <Input
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder={`Search ${apps.length} apps`}
            aria-label="Search apps"
            className="pl-9"
          />
        </div>
      </div>
      {needle ? (
        found.length ? grid(found) : <p className="text-sm text-muted-foreground">No app matches “{q.trim()}”.</p>
      ) : (
        <>
          {grid(top)}
          {rest.length > 0 &&
            (open ? (
              <>
                <h2 className="mt-4 text-[17px] font-semibold">More apps</h2>
                {grid(rest)}
              </>
            ) : (
              <Button variant="outline" className="w-full sm:w-fit" onClick={showAll}>
                Show {rest.length} more apps <ChevronDown className="size-4" />
              </Button>
            ))}
        </>
      )}
    </section>
  );
}
