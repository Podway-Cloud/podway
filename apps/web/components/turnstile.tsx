"use client";

import { useEffect, useRef } from "react";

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

const SCRIPT = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";

/**
 * Cloudflare Turnstile for the sign-in buttons (bot defense, 2026-12-20). Managed mode, `interaction-only`: most
 * people never see it; a suspicious visitor gets a checkbox in `slot`. `getToken()` resolves with a fresh
 * single-use token (waiting for the challenge if it is still running) and arms the next one. The server
 * (better-auth captcha plugin) verifies it. No site key ⇒ inert: getToken() resolves undefined.
 */
export function useTurnstile(siteKey: string | undefined) {
  const slot = useRef<HTMLDivElement>(null);
  const widget = useRef<string | null>(null);
  const token = useRef<string | null>(null);
  const waiters = useRef<((t: string | undefined) => void)[]>([]);

  useEffect(() => {
    if (!siteKey || !slot.current) return;
    const el = slot.current;
    let cancelled = false;
    const mount = () => {
      if (cancelled || !window.turnstile || widget.current) return;
      widget.current = window.turnstile.render(el, {
        sitekey: siteKey,
        appearance: "interaction-only",
        action: "signin",
        callback: (t: string) => {
          token.current = t;
          for (const w of waiters.current.splice(0)) w(t);
        },
        "expired-callback": () => (token.current = null),
      });
    };
    if (window.turnstile) mount();
    else {
      let s = document.querySelector<HTMLScriptElement>(`script[src="${SCRIPT}"]`);
      if (!s) {
        s = document.createElement("script");
        s.src = SCRIPT;
        s.async = true;
        document.head.appendChild(s);
      }
      s.addEventListener("load", mount);
    }
    return () => {
      cancelled = true;
      if (widget.current) window.turnstile?.remove(widget.current);
      widget.current = null;
    };
  }, [siteKey]);

  async function getToken(): Promise<string | undefined> {
    if (!siteKey) return undefined;
    // A challenge that never finishes (blocked script, offline) gives up after 15 s: the server then refuses
    // and the form says sign-in could not start, instead of a button that spins forever.
    const t = token.current ?? (await new Promise<string | undefined>((resolve) => {
      waiters.current.push(resolve);
      setTimeout(() => resolve(undefined), 15_000);
    }));
    // Single use: clear it and start the next challenge so a retry has a fresh token.
    token.current = null;
    if (widget.current) window.turnstile?.reset(widget.current);
    return t;
  }

  return { slot, getToken };
}
