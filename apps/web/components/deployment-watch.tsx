"use client";

import { useEffect } from "react";

const EVERY_MS = 5 * 60_000;
/** A stale tab you are looking at reloads only after this long with no input from you. */
const IDLE_MS = 2 * 60_000;
const POS_KEY = "podway:reload-pos";

/** Someone is typing (a chat draft, a form): reloading now would throw their text away — wait. */
type Focused = { tagName: string; isContentEditable?: boolean; textContent?: string | null; value?: string } | null;
export function typing(el: Focused): boolean {
  if (!el) return false;
  if (el.isContentEditable) return (el.textContent ?? "").trim() !== "";
  return (el.tagName === "INPUT" || el.tagName === "TEXTAREA") && (el.value ?? "").trim() !== "";
}

/** Any field the owner typed into that still holds text. Checked even when the tab is hidden: "copy the
 * key name, switch to my notes for the value, come back" lost the half-filled secret every deploy (owner,
 * 2026-11-20). The fields are the ones a real `input` event hit — NOT value !== defaultValue: React keeps
 * a controlled input's value attribute (defaultValue) in sync with its value, so that test never saw a
 * draft (owner, 2026-11-22). A field saved and cleared, or removed from the page, stops holding the reload. */
type Field = { isConnected: boolean; type?: string; readOnly?: boolean; value?: string; isContentEditable?: boolean; textContent?: string | null };
export function hasDraft(fields: Iterable<Field>): boolean {
  for (const f of fields) {
    if (!f.isConnected || f.readOnly) continue; // a disabled field mid-save still holds the text
    if (["hidden", "checkbox", "radio", "submit", "button", "file", "range", "color"].includes(f.type ?? "")) continue;
    if (((f.isContentEditable ? f.textContent : f.value) ?? "").trim() !== "") return true;
  }
  return false;
}

/** When a stale tab may reload without costing the owner their place. */
export function mayReload(s: { hidden: boolean; idleMs: number; typing: boolean; dialogOpen: boolean; draft?: boolean }): boolean {
  if (s.draft) return false; // a reload would throw away what they typed; wait until it is saved or cleared
  if (s.hidden) return true; // nobody is looking; the position is restored on return
  return s.idleMs >= IDLE_MS && !s.typing && !s.dialogOpen;
}

// The dashboard shell scrolls <main>, not the window (dashboard-shell.tsx); other pages scroll the window.
const scroller = (): HTMLElement => document.querySelector("main") ?? (document.scrollingElement as HTMLElement);

/**
 * Reloads a tab whose page came from an older deploy. Next's deploymentId already hard-reloads on a
 * NAVIGATION, but a tab that only polls (the cockpit, the pods list) calls server actions that the new
 * build no longer has — Next throws UnrecognizedActionError there, it does not reload. So: when the tab
 * becomes visible, and every 5 min while it is, compare the page's id with the server's.
 *
 * A difference does NOT reload on the spot — that threw the owner out of whatever they were doing, up to
 * six times a deploy-heavy day (owner, 2026-11-16: "the cockpit reloads while I'm in it, I lose my
 * position"). It reloads at the next moment nobody is looking: the tab goes hidden, or 2 min pass with
 * no input, nothing typed and no dialog open. The scroll position is saved first and restored after, and
 * the cockpit's tab is already in the URL (?tab=), so coming back lands where you were.
 */
export default function DeploymentWatch() {
  useEffect(() => {
    restorePosition();
    // Inlined by Next at build time from next.config deploymentId (the <html data-dpl-id> attribute does
    // not survive hydration, so it can't be read here).
    const mine = process.env.NEXT_DEPLOYMENT_ID;
    if (!mine) return; // dev / no deploymentId
    let busy = false;
    let stale = false;
    let lastInput = Date.now();
    const typed = new Set<Field>(); // every field the owner has typed into (see hasDraft)
    const onTyped = (e: Event) => void typed.add(e.target as unknown as Field);
    const reloadIfQuiet = () => {
      if (!stale) return;
      for (const f of typed) if (!f.isConnected) typed.delete(f); // gone from the page: let it be collected
      const ok = mayReload({
        hidden: document.visibilityState === "hidden",
        idleMs: Date.now() - lastInput,
        typing: typing(document.activeElement as Focused),
        dialogOpen: !!document.querySelector('[role="dialog"],[role="alertdialog"]'),
        draft: hasDraft(typed),
      });
      if (!ok) return;
      try {
        sessionStorage.setItem(POS_KEY, JSON.stringify({ path: location.pathname + location.search, y: scroller().scrollTop }));
      } catch {
        // storage blocked: still reload, just without the position
      }
      window.location.reload();
    };
    const check = async () => {
      if (busy || stale || document.visibilityState !== "visible") return;
      busy = true;
      try {
        const r = await fetch("/api/version", { cache: "no-store" });
        const { id } = (await r.json()) as { id: string | null };
        if (id && id !== mine) stale = true;
      } catch {
        // offline or mid-deploy: try again on the next tick
      } finally {
        busy = false;
      }
    };
    const onVisibility = () => (document.visibilityState === "hidden" ? reloadIfQuiet() : void check());
    const onInput = () => (lastInput = Date.now());
    const inputs = ["pointerdown", "keydown", "wheel", "touchstart", "scroll"] as const;
    for (const e of inputs) window.addEventListener(e, onInput, { capture: true, passive: true });
    const t = window.setInterval(() => void check(), EVERY_MS);
    const q = window.setInterval(reloadIfQuiet, 10_000);
    document.addEventListener("visibilitychange", onVisibility);
    document.addEventListener("input", onTyped, { capture: true });
    return () => {
      document.removeEventListener("input", onTyped, { capture: true });
      for (const e of inputs) window.removeEventListener(e, onInput, { capture: true });
      window.clearInterval(t);
      window.clearInterval(q);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);
  return null;
}

/** After a deploy reload: put the page back where it was. Content (the cockpit's lists) streams in
 * after hydration, so keep re-applying until the page is tall enough — and stop if the user scrolls. */
function restorePosition() {
  let saved: { path: string; y: number } | null = null;
  try {
    saved = JSON.parse(sessionStorage.getItem(POS_KEY) ?? "null");
    sessionStorage.removeItem(POS_KEY);
  } catch {
    return;
  }
  if (!saved || saved.path !== location.pathname + location.search || !(saved.y > 0)) return;
  const y = saved.y;
  let stop = false;
  const cancel = () => (stop = true);
  for (const e of ["pointerdown", "keydown", "wheel", "touchstart"]) window.addEventListener(e, cancel, { once: true, capture: true });
  let tries = 0;
  const apply = () => {
    if (stop) return;
    if (document.visibilityState === "hidden") {
      document.addEventListener("visibilitychange", apply, { once: true }); // reloaded in the background
      return;
    }
    const el = scroller();
    el.scrollTop = y;
    if (Math.abs(el.scrollTop - y) > 2 && ++tries < 50) window.setTimeout(apply, 100); // ≤ 5s for content to arrive
  };
  apply();
}
