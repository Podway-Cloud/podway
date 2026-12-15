"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import posthog from "posthog-js";
import { readConsentFromDocument, writeConsentToDocument } from "@/lib/consent";
import { CONSENT_EVENT } from "@/lib/ga-events";
import { CONSENT_KEYS } from "@/lib/consent";

/**
 * Cookie-consent banner. Shown only until the visitor decides; the choice is remembered
 * in a first-party cookie. On **Accept**, PostHog is switched to persistent storage and
 * opted in; on **Decline**, it stays opted out (memory-only, no analytics cookies) — see
 * instrumentation-client.ts, which reads the same cookie so a returning visitor isn't
 * re-prompted. Deliberately a small bottom bar, never a full-screen wall (which Google
 * penalises as an intrusive interstitial and which blocks the page).
 */
export default function ConsentBanner() {
  const [open, setOpen] = useState(false);
  const barRef = useRef<HTMLDivElement>(null);
  const [barHeight, setBarHeight] = useState(0);

  // Decide visibility on the client only (SSR can't read the cookie), so the markup is
  // stable and there's no hydration mismatch — it just appears once mounted if unchosen.
  useEffect(() => setOpen(readConsentFromDocument() === null), []);

  // Measure the bar so the spacer matches it exactly, and re-measure on resize (the copy
  // reflows). Runs only while the bar is shown; the spacer collapses with it.
  useEffect(() => {
    // --consent-h lets a page's own sticky bottom bar sit ABOVE this one (the /host phone CTA was covered,
    // GTM, 2026-11-15).
    const root = document.documentElement;
    if (!open) {
      setBarHeight(0);
      root.style.removeProperty("--consent-h");
      return;
    }
    const measure = () => {
      const h = barRef.current?.offsetHeight ?? 0;
      setBarHeight(h);
      root.style.setProperty("--consent-h", `${h}px`);
    };
    measure();
    window.addEventListener("resize", measure);
    return () => {
      window.removeEventListener("resize", measure);
      root.style.removeProperty("--consent-h");
    };
  }, [open]);

  if (!open) return null;

  const decide = (granted: boolean) => {
    writeConsentToDocument(granted ? "granted" : "denied");
    try {
      if (granted) {
        posthog.set_config({ persistence: "localStorage+cookie" });
        posthog.opt_in_capturing();
      } else {
        posthog.opt_out_capturing();
      }
    } catch {
      /* posthog not initialised (no token) — the choice is still recorded */
    }
    // Flip Google Consent Mode (analytics AND ads) in lock-step (gtag defaults to denied until now;
    // see components/google-analytics.tsx). Guarded: GA is production-only, so window.gtag
    // is undefined in dev and the choice is still recorded above.
    window.gtag?.("consent", "update", Object.fromEntries(CONSENT_KEYS.map((k) => [k, granted ? "granted" : "denied"])));
    window.dispatchEvent(new Event(CONSENT_EVENT)); // flush a queued sign_up (signup-conversion.tsx)
    setOpen(false);
  };

  return (
    <>
      {/* A fixed bottom bar physically covers whatever sits under it: Playwright caught this
          as "subtree intercepts pointer events", failing four cockpit tests whose buttons
          happened to be near the bottom of the viewport. A real first-time visitor hits the
          same wall — a control they cannot click and no obvious reason why. A spacer of the
          bar's own height keeps the page fully reachable while it is shown, and disappears
          with it. `ref` + measured height rather than a hardcoded value, because the copy
          wraps to two lines on narrow viewports. */}
      <div aria-hidden style={{ height: barHeight }} />
      <div
        ref={barRef}
        role="dialog"
        aria-label="Cookie consent"
        className="fixed inset-x-0 bottom-0 z-50 border-t border-border bg-card/95 px-4 py-2 backdrop-blur supports-[backdrop-filter]:bg-card/80 sm:py-3"
      >
      {/* Phones: ONE thin row (GTM, 2026-10-24: the full text took a quarter of the screen on the page
          email visitors land on). Wider screens keep the full sentence. */}
      <div className="mx-auto flex max-w-5xl flex-row items-center justify-between gap-3">
        <p className="text-[13px] leading-snug text-muted-foreground">
          <span className="sm:hidden">
            We use cookies ·{" "}
            <Link href="/cookies" className="font-medium text-[var(--accent-light)] hover:underline">
              Policy
            </Link>
          </span>
          <span className="hidden sm:inline">
            We use cookies for the app to work and, with your OK, to understand how it&rsquo;s used and
            which ads bring people here. Essential cookies always run.{" "}
            <Link href="/cookies" className="font-medium text-[var(--accent-light)] hover:underline">
              Cookie policy
            </Link>
            .
          </span>
        </p>
        <div className="flex shrink-0 gap-2">
          <button
            type="button"
            onClick={() => decide(false)}
            className="rounded-md border border-border px-3 py-1.5 text-[13px] font-medium text-muted-foreground hover:bg-surface-3 hover:text-foreground"
          >
            Decline
          </button>
          <button
            type="button"
            onClick={() => decide(true)}
            className="rounded-md bg-[var(--primary)] px-3 py-1.5 text-[13px] font-medium text-white hover:opacity-90"
          >
            Accept
          </button>
        </div>
      </div>
      </div>
    </>
  );
}