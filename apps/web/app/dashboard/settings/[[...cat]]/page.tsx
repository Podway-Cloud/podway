import { notFound } from "next/navigation";
import DashboardPage from "@/components/dashboard-page";
import RelayConnectCard from "@/components/relay-connect-card";
import { GithubAccountCard } from "@/components/github-account-card";
import ThemeSwitcher from "@/components/theme-switcher";
import { myRelayLive } from "@/lib/relay-actions";
import { getReminderEmails, getNightUpdate } from "@/lib/notification-actions";
import { NightUpdateCard } from "@/components/night-update-card";
import { NotificationsCard } from "@/components/notifications-card";
import { PasskeysCard } from "@/components/passkeys-card";
import { isPasskeyEnabled } from "@/lib/auth-config";
import { editionOss } from "@/lib/session";
import { type SettingsCategoryId, visibleSettingsCategories } from "@/lib/settings-categories";
import { SettingsTabs } from "@/components/settings-tabs";

export const dynamic = "force-dynamic";

/** `/dashboard/settings` → the first tab; `/dashboard/settings/<id>` → that tab; anything else → null (404). */
function pickTab(cat: string[] | undefined) {
  const tabs = visibleSettingsCategories({ oss: editionOss(), passkeys: isPasskeyEnabled() });
  if (!cat?.length) return { tabs, tab: tabs[0]! };
  const tab = cat.length === 1 ? tabs.find((x) => x.id === cat[0]) : undefined;
  return tab ? { tabs, tab } : null;
}

export async function generateMetadata({ params }: { params: Promise<{ cat?: string[] }> }) {
  const picked = pickTab((await params).cat);
  return { title: picked ? `${picked.tab.label} · Settings` : "Settings" };
}

/**
 * Account Settings: ONE page with a tab per category (lib/settings-categories.ts). Every card here applies
 * to the whole account and every pod; per-pod settings live on the pod's own Settings tab. The tab is in
 * the path (/dashboard/settings/<id>), so the old per-category links — emails, the agent's relay note —
 * open on the right tab. A category hidden in this edition 404s.
 */
export default async function SettingsPage({ params }: { params: Promise<{ cat?: string[] }> }) {
  const picked = pickTab((await params).cat);
  if (!picked) notFound();
  const ids = new Set<SettingsCategoryId>(picked.tabs.map((t) => t.id));
  // All panels render up front so switching tabs is instant (no round trip); only visible tabs fetch.
  const [reminders, nightUpdate, relay] = await Promise.all([
    getReminderEmails(),
    ids.has("updates") ? getNightUpdate() : null,
    ids.has("connections") ? myRelayLive() : null,
  ]);
  const panels: Record<SettingsCategoryId, React.ReactNode> = {
    notifications: <NotificationsCard initial={reminders} />,
    updates: nightUpdate && <NightUpdateCard initial={nightUpdate} />,
    connections: relay && (
      <>
        {/* GitHub is an owner-level connection (one per person, reused by every pod). */}
        <GithubAccountCard />
        {/* The relay stays VISIBLE (not collapsed): the agent's "a site blocked me" note links to #relay. */}
        <div className="pt-4">
          <div className="mb-2 text-[11px] font-medium uppercase tracking-[0.05em] text-muted-foreground">
            Advanced · rarely needed
          </div>
          <RelayConnectCard initial={relay} />
        </div>
      </>
    ),
    signin: <PasskeysCard />,
    appearance: (
      <section className="rounded-xl border border-border bg-card px-5 py-4">
        <div className="text-sm font-medium">Theme</div>
        <p className="mb-3 text-[12.5px] text-muted-foreground">How the dashboard looks. Only you see it.</p>
        <ThemeSwitcher />
      </section>
    ),
  };
  return (
    <DashboardPage title="Settings">
      <SettingsTabs
        tabs={picked.tabs.map((t) => ({ id: t.id, label: t.label, intro: t.intro, panel: panels[t.id] }))}
        initial={picked.tab.id}
      />
    </DashboardPage>
  );
}
