"use client";

import { useEffect } from "react";
import { CONSENT_EVENT, flushSignup } from "@/lib/ga-events";

/** Rendered by the dashboard layout only for the session that created the account. The sign-up lands
 * on a full page load (OAuth redirect) where this effect runs BEFORE next/script injects gtag, so poll
 * until gtag exists, and retry when the visitor accepts cookies. */
export default function SignupConversion({ userId, method }: { userId: string; method: string }) {
  useEffect(() => {
    const flush = () => flushSignup(userId, method);
    if (flush()) return;
    const started = Date.now();
    const timer = setInterval(() => {
      if (flush() || Date.now() - started > 20_000) clearInterval(timer);
    }, 250);
    window.addEventListener(CONSENT_EVENT, flush);
    return () => {
      clearInterval(timer);
      window.removeEventListener(CONSENT_EVENT, flush);
    };
  }, [userId, method]);
  return null;
}
