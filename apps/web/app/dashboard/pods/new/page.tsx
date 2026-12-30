import { redirect } from "next/navigation";
import { catalogCopy } from "@/lib/app-catalog";
import { getEnvironmentDetail } from "@/lib/environments";
import { getPodService, isProvisioningEnabled, hostCapacity, incusBoxList } from "@/lib/pod-service";
import { isAdmin } from "@/lib/access-rules";
import LaunchConfigure from "@/components/launch-configure";
import DashboardPage from "@/components/dashboard-page";
import HideSupportChat from "@/components/hide-support-chat";
import { editionOss, requireUser } from "@/lib/session";
import { getBillingSummary } from "@/lib/billing-actions";
import { accountRamCapGb, freePodTaken } from "@/lib/account-limits";
import { accountFreePodGb, accountMeta, accountOffer } from "@/lib/attribution";
import { FREE_POD_OFFERS } from "@podway/shared";
import { sanitizeRef } from "@podway/shared";
import { POD_SIZES, freePodNeedsCard, type PodSize } from "@podway/shared/tiers";
import { agreementIdFrom, getLandingAgreement } from "@/lib/landing-agreement-store";
import { catalogIntro } from "@/components/catalog-intro";

export const dynamic = "force-dynamic";

/**
 * Step 1 of the launch flow: configure. On Create it navigates to the pod's
 * durable setup page (/dashboard/pods/<slug>), where every step is a reflection
 * of DB state (docs/runbooks/pod-launch-wizard-plan.md). Reached from a catalog tile with
 * ?env=<name>.
 */
export const metadata = { title: "New pod" };

export default async function NewPodPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await requireUser();
  // A repeated key (?env=a&env=b) arrives as an array; take the first value (same crash as /start, 2026-12-21).
  const sp = await searchParams;
  const one = (k: string): string | undefined => (Array.isArray(sp[k]) ? (sp[k] as string[])[0] : (sp[k] as string | undefined));
  const [env, step, from, rawRef, rawName, rawSize, rawAgreement, go] = ["env", "step", "from", "ref", "name", "size", "agreement", "go"].map(one);
  if (!env) redirect("/dashboard/create");
  const detail = await getEnvironmentDetail(env);
  if (!detail) redirect("/dashboard/create");
  // Deep-link create (deeplink-onboarding, /start): pre-generate a pod name so the wizard opens
  // fully prefilled. Create is sent by itself only after a "Sign in and create" tap (go=1 + the saved
  // draft from before sign-in); otherwise the user confirms. `ref` is the attribution source active for THIS launch, carried through to
  // launchPod; re-sanitized here since it arrived over a URL.
  const deeplink = from === "deeplink";
  // Friendly, app-based default the user recognises ("my Baserow"), not a random slug — and the
  // wizard focuses + selects it so they can just type a new name. The durable pod slug is still
  // generated server-side at create; this is only the display name.
  // Deep link may preset a pod name (?name=…); otherwise the friendly "my <app>" default. Light
  // sanitize (trim/collapse-whitespace/cap) — the wizard + launchPod validate on submit.
  const presetName = rawName?.trim().replace(/\s+/g, " ").slice(0, 60);
  // Every create path, not only deep links: an empty required name kept Next grey until the visitor
  // typed something (launch-readiness test on podway.io, 2026-10-13).
  const copy = catalogCopy(detail);
  // A signed landing agreement (landing-agreement spec) names the pod after its role.
  const agreementId = agreementIdFrom(rawAgreement);
  const signedTitle = agreementId ? (await getLandingAgreement(agreementId).catch(() => null))?.agreement.title : undefined;
  const initialName = presetName || signedTitle || copy.podName;
  const ref = sanitizeRef(rawRef);
  // A pricing card / campaign link can preselect a size (?size=m). Validate against the tier list;
  // LaunchConfigure floors it to the env's minSize. Unknown ⇒ ignored (env default stands).
  const initialSize = (POD_SIZES as readonly string[]).includes(rawSize ?? "")
    ? (rawSize as PodSize)
    : undefined;
  // The account's RAM budget (GB), so the wizard can show the cost + free memory and block a
  // launch that won't fit BEFORE the user fills everything in. Admins are unbounded; a user WITH a
  // card gets the higher carded budget (they pay per pod beyond their free credit).
  const ramCap = await accountRamCapGb(user.id, user.email);
  const ram = await getPodService().accountRamUsage(user.id, ramCap);
  // Self-host: the real Docker host's CPU/RAM + what running pods have reserved, so the
  // size step can show free capacity instead of cloud tiers. null in cloud (unused there).
  const oss = editionOss();
  const capacity = oss ? await hostCapacity() : null;
  // Cloud cost-at-create (billing-ux): show the chosen size's price against the owner's free credit
  // on the Review step. `getBillingSummary()` is null when billing is off — then the wizard shows the
  // advertised signup-credit figure and no card prompt. Self-host has no per-pod price.
  const billing = oss ? null : await getBillingSummary();
  // Card cutoff (shared/tiers.ts freePodNeedsCard): a no-card account created after it runs nothing until
  // it adds a card; the wizard says "Add a card to start your free pod" and shows that pod as free.
  const cardRequired =
    !!billing && !billing.hasCard && billing.creditCents <= 0 && (await accountMeta(user.id)
      .then((m) => freePodNeedsCard(m.createdAt, m.offer))
      .catch(() => false));

  return (
    <DashboardPage
      backHref={detail.kind === "app" ? "/dashboard/create?tab=apps" : "/dashboard/create"}
      backLabel="Create a pod"
      title={`New pod — ${copy.title}`}
      intro={detail.kind === "app" ? catalogIntro(detail.descriptionLong) : undefined}
    >
      {/* On a phone the fixed support launcher sits on top of the wizard's sticky Next/Create
          button; hide it on small screens only (desktop keeps it). */}
      <HideSupportChat mobileOnly />
      <LaunchConfigure
        env={detail.name}
        secrets={detail.secrets}
        byoRepo={detail.byoRepo}
        publicRepo={detail.publicRepo}
        minSize={detail.minSize}
        sizeNote={detail.sizeNote}
        appName={detail.kind === "app" ? detail.title : undefined}
        agentIds={detail.agentIds}
        enabled={isProvisioningEnabled()}
        initialStep={step}
        ram={{ used: ram.usedGb, cap: ramCap, unlimited: ramCap === Infinity }}
        oss={oss}
        capacity={capacity}
        initialName={initialName}
        initialSize={initialSize}
        deeplink={deeplink}
        // Design A: back from "Sign in and create" — the wizard sends the saved draft once, no second tap.
        autoCreate={deeplink && go === "1"}
        refSource={ref ?? undefined}
        agreementId={agreementId ?? undefined}
        billingEnabled={billing !== null}
        creditCents={billing?.creditCents ?? 0}
        hasCard={billing?.hasCard ?? false}
        cardsPaused={billing?.cardsPaused ?? null}
        freePodTaken={await freePodTaken(user.id, user.email)}
        // A no-card account's cap IS its free-in-alpha budget (one Mini; one Small for an email-* lead).
        // A carded (or credited) account keeps its grandfathered free pod (billing.ts syncSubscription →
        // freePodGb) — its higher cap is NOT free.
        freeRamGb={
          ramCap === Infinity ? 0 : cardRequired || billing?.hasCard || (billing?.creditCents ?? 0) > 0 ? await accountFreePodGb(user.id).catch(() => 0) : ramCap
        }
        cardRequired={cardRequired}
        // Admin-only box pin (multi-box-us): only with a second box, to put test pods on it. The action re-checks.
        boxes={ramCap === Infinity && isAdmin(user.email) && user.emailVerified && incusBoxList().length > 1 ? incusBoxList() : undefined}
        freeOffer={await (async () => {
          const o = oss ? null : await accountOffer(user.id).catch(() => null);
          return o && Object.hasOwn(FREE_POD_OFFERS, o) ? FREE_POD_OFFERS[o] : undefined;
        })()}
      />
    </DashboardPage>
  );
}
