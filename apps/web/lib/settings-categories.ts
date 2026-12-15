/**
 * Account Settings is ONE page with a tab per category, in this order; the tab is in the path
 * (/dashboard/settings/<id>, the bare URL opens the first). Feeds app/dashboard/settings/[[...cat]]/page.tsx.
 *
 * Edition handling: a category whose every card is cloud-only is HIDDEN on self-host rather than shown
 * empty — Updates (night auto-update is a cloud feature) and Connections (the relay and the account-level
 * GitHub connection are cloud-only). Sign-in shows only where passkeys are enabled.
 */
export const SETTINGS_CATEGORIES = [
  { id: "notifications", label: "Notifications", intro: "What we email you about. Your agent and the dashboard remind you too." },
  { id: "updates", label: "Updates", intro: "New Podway versions bring fixes and features. Choose how your pods get them." },
  { id: "connections", label: "Connections", intro: "Accounts and networks your pods can use. Connect once; every pod reuses it." },
  { id: "signin", label: "Sign-in", intro: "How you get into Podway." },
  { id: "appearance", label: "Appearance", intro: "How the dashboard looks to you." },
] as const;

export type SettingsCategoryId = (typeof SETTINGS_CATEGORIES)[number]["id"];

export function visibleSettingsCategories({ oss, passkeys }: { oss: boolean; passkeys: boolean }) {
  return SETTINGS_CATEGORIES.filter((c) => {
    if (c.id === "updates" || c.id === "connections") return !oss;
    if (c.id === "signin") return passkeys;
    return true;
  });
}

export const settingsHref = (id: SettingsCategoryId) => `/dashboard/settings/${id}`;
/** Where an agent's "a site blocked me" note should send the owner. */
export const RELAY_SETTINGS_HREF = `${settingsHref("connections")}#relay`;
