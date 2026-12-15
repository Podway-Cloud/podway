/**
 * Typing into the pod's browser from a phone (remote sign-in viewer). Mobile keyboards don't send
 * reliable key events (Android reports "Unidentified"), so the viewer mirrors a normal <input> and
 * turns each CHANGE of its text into X11 keysyms — which also makes paste, autocorrect and saved
 * passwords work.
 */
export const XK = { Return: 0xff0d, BackSpace: 0xff08, Tab: 0xff09 } as const;

/** X11 keysym for one character: Latin-1 maps 1:1, everything else is the Unicode keysym range. */
export function keysymFor(ch: string): number {
  const cp = ch.codePointAt(0) ?? 0;
  return (cp >= 0x20 && cp <= 0x7e) || (cp >= 0xa0 && cp <= 0xff) ? cp : 0x01000000 | cp;
}

/** The keys that turn the remote field's text from `prev` into `next`: backspace past the common
 * prefix, then type the rest. */
export function editKeys(prev: string, next: string): number[] {
  const a = [...prev];
  const b = [...next];
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  return [...Array(a.length - i).fill(XK.BackSpace), ...b.slice(i).map(keysymFor)];
}

/** Keys that never change the input's text but must reach the pod. */
export function specialKeysym(key: string): number | null {
  return key === "Enter" ? XK.Return : key === "Tab" ? XK.Tab : null;
}

/** Cmd+V (Mac) or Ctrl+V. Ctrl+Alt is AltGr on Windows keyboards — that types a character. */
export function isPasteShortcut(e: { key: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean }): boolean {
  return e.key.toLowerCase() === "v" && (e.metaKey || e.ctrlKey) && !e.altKey;
}

/** The keys that type pasted text into the pod: characters as keysyms, line breaks as Return, tabs as Tab.
 * Typed rather than synced through the VNC clipboard: it is the same path the typing box already
 * proves works, and needs nothing from the pod's X selection. */
export function pasteKeys(text: string): number[] {
  return [...text.replace(/\r\n?/g, "\n")].map((c) => (c === "\n" ? XK.Return : c === "\t" ? XK.Tab : keysymFor(c)));
}

/** Remote screens bigger than this are just more pixels to push over a phone connection (and the
 * pod clamps to 1920 anyway — staying under it keeps the aspect ratio the viewer asked for). */
export const MAX_REMOTE_WIDTH = 1280;
export const MAX_REMOTE_HEIGHT = 1920;

/** Chrome on Linux never makes a window narrower than about 500 DIPs. A narrower window is drawn 500
 * wide anyway, so on a 390-point phone the right side of the page was cut off (seen on test:2,
 * 2026-11-02). The scale Chrome renders at is lowered so the window is at least this wide. */
export const MIN_CHROME_WIDTH = 500;

/** The remote screen for a viewer of `cssW`×`cssH`: device pixels, capped (never below 1:1), with the
 * scale Chrome renders at (so the window is w/s × h/s DIPs, at least MIN_CHROME_WIDTH wide when it can be). */
export function remoteScreen(cssW: number, cssH: number, dpr: number): { w: number; h: number; s: number } {
  const fit = Math.max(1, Math.min(dpr || 1, MAX_REMOTE_WIDTH / Math.max(cssW, 1), MAX_REMOTE_HEIGHT / Math.max(cssH, 1)));
  const w = Math.round(cssW * fit);
  const h = Math.round(cssH * fit);
  const s = Math.max(1, Math.min(fit, w / MIN_CHROME_WIDTH));
  return { w, h, s: Math.floor(s * 100) / 100 };
}
