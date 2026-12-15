import type { Metadata } from "next";
import { requireAdmin } from "@/lib/access";
import DashboardShell, { type NavItem } from "@/components/dashboard-shell";

// Admin pages read "<Page> · Admin · Podway"; the bare /admin page uses the default.
// Every /admin route is per-request: the admin gate reads the session. When /admin became a bare redirect
// (2026-11-02) Next prerendered it at BUILD time with no session, so it always sent you to sign-in — a loop
// for a signed-in admin (owner report 2026-11-04). force-dynamic on the layout covers every admin segment.
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: { default: "Admin · Podway", template: "%s · Admin · Podway" },
};

const NAV: NavItem[] = [
  { href: "/admin/users", label: "Users", icon: "Users" },
  { href: "/admin/pods", label: "Pods", icon: "LayoutGrid" },
  { href: "/admin/funnel", label: "Funnel", icon: "Filter" },
  { href: "/admin/billing", label: "Billing", icon: "CreditCard" },
  { href: "/admin/revenue", label: "Revenue", icon: "CircleDollarSign" },
  { href: "/admin/incidents", label: "Incidents", icon: "TriangleAlert" },
  { href: "/admin/reports", label: "Bug reports", icon: "Bug" },
  { href: "/admin/boxes", label: "Boxes", icon: "Boxes" },
  { href: "/admin/images", label: "Images", icon: "HardDrive" },
  { href: "/admin/skills", label: "Skills", icon: "Sparkles" },
  { href: "/admin/fetch-memory", label: "Fetch memory", icon: "Globe" },
  { href: "/admin/relay", label: "Relays", icon: "Radio" },
  { href: "/admin/experiments", label: "Experiments", icon: "ChartNoAxesCombined" },
  { href: "/dashboard", label: "Back to app", icon: "ArrowLeft" },
];

/**
 * Backoffice shell — the same sidebar chrome as the user dashboard, but gated
 * to admins and carrying the admin menu. Auth is enforced here so every
 * /admin/* route is protected by the layout, not page-by-page.
 */
export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const user = await requireAdmin();
  return (
    <DashboardShell userName={user.name} nav={NAV} homeHref="/admin/users">
      {children}
    </DashboardShell>
  );
}
