"use client";

import { useEffect, useRef } from "react";
import { track } from "@/lib/track";

type TurnstileApi = {
  render: (el: HTMLElement, opts: Record<string, unknown>) => string;
  reset: (id: string) => void;
  remove: (id: string) => void;
};
declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

const HOST = "https://challenges.cloudflare.com/";
const SCRIPT = `${HOST}turnstile/v0/api.js?render=explicit`;
/**
 * The longest a sign-in click waits for a token. One second was too short: 78 of 88 sign-ins had none (23-26 Dec
 * 2026). A check that already failed is not waited for at all.
 */
const WAIT_MS = 3000;

/**
 * Cloudflare Turnstile behind the GitHub/Google buttons, as a signal only (owner, 2026-12-23): it never blocks or
 * changes the sign-in. `getToken()` resolves with a single-use token if there is one within WAIT_MS, else
 * undefined, and never rejects; the server notes the outcome on a new account. `slot` is empty until Cloudflare wants
 * a click; then its checkbox shows there, and the visitor may ignore it. No site key ⇒ inert: nothing loads.
 */
export function useTurnstile(siteKey: string | undefined) {
  const slot = useRef<HTMLDivElement>(null);
  const widget = useRef<string | null>(null);
  const token = useRef<string | null>(null);
  const failed = useRef(false);
  /** Why there is no token yet: sent with a sign-in that has none, so the misses can be explained. */
  const why = useRef("loading");
  const waiters = useRef<((t: string | undefined) => void)[]>([]);

  useEffect(() => {
    if (!siteKey || !slot.current) return;
    const el = slot.current;
    let cancelled = false;
    const settle = (t: string | undefined) => {
      failed.current = !t;
      if (t) token.current = t;
      for (const w of waiters.current.splice(0)) w(t);
    };
    const mount = () => {
      if (cancelled || widget.current) return;
      why.current = "running";
      try {
        // Throws when a blocker answered with an empty script (no window.turnstile).
        widget.current = window.turnstile!.render(el, {
          sitekey: siteKey,
          appearance: "interaction-only",
          action: "signin",
          callback: (t: string) => settle(t),
          "expired-callback": () => (token.current = null),
          // Without a handler that returns true, Turnstile THROWS its errors (the "Script error." reports).
          "before-interactive-callback": () => (why.current = "wants a click"),
          "error-callback": (code?: string) => {
            why.current = `error ${String(code).slice(0, 12)}`;
            settle(undefined);
            return true;
          },
          "unsupported-callback": () => {
            why.current = "unsupported browser";
            settle(undefined);
            return true;
          },
        });
      } catch {
        settle(undefined);
      }
    };
    // Anything the third-party script still throws is not a Podway error: keep it out of error reporting. The
    // script is loaded with CORS so its errors carry their file name instead of a bare "Script error.".
    const swallow = (e: ErrorEvent | PromiseRejectionEvent) => {
      const from = "reason" in e ? String((e.reason as Error | undefined)?.stack) : e.filename;
      if (!from?.includes(HOST)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      settle(undefined);
    };
    window.addEventListener("error", swallow, true);
    window.addEventListener("unhandledrejection", swallow, true);
    let s: HTMLScriptElement | null = null;
    const blocked = () => {
      s?.remove(); // so a later visit to this page tries again
      why.current = "script blocked";
      if (!cancelled) settle(undefined);
    };
    if (window.turnstile) mount();
    else {
      s = document.querySelector<HTMLScriptElement>(`script[src="${SCRIPT}"]`);
      if (!s) {
        s = document.createElement("script");
        s.src = SCRIPT;
        s.async = true;
        s.crossOrigin = "anonymous";
        document.head.appendChild(s);
      }
      s.addEventListener("load", mount);
      s.addEventListener("error", blocked);
    }
    return () => {
      cancelled = true;
      window.removeEventListener("error", swallow, true);
      window.removeEventListener("unhandledrejection", swallow, true);
      s?.removeEventListener("load", mount);
      s?.removeEventListener("error", blocked);
      try {
        if (widget.current) window.turnstile?.remove(widget.current);
      } catch {
        /* third-party cleanup */
      }
      widget.current = null;
    };
  }, [siteKey]);

  async function getToken(): Promise<string | undefined> {
    if (!siteKey) return undefined;
    let t = token.current ?? undefined;
    if (!t && !failed.current) {
      t = await new Promise<string | undefined>((resolve) => {
        waiters.current.push(resolve);
        setTimeout(() => resolve(undefined), WAIT_MS);
      });
    }
    if (t) {
      // Single use: start the next challenge so a retry has a fresh token.
      token.current = null;
      try {
        if (widget.current) window.turnstile?.reset(widget.current);
      } catch {
        /* the token we have is still good */
      }
    }
    else track("signin_bot_check_miss", { why: why.current });
    return t;
  }

  return { slot, getToken };
}
