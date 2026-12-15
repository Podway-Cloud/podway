"use client";

import { useState, useEffect } from "react";
import posthog from "posthog-js";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { LayoutGrid, Boxes, SquarePlus, Settings, UserCheck, Users, ArrowLeft, Menu, HardDrive, Sparkles, ChartNoAxesCombined, Globe, Radio, TriangleAlert, CreditCard, Bug, Filter, CircleDollarSign, MessagesSquare } from "lucide-react";
import { Dialog as DialogPrimitive } from "radix-ui";
import UserMenu from "@/components/user-menu";
import SupportChatButton from "@/components/support-chat-button";
import { Dialog, DialogOverlay, DialogPortal, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { useAppHeight } from "@/lib/use-app-height";

/**
 * Icons live here (a client component) and are referenced by name, because a
 * Server Component layout can't pass a function/component across the boundary.
 * Add a nav icon here, then reference it by key from a layout's NavItem.
 */
const ICONS = { LayoutGrid, Boxes, SquarePlus, Settings, UserCheck, Users, ArrowLeft, HardDrive, Sparkles, ChartNoAxesCombined, Globe, Radio, TriangleAlert, CreditCard, Bug, Filter, CircleDollarSign, MessagesSquare } as const;

export interface NavItem {
  href: string;
  label: string;
  icon: keyof typeof ICONS;
  /** Match the path exactly instead of by prefix (for index routes like /admin). */
  exact?: boolean;
  /** Draw a divider ABOVE this item — separates a group (e.g. Settings) from the rest. */
  sectionBreak?: boolean;
}

/**
 * Sidebar shell — desktop: a fixed left rail; mobile: a top bar with a
 * slide-in drawer. Nav only; account actions live in the bottom user menu.
 * The nav items and home link are passed in so both the user dashboard and the
 * backoffice render the same chrome with their own menus.
 */
/** A swipe opens the menu on a phone on every page that shows it (owner, 2026-11-08: pods, create, chat,
 * settings, billing, …) — except a pod's own pages, where the terminal and preview own horizontal gestures. */
const NO_SWIPE_PAGES = /^\/dashboard\/pods\/[^/]+/;
const NO_SWIPE = "input, textarea, select, [contenteditable], pre, code, table, .xterm, [data-no-swipe]";

/** Phone only: a horizontal swipe on the page opens (right) or closes (left) the menu drawer. Starts within
 * 16 px of the left edge are left to Safari's back gesture; starts in fields or sideways-scrolling blocks are
 * theirs. */
export function useSwipeMenu(enabled: boolean, setOpen: (open: boolean) => void) {
  useEffect(() => {
    if (!enabled) return;
    let start: { x: number; y: number } | null = null;
    // The last finger position from touchmove: a page that can scroll may end the touch with touchcancel
    // (the browser took the pan), which carries no usable position.
    let last: { x: number; y: number } | null = null;
    // Decided on the FIRST move: sideways → this touch is a menu swipe, and the page must not scroll with it
    // (owner, 2026-11-10: a right swipe scrolled the page a bit first). Mobile browsers only honour
    // preventDefault on the first touchmove, so the call is made there, not after a distance threshold.
    let sideways: boolean | null = null;
    const scrollsSideways = (el: Element | null): boolean => {
      for (let n = el; n && n !== document.body; n = n.parentElement) {
        const ox = getComputedStyle(n).overflowX;
        if ((ox === "auto" || ox === "scroll") && n.scrollWidth > n.clientWidth) return true;
      }
      return false;
    };
    const onStart = (e: TouchEvent) => {
      const t = e.touches[0];
      const el = e.target as Element | null;
      start = last = sideways = null;
      if (e.touches.length !== 1 || !t || !window.matchMedia("(max-width: 767px)").matches) return;
      if (t.clientX < 16 || el?.closest(NO_SWIPE) || scrollsSideways(el)) return;
      start = { x: t.clientX, y: t.clientY };
    };
    const onMove = (e: TouchEvent) => {
      const t = e.touches[0];
      if (!start || !t) return;
      if (sideways === null) sideways = Math.abs(t.clientX - start.x) > Math.abs(t.clientY - start.y);
      if (!sideways) return void (start = null); // a vertical scroll: leave it to the page
      if (e.cancelable) e.preventDefault();
      last = { x: t.clientX, y: t.clientY };
    };
    const onEnd = () => {
      if (!start || !last) return void (start = null);
      const dx = last.x - start.x;
      const dy = last.y - start.y;
      start = last = null;
      if (Math.abs(dx) > 60 && Math.abs(dx) > 2 * Math.abs(dy)) setOpen(dx > 0);
    };
    document.addEventListener("touchstart", onStart, { passive: true });
    document.addEventListener("touchmove", onMove, { passive: false });
    document.addEventListener("touchend", onEnd, { passive: true });
    document.addEventListener("touchcancel", onEnd, { passive: true });
    return () => {
      document.removeEventListener("touchstart", onStart);
      document.removeEventListener("touchmove", onMove);
      document.removeEventListener("touchend", onEnd);
      document.removeEventListener("touchcancel", onEnd);
    };
  }, [enabled, setOpen]);
}

export default function DashboardShell({
  userName,
  userId,
  supportIdentityHash,
  supportChat = false,
  nav,
  homeHref = "/dashboard",
  children,
}: {
  userName: string;
  userId?: string;
  /** Server-computed HMAC of userId for PostHog Support verified-identity mode. Absent
   * until POSTHOG_SUPPORT_SECRET is set; the widget then runs unverified (per-browser). */
  supportIdentityHash?: string;
  /** Show the Support item (Chatwoot support chat) above the account menu — cloud + configured only. */
  supportChat?: boolean;
  nav: NavItem[];
  homeHref?: string;
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const [drawer, openMenu] = useState(false);
  useSwipeMenu(!NO_SWIPE_PAGES.test(pathname ?? ""), openMenu);

  // Re-fit the 100svh shell after a bfcache/tab-return (the frozen render iOS restores at a stale
  // height — the "dead band on a stale page"). No-op unless actually stale. See use-app-height.
  useAppHeight();

  // Keep a focused input ABOVE the on-screen keyboard on mobile. iOS Safari's native "scroll the
  // focused field into view" is unreliable inside our fixed shell's own scroller, so a tapped input
  // in the lower half could end up UNDER the keyboard (owner, 2026-09-11). After the keyboard has
  // animated in (~300ms), if the visual viewport has shrunk (keyboard open), scroll it to centre.
  useEffect(() => {
    const onFocusIn = (e: FocusEvent) => {
      const t = e.target as HTMLElement | null;
      if (!t || typeof t.matches !== "function" || !t.matches("input, textarea, [contenteditable]")) return;
      window.setTimeout(() => {
        const vv = window.visualViewport;
        // Only when the keyboard is actually open (viewport notably shorter) and the field is still focused.
        if (!vv || vv.height >= window.innerHeight * 0.9 || document.activeElement !== t) return;
        t.scrollIntoView({ block: "center", behavior: "smooth" });
      }, 300);
    };
    document.addEventListener("focusin", onFocusIn);
    return () => document.removeEventListener("focusin", onFocusIn);
  }, []);

  useEffect(() => {
    if (userId) {
      posthog.identify(userId, { name: userName });
      // Verified identity for PostHog Support — the hash proves this distinct_id so the
      // user's support tickets follow them across browsers/devices. The secret stays on
      // the server; only the hash reaches here. No-op until POSTHOG_SUPPORT_SECRET is set.
      if (supportIdentityHash) posthog.setIdentity(userId, supportIdentityHash);
    }
  }, [userId, userName, supportIdentityHash]);

  const isActive = (item: NavItem) =>
    item.exact ? pathname === item.href : pathname.startsWith(item.href);

  const brand = (
    <Link
      className="inline-flex items-center gap-2.5"
      href={homeHref}
      onClick={() => openMenu(false)}
    >
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img className="block h-[30px] w-auto" src="/podway-mark.svg" alt="Podway" />
      <span className="text-xl font-bold tracking-tight">
        <span className="text-[var(--link-accent)]">pod</span>
        <span className="text-primary">way</span>
      </span>
    </Link>
  );

  const navMenu = (
    <nav className="flex flex-col gap-1">
      {nav.map((item) => {
        const Icon = ICONS[item.icon];
        const active = isActive(item);
        return (
          <div key={item.href} className={cn(item.sectionBreak && "mt-1 border-t border-border/60 pt-1")}>
            <Link
              href={item.href}
              data-testid="nav-link"
              aria-current={active ? "page" : undefined}
              onClick={() => openMenu(false)}
              className={cn(
                "flex w-full items-center gap-2.5 rounded-lg px-3 py-2.5 text-left text-[15px] text-muted-foreground transition-colors hover:text-foreground",
                active && "bg-secondary font-medium text-foreground",
              )}
            >
              <Icon className="size-4 shrink-0 opacity-70" aria-hidden />
              {item.label}
            </Link>
          </div>
        );
      })}
    </nav>
  );

  const sidebar = (
    <>
      <div className="px-2 py-2.5">{brand}</div>
      <div className="mt-4 flex-1">{navMenu}</div>
      {supportChat && <SupportChatButton onOpen={() => openMenu(false)} />}
      <div className="border-t border-border pt-3">
        <UserMenu userName={userName} />
      </div>
    </>
  );

  return (
    // bg-background/text-foreground so the whole dashboard re-themes (the <body> keeps the legacy
    // --bg for the landing). Identical to the body in podway, so no visual change there.
    // Pinned to the viewport (position: fixed; top:0), overflow-hidden so the body never scrolls —
    // only <main> inside scrolls. Height is pure CSS `100svh` — the SMALL viewport height, a STATIC
    // value. Because the body never scrolls, iOS Safari's URL bar never auto-hides, so the visible
    // viewport stays at that small height permanently; svh matches it exactly and — being static —
    // cannot go stale after a bfcache/tab-return, which is the whole "dead band at the bottom" bug.
    // (`100dvh` here still went stale on the owner's iPhone; `--app-h` JS-measurement did too — svh
    // is the fix because it needs no recompute at all.)
    <div
      id="app-shell"
      className="fixed inset-x-0 top-0 flex h-[calc(100svh-var(--consent-h,0px))] overflow-hidden bg-background text-foreground"
    >
      {/* Phone: a top bar whose ☰ opens the menu as a modal sheet on the shared Dialog primitive (QA F09) —
          Escape and a tap outside close it, it is announced as a dialog, focus moves into it and back to ☰. */}
      <Dialog open={drawer} onOpenChange={openMenu}>
        <header className="fixed inset-x-0 top-0 z-30 flex h-[60px] items-center gap-3 border-b border-border bg-card px-3 md:hidden">
          <DialogTrigger
            className="grid size-10 place-items-center rounded-lg border border-border"
            aria-label="Menu"
          >
            <Menu className="size-4.5" />
          </DialogTrigger>
          {brand}
        </header>
        <DialogPortal>
          {/* No cookie-bar offset here: the open sheet and its backdrop cover the bar (same z-50, portalled after
              it), so the account item sits at the sheet's bottom. Lifting it over the bar left a blank band
              under it (owner, 2026-11-25). */}
          <DialogOverlay className="md:hidden" />
          <DialogPrimitive.Content
            data-testid="mobile-menu"
            aria-describedby={undefined}
            className="fixed inset-y-0 left-0 z-50 flex w-[264px] flex-col border-r border-border bg-card p-4 text-foreground shadow-lg outline-none data-[state=closed]:animate-out data-[state=closed]:slide-out-to-left data-[state=open]:animate-in data-[state=open]:slide-in-from-left motion-reduce:animate-none md:hidden"
          >
            <DialogTitle className="sr-only">Menu</DialogTitle>
            {sidebar}
          </DialogPrimitive.Content>
        </DialogPortal>
      </Dialog>

      {/* Desktop: the fixed left rail. The shell above is shortened by the cookie bar's height while it shows,
          so the account menu at the bottom is never under it (QA F10). */}
      <aside
        data-testid="sidebar"
        className="hidden w-[264px] flex-col border-r border-border bg-card p-4 md:flex"
      >
        {sidebar}
      </aside>

      {/* The only scroll container; pages render into DashboardPage inside it. */}
      {/* Content is left-aligned (DashboardPage drops the mx-auto), with a comfortable gutter
          from the sidebar — 16px on a phone, 32px on desktop (owner wanted more air than the
          tight sidebar-rhythm value). */}
      {/* The top padding lives on the INNER wrapper, not on this scrollport. A sticky child measures
          its offset from the scrollport's CONTENT box, so padding-top here silently ADDS to every
          sticky `top` inside — the cockpit tab strip asked for 60px and landed at 136px (measured
          2026-09-07), leaving a 76px band where the page heading sat half-hidden behind it. */}
      <main className="min-w-0 flex-1 overflow-y-auto overflow-x-hidden px-4 sm:px-8">
        <div className="pb-6 pt-[76px] md:pt-7">
        {children}
        </div>
      </main>
    </div>
  );
}
