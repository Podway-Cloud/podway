import { createElement } from "react";

/** Accounts created before this keep "podway" (navy dark) as their default theme. */
export const LIGHT_DEFAULT_SINCE = "2026-10-27T00:00:00Z";

/**
 * Light became the default theme on 2026-10-27, for NEW users only (owner). next-themes falls back to
 * the default whenever no theme is stored, and an existing user who never picked one has nothing
 * stored — so without this they would switch to light too. For an account created before the switch,
 * this stores "podway" once, before hydration, so next-themes reads it as the user's own choice.
 * A user who already picked a theme is untouched. Server-rendered inline script: no client bundle.
 */
export default function LegacyThemePin({ createdAt }: { createdAt: string | null | undefined }) {
  if (!createdAt || Date.parse(createdAt) >= Date.parse(LIGHT_DEFAULT_SINCE)) return null;
  const js =
    "try{if(!localStorage.getItem('podway-theme')){localStorage.setItem('podway-theme','podway');" +
    "document.documentElement.setAttribute('data-theme','podway')}}catch(e){}";
  return createElement("script", { dangerouslySetInnerHTML: { __html: js } });
}
