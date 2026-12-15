import { accountProviderIds } from "@/lib/access";
import { isSignupSession, signupMethod } from "@/lib/ga-events";
import { editionOss, requireUser } from "@/lib/session";
import { billingNavVisible } from "@/lib/account-limits";
import DashboardShell, { type NavItem } from "@/components/dashboard-shell";
import DelinquencyBanner from "@/components/delinquency-banner";
import { linkCurrentLandingAttribution } from "@/lib/landing-experiment-attribution";
import { recordDay2Visit } from "@/lib/day2-visit";
import { chatwootConfig, supportIdentityHash } from "@/lib/support-identity";
import SignupConversion from "@/components/signup-conversion";
import TimezoneLearner from "@/components/timezone-learner";
import LegacyThemePin from "@/components/legacy-theme-pin";

/**
 * Dashboard shell: a sidebar (logo, nav, bottom user menu) around the page
 * content. Fetches the user here so the sidebar persists across dashboard
 * routes without each page re-rendering it.
 */
export default async function DashboardLayout({ children }: { children: React.ReactNode }) {
  const user = await requireUser();
  const oss = editionOss();
  // Cloud marketing attribution — no place in a single-tenant self-host install (and it
  // hits landing-experiment tables that aren't part of the OSS surface).
  if (!oss) await linkCurrentLandingAttribution(user.id);
  // Activation funnel: the first visit 20 h+ after sign-up (cloud only, like the attribution above).
  if (!oss) await recordDay2Visit(user.id, user.createdAt);

  // Billing is cloud-only (self-host has no per-pod billing; the page 404s in OSS) — hide the nav
  // item there too. The section divider sits above the account group: on Billing when present, else
  // on Settings.
  // Free path (create-wizard-v1): a no-card account whose pods all fit the free allowance sees no
  // "Billing" item — nothing there applies to them yet. It appears once they add a card or exceed it.
  // GA sign_up / Ads conversion: only the session that CREATED the account (every post-sign-up landing
  // is a dashboard page), never a returning sign-in.
  const newSignup = !oss && isSignupSession(user.createdAt, user.sessionCreatedAt, Date.now());
  const method = newSignup ? signupMethod(await accountProviderIds(user.id)) : null;
  const showBilling = !oss && (await billingNavVisible(user.id));
  const nav: NavItem[] = [
    { href: "/dashboard", label: "Pods", icon: "LayoutGrid", exact: true },
    { href: "/dashboard/create", label: "Create a pod", icon: "SquarePlus" },
    // Agents chat (/dashboard/chat) is hidden from the menu (owner, 2026-12-07); the route still works.
    ...(!showBilling
      ? []
      : [{ href: "/dashboard/billing", label: "Billing", icon: "CreditCard", sectionBreak: true } as NavItem]),
    // One item: Settings is a single page with tabs on top (app/dashboard/settings/[[...cat]]).
    { href: "/dashboard/settings", label: "Settings", icon: "Settings", sectionBreak: !showBilling },
  ];
  // QueryProvider now lives in the ROOT layout (app/layout.tsx) so it covers every route, not just
  // this one — see the note there. Don't re-add it here.
  return (
    <>
    <LegacyThemePin createdAt={user.createdAt} />
    <DashboardShell
      userName={user.name}
      userId={user.id}
      supportIdentityHash={supportIdentityHash(user.id) ?? undefined}
      supportChat={!oss && chatwootConfig() !== null}
      nav={nav}
    >
      <DelinquencyBanner ownerId={user.id} />
      {!oss && <TimezoneLearner />}
      {method && <SignupConversion userId={user.id} method={method} />}
      {children}
    </DashboardShell>
    </>
  );
}
