"use client";

import { useEffect, useState, type CSSProperties } from "react";

/**
 * Where the visible area sits inside the layout viewport. iOS Safari doesn't shrink the layout viewport
 * for the on-screen keyboard, so a `position: fixed; bottom: 0` sheet ends up UNDER it. `bottom` is how
 * far the keyboard (plus any iOS scroll of the layout viewport) eats into the bottom; `height` is what's
 * left visible.
 */
export function viewportInsets(innerHeight: number, vvHeight: number, vvOffsetTop: number): { bottom: number; height: number } {
  return { bottom: Math.max(0, Math.round(innerHeight - vvHeight - vvOffsetTop)), height: Math.round(vvHeight) };
}

/**
 * While `active`, track window.visualViewport and return `--vv-top` / `--vv-bottom` / `--vv-height` CSS
 * variables (px) so a dialog can centre in, or a bottom sheet dock to, the area above the keyboard.
 * Every Dialog/AlertDialog content gets these from the primitive (components/ui/dialog, alert-dialog).
 * Undefined when inactive or unsupported, so the element's CSS fallbacks apply.
 */
export function useVisualViewportVars(active: boolean): CSSProperties | undefined {
  const [vars, setVars] = useState<CSSProperties>();
  useEffect(() => {
    const vv = window.visualViewport;
    if (!active || !vv) return setVars(undefined);
    const update = () => {
      const { bottom, height } = viewportInsets(window.innerHeight, vv.height, vv.offsetTop);
      setVars({ "--vv-top": `${Math.round(vv.offsetTop)}px`, "--vv-bottom": `${bottom}px`, "--vv-height": `${height}px` } as CSSProperties);
    };
    update();
    vv.addEventListener("resize", update);
    vv.addEventListener("scroll", update);
    return () => {
      vv.removeEventListener("resize", update);
      vv.removeEventListener("scroll", update);
    };
  }, [active]);
  return vars;
}
