import { listEnvironments } from "@/lib/environments";
import { HIDDEN_APPS, catalogCopy } from "@/lib/app-catalog";
import { fetchRepoMeta } from "@/lib/github-stars";
import { isProvisioningEnabled } from "@/lib/pod-service";
import { editionOss, getCurrentUser } from "@/lib/session";
import { getPodService } from "@/lib/pod-service";
import { stripeConfigured } from "@podway/control-plane";
import { noCardRamGb } from "@podway/shared/tiers";
import { getBillingSummary } from "@/lib/billing-actions";
import { accountRamCapGb, freePodTaken } from "@/lib/account-limits";
import EnvTabs from "@/components/env-tabs";
import AppsGrid from "@/components/apps-grid";
import AppCard, { type CardEntry } from "@/components/app-card";

/**
 * The environments marketplace, split into two TABS (Workspaces default, Apps).
 * - Workspaces (kind: workspace) — open-ended coding envs, ordered A–Z with a curated lead.
 * - Apps (kind: app) — self-hosted OSS apps; fetched with GitHub meta, SORTED BY STARS, tag-filterable.
 * Cards are the presentational client `AppCard`; the star/date meta is fetched here (cached 6h) so the
 * client can sort + filter without a round-trip. (docs/plans/app-catalog/…)
 */
const FEATURED_FIRST: Record<string, number> = { "byo-project": 0, "public-project": 1 };
const featureRank = (name: string) => FEATURED_FIRST[name] ?? 99;

// Apps hidden from the catalog (owner curation). They stay baked + launchable by direct ?env= link;
// they're just not shown in the browse grid. Edit this set to show/hide an app.
// HIDDEN_APPS lives in lib/app-catalog.ts — shared with the /apps pages and the landing lineup.

/** `publicRef` set = the signed-out catalog on `/start` (landing-funnel-fixes): cards open the signed-out
 * wizard with this ref ("" = no ref). */
/** GB a viewer on the FREE path (no card, cloud billing on) can still use for free — app cards then show
 * "Free" instead of a price (create-wizard-v1). null = not on the free path (card, admin, billing off). */
export async function freeViewerGb(publicRef?: string): Promise<number | null> {
  if (editionOss() || !stripeConfigured()) return null;
  // Signed-out visitor: no card yet, and a new account (0 past the card cutoff: cards show prices).
  if (publicRef !== undefined) return noCardRamGb(publicRef || null, 0, new Date());
  const user = await getCurrentUser();
  if (!user) return null;
  const billing = await getBillingSummary().catch(() => null);
  if (!billing || billing.hasCard || billing.creditCents > 0) return null;
  if (await freePodTaken(user.id, user.email)) return null; // the next pod costs money: show prices
  const cap = await accountRamCapGb(user.id, user.email);
  if (cap === Infinity) return null;
  const used = (await getPodService().accountRamUsage(user.id, cap)).usedGb;
  return Math.max(0, cap - used);
}

export default async function EnvGallery({ publicRef }: { publicRef?: string } = {}) {
  const all = await listEnvironments();
  const freeGb = await freeViewerGb(publicRef);
  const enabled = isProvisioningEnabled();
  const showApps = !editionOss();

  // Workspaces: A–Z with the curated lead; no GitHub meta.
  const workspaces: CardEntry[] = all
    .filter((e) => e.kind === "workspace")
    .sort((a, b) => featureRank(a.name) - featureRank(b.name) || a.name.localeCompare(b.name))
    .map((e) => ({ ...e, ...catalogCopy(e), stars: null, updatedAt: null }));

  // Apps: fetch GitHub meta in parallel (cached 6h; stars still shown on the card), then sort
  // ALPHABETICALLY by display title (case-insensitive) — owner preference over stars-desc.
  const apps: CardEntry[] = (
    await Promise.all(
      all
        .filter((e) => e.kind === "app" && !HIDDEN_APPS.has(e.name))
        .map(async (e) => {
          const meta = e.sourceUrl ? await fetchRepoMeta(e.sourceUrl) : { stars: null, updatedAt: null };
          return { ...e, stars: meta.stars, updatedAt: meta.updatedAt } as CardEntry;
        }),
    )
  ).sort((a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: "base" }));

  return (
    <EnvTabs
      workspaces={
        workspaces.length === 0 ? (
          <p className="text-sm text-muted-foreground">No workspaces available yet.</p>
        ) : (
          <ul className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            {workspaces.map((w) => (
              <li key={w.name}>
                <AppCard entry={w} enabled={enabled} variant="workspace" publicRef={publicRef} />
              </li>
            ))}
          </ul>
        )
      }
      apps={showApps ? <AppsGrid apps={apps} enabled={enabled} publicRef={publicRef} freeGb={freeGb} /> : undefined}
    />
  );
}
