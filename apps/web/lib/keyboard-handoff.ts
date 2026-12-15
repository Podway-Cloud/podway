/**
 * iOS Safari opens the on-screen keyboard only for a focus() made INSIDE a user gesture. The Name step
 * focuses its field after a client navigation + render — outside the tap — so the field showed a focus
 * ring and no keyboard (owner, iPhone, 2026-11-22). The known fix: in the tap itself, focus a tiny
 * off-screen proxy input (keyboard opens), then move focus to the real field when it mounts — iOS keeps
 * the keyboard up when focus moves input → input. Touch devices only; desktop keeps plain autofocus.
 */
const PROXY_ATTR = "data-keyboard-proxy";

export const isCoarsePointer = (): boolean =>
  typeof window !== "undefined" && window.matchMedia("(pointer: coarse)").matches;

/** Does this link land on the "Name it" step (the dashboard wizard, or the signed-out /start wizard)? */
export function opensNameStep(url: URL, origin: string): boolean {
  if (url.origin !== origin) return false;
  if (url.pathname === "/dashboard/pods/new") return url.searchParams.has("env");
  return url.pathname === "/start" && url.searchParams.has("app");
}

/** Synchronously (in the tap) focus an off-screen input so iOS raises the keyboard. */
export function primeKeyboard(): void {
  document.querySelector(`[${PROXY_ATTR}]`)?.remove();
  const el = document.createElement("input");
  el.setAttribute(PROXY_ATTR, "");
  el.setAttribute("aria-hidden", "true");
  el.tabIndex = -1;
  // 16px font: below that iOS zooms on focus. Fixed at the top so iOS doesn't scroll to reach it.
  el.style.cssText = "position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;font-size:16px;border:0;padding:0;";
  document.body.appendChild(el);
  el.focus();
  el.addEventListener("blur", () => el.remove(), { once: true });
  // The Name step never mounted (slow load, redirect elsewhere): drop the proxy and its keyboard.
  window.setTimeout(() => el.remove(), 8000);
}

/** True if a primed proxy still holds focus (the keyboard is up). Call right before focusing the real field. */
export const keyboardPrimed = (): boolean => document.activeElement?.hasAttribute(PROXY_ATTR) ?? false;

/** Capture-phase tap listener: prime on a plain tap of any link into the Name step. Returns a cleanup. */
export function installKeyboardHandoff(): () => void {
  const onClick = (e: MouseEvent) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const a = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
    if (!a || (a.target && a.target !== "_self") || !isCoarsePointer()) return;
    if (opensNameStep(new URL(a.href, location.href), location.origin)) primeKeyboard();
  };
  document.addEventListener("click", onClick, true);
  return () => document.removeEventListener("click", onClick, true);
}
