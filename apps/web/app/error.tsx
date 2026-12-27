"use client";

import { useEffect, useState } from "react";
import posthog from "posthog-js";

/**
 * Branded route error boundary — replaces Next's default "Application error occurred" with a retry
 * and a reportable digest, AND reports the crash to PostHog so it's queryable and linked to the
 * session replay (the digest ties it back to the server log that carries the real message).
 *
 * Layout: uses `.center` (the auth-page centering wrapper) — NOT `.shell`, which has no global CSS,
 * so the card used to sit unstyled at the top-left. Actions stack vertically because `.gh` is
 * width:100% — three in a row got squeezed and their labels wrapped.
 *
 * Special-cases DEPLOY SKEW: after a deploy, a tab loaded from the old build sends a stale
 * server-action id, which the new server rejects ("Server Action … was not found"). Next's soft
 * reset() keeps the stale JS, so it'd fail again — only a FULL reload pulls a fresh bundle.
 *
 * Special-cases a LOST CONNECTION (2026-12-25): a page refresh whose streamed answer broke ("network error")
 * replaced the whole pod page with "Something went wrong" until the person reloaded. We ask our server until it
 * answers, then reload — once a minute at most, so a page that keeps failing never reloads in a loop.
 */
const LOST = /^(network error|failed to fetch|load failed|networkerror when attempting)/i; // Chrome ×2, Safari, Firefox
const RELOADED_KEY = "podway:reconnect-reload";

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    // Report to PostHog (best-effort; no-ops if PostHog isn't loaded — self-host, consent declined).
    try {
      const props = {
        digest: error?.digest,
        path: typeof window !== "undefined" ? window.location.pathname : undefined,
        message: error?.message,
      };
      const ph = posthog as unknown as {
        captureException?: (e: unknown, p?: Record<string, unknown>) => void;
        capture?: (n: string, p?: Record<string, unknown>) => void;
      };
      if (typeof ph.captureException === "function") ph.captureException(error, props);
      else ph.capture?.("$exception", props);
    } catch {
      /* never let telemetry break the error page */
    }
  }, [error]);

  const lost = LOST.test(error?.message ?? "");
  const [waiting, setWaiting] = useState(lost);
  useEffect(() => {
    if (!lost) return;
    let last = Date.now(); // storage blocked: no loop guard, so no automatic reload
    try {
      last = Number(sessionStorage.getItem(RELOADED_KEY) ?? 0);
    } catch { /* keep the default */ }
    if (Date.now() - last < 60_000) return setWaiting(false);
    const timer = window.setInterval(async () => {
      const ok = await fetch("/api/version", { cache: "no-store" }).then((r) => r.ok, () => false);
      if (!ok) return;
      window.clearInterval(timer);
      sessionStorage.setItem(RELOADED_KEY, String(Date.now()));
      window.location.reload();
    }, 2000);
    return () => window.clearInterval(timer);
  }, [lost]);

  // "Loading chunk 123 failed": the page's old JS file is gone after a deploy. reset() asks for the same file again.
  const deploySkew = /server action|failed to find|was not found|deployment|loading (css )?chunk|dynamically imported module/i.test(
    error?.message ?? "",
  );

  return (
    <main className="center">
      <div className="card auth" style={{ width: "min(380px, calc(100vw - 48px))", boxSizing: "border-box" }}>
        <span className="logo">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img className="logo-mark" src="/podway-mark.svg" alt="Podway" />
          <span className="wordmark">
            <span className="pod">pod</span>
            <span className="way">way</span>
          </span>
        </span>
        {deploySkew ? (
          <>
            <h1>Podway was updated</h1>
            <p className="muted">
              A new version was deployed while this page was open, so that action expired. Reload to
              pick up the latest and continue — nothing was lost.
            </p>
            <div style={{ display: "flex", flexDirection: "column", gap: 10, width: "100%" }}>
              <button className="gh" onClick={() => window.location.reload()}>
                Reload
              </button>
              <a className="pill" style={{ textAlign: "center" }} href="/dashboard">
                Back to dashboard
              </a>
            </div>
          </>
        ) : lost ? (
          <>
            <h1>Connection lost</h1>
            <p className="muted" role="status">
              {waiting
                ? "This page comes back by itself when you're online again."
                : "Check your internet connection, then reload this page."}
            </p>
            <div style={{ display: "flex", flexDirection: "column", gap: 10, width: "100%" }}>
              <button className="gh" onClick={() => window.location.reload()}>
                Reload page
              </button>
              <a className="pill" style={{ textAlign: "center" }} href="/dashboard">
                Back to dashboard
              </a>
            </div>
          </>
        ) : (
          <>
            <h1>Something went wrong</h1>
            <p className="muted">
              An unexpected error occurred. Try again — if it keeps happening, send us the code below
              and we&rsquo;ll dig in.
            </p>
            {error.digest && (
              <p className="muted" style={{ fontFamily: "ui-monospace, monospace" }}>
                error code: {error.digest}
              </p>
            )}
            <div style={{ display: "flex", flexDirection: "column", gap: 10, width: "100%" }}>
              <button className="gh" onClick={() => reset()}>
                Try again
              </button>
              <button className="gh secondary" onClick={() => window.location.reload()}>
                Reload page
              </button>
              <a className="pill" style={{ textAlign: "center" }} href="/dashboard">
                Back to dashboard
              </a>
            </div>
          </>
        )}
      </div>
    </main>
  );
}
