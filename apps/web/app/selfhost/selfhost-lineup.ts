import { POD_TIERS, type PodSize } from "@podway/shared/tiers";

/**
 * The self-host landing's app lineup — 12 apps we ACTUALLY run (each is a `kind: app` env in
 * environments/, visible in the catalog). `minSize` mirrors that env's podway.yaml `minSize` and is
 * guarded by test/selfhost-lineup.test.ts, so the starting price shown here matches the launch
 * wizard. Cards lead with the app's use; maintenance reports appear separately below.
 */
export interface LineupApp {
  slug: string; // the env name — also the /start?app= value
  name: string;
  logo: string;
  minSize: PodSize;
  benefit: string;
  replaces: string;
}

export const LINEUP: readonly LineupApp[] = [
  { slug: "ghost", name: "Ghost", logo: "/selfhost-apps/ghost.png", minSize: "mini", benefit: "Publish a site, newsletter and paid memberships.", replaces: "Substack" },
  { slug: "umami", name: "Umami", logo: "/selfhost-apps/umami.svg", minSize: "mini", benefit: "See website traffic with privacy-friendly analytics.", replaces: "Plausible" },
  { slug: "baserow", name: "Baserow", logo: "/selfhost-apps/baserow.svg", minSize: "s", benefit: "Work with your data in a collaborative spreadsheet.", replaces: "Airtable" },
  { slug: "twenty", name: "Twenty", logo: "/selfhost-apps/twenty.svg", minSize: "s", benefit: "Manage contacts, deals and customer work.", replaces: "Salesforce" },
  { slug: "listmonk", name: "Listmonk", logo: "/selfhost-apps/listmonk.svg", minSize: "mini", benefit: "Send newsletters and manage subscriber lists.", replaces: "Mailchimp" },
  { slug: "uptime-kuma", name: "Uptime Kuma", logo: "/selfhost-apps/uptime-kuma.svg", minSize: "mini", benefit: "Monitor your services and get outage alerts.", replaces: "Better Stack" },
  { slug: "vaultwarden", name: "Vaultwarden", logo: "/selfhost-apps/vaultwarden.svg", minSize: "mini", benefit: "Keep passwords and other credentials in a vault.", replaces: "Bitwarden Teams" },
  { slug: "metabase", name: "Metabase", logo: "/selfhost-apps/metabase.svg", minSize: "s", benefit: "Build dashboards and explore your data.", replaces: "Tableau" },
  { slug: "docmost", name: "Docmost", logo: "/selfhost-apps/docmost.svg", minSize: "s", benefit: "Write and share your team's documentation.", replaces: "Confluence" },
  { slug: "stirling-pdf", name: "Stirling-PDF", logo: "/selfhost-apps/stirling-pdf.svg", minSize: "s", benefit: "Edit, convert and organize PDFs.", replaces: "Adobe Acrobat Pro" },
  { slug: "actual-budget", name: "Actual Budget", logo: "/selfhost-apps/actual-budget.svg", minSize: "mini", benefit: "Track spending and plan a budget.", replaces: "YNAB" },
  { slug: "documenso", name: "Documenso", logo: "/selfhost-apps/documenso.svg", minSize: "mini", benefit: "Send documents out for e-signature.", replaces: "DocuSign" },
];

export function appPriceUsd(app: Pick<LineupApp, "minSize">): number {
  return POD_TIERS[app.minSize].monthlyUsd;
}

/** Does the app's smallest pod fit the free pod (`freeGb`, the early-access Small)? Then its card says the
 * create page's free line instead of a price (QA F02: "From $7/mo" on Twenty, "Free" on the next page). */
export function freeToStart(app: Pick<LineupApp, "minSize">, freeGb: number): boolean {
  return POD_TIERS[app.minSize].memoryGb <= freeGb;
}

/** "The tax on self-hosting" — verbatim, linked public reports (checked 2026-10-06). */
export const MAINTENANCE_REPORTS = [
  {
    quote: "Can't upgrade 6.26 to 6.27 or later because of a migration foreign key fail",
    source: "github.com/TryGhost/Ghost #27652",
    href: "https://github.com/TryGhost/Ghost/issues/27652",
  },
  {
    quote: "3.3.0 update causes invalid … errors, will not start",
    source: "github.com/umami-software/umami #4458",
    href: "https://github.com/umami-software/umami/issues/4458",
  },
  {
    quote: "After upgrading to v4 the containers fail to start.",
    source: "github.com/knadh/listmonk #2112",
    href: "https://github.com/knadh/listmonk/issues/2112",
  },
] as const;
