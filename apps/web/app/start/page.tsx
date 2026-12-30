import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { HIDDEN_APPS, catalogCopy } from "@/lib/app-catalog";
import { getCurrentUser, editionOss } from "@/lib/session";
import { getEnvironmentDetail } from "@/lib/environments";
import { recordFirstTouchRef, claimOffer, applyRefCookie } from "@/lib/attribution";
import { sanitizeRef, FREE_POD_OFFERS } from "@podway/shared";
import { FREE_OFFER } from "@/lib/free-offer";
import { agreementIdFrom, getLandingAgreement } from "@/lib/landing-agreement-store";

import { POD_SIZES, CARDED_RAM_GB, freePodGb, freePodNeedsCard, noCardRamGb, type PodSize } from "@podway/shared/tiers";
import { billingMockCharges, stripeConfigured } from "@podway/control-plane";
import LaunchConfigure from "@/components/launch-configure";
import DashboardPage from "@/components/dashboard-page";
import EnvGallery from "@/components/env-gallery";
import { isProvisioningEnabled } from "@/lib/pod-service";
import Image from "next/image";
import Link from "next/link";
import { DARK_LOGOS } from "@/lib/catalog-tags";
import { hostApp } from "@/lib/host-pages";

export const dynamic = "force-dynamic";

/** The env a size-only deep link (pricing card, no app) launches: a blank bring-your-own-repo
 * workspace at the chosen size. */
const SIZE_ONLY_ENV = "byo-project";

/**
 * The deep-link entry (deeplink-onboarding): `/start?app=<slug>&ref=<source>`. One link for
 * outreach (affiliate links, warm intros, a Show-HN clip) that preselects a catalog app and
 * captures the referral source — the branch (signed in vs not) is invisible to the visitor.
 *
 * - `app` is validated against the catalog; unknown/absent falls back to the normal catalog —
 *   NEVER an error page, and NEVER a launch on its own: a pod is created only after an explicit
 *   click — the signed-out "Sign in and create" counts; the wizard then sends it once (go=1).
 * - `tab=apps` puts the apps first on the public catalog, including after sign-in; without it, workspaces.
 * - `all=1` opens the FULL catalog for a new user too (no first-pod picker), including after sign-in.
 * - Unauthenticated → sign-in first, carrying `app`+`ref` via the sign-in flow's OWN
 *   round-tripped state: `next=/start?app=…&ref=…` becomes better-auth's `callbackURL`, which
 *   is what GitHub's OAuth `state` round-trips back — so the selection survives the redirect
 *   without a bare query param riding along (see signin-experience delta). Landing back here,
 *   now authenticated, re-enters this same handler.
 * - Authenticated → first-touch `ref` is recorded on the account (cloud only; never overwritten
 *   — see lib/attribution.ts), then straight to the create wizard, PREFILLED for `app`.
 */
// A create flow, not a landing: many ?app=/&ref= variants are linked from the site. Keep it out of the
// index but let crawlers follow its links (SEO audit, 2026-10-25). Not blocked in robots.txt on purpose.
export const metadata: Metadata = { robots: { index: false, follow: true } };

export default async function StartPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  // A repeated key (?app=a&app=b) arrives as an array; take the first value (a crash, 2026-12-21).
  const sp = await searchParams;
  const one = (k: string): string | undefined => (Array.isArray(sp[k]) ? (sp[k] as string[])[0] : (sp[k] as string | undefined));
  const [app, rawRef, rawName, rawSize, rawTab, rawAll, rawAgreement, remote_signin, go] = ["app", "ref", "name", "size", "tab", "all", "agreement", "remote_signin", "go"].map(one);
  // "Sign in through your pod" (agent-credentials): carried through sign-in and into the wizard.
  const remoteSignin = remote_signin === "1";
  // The landing agreement the visitor signed (landing-agreement spec): carried through sign-up to launch.
  const agreementId = editionOss() ? null : agreementIdFrom(rawAgreement);
  const signedTitle = agreementId ? (await getLandingAgreement(agreementId).catch(() => null))?.agreement.title : undefined;
  const ref = sanitizeRef(rawRef);
  const tab = rawTab === "apps" ? "apps" : null;
  // `all=1` = "show me every app" (the landing's "Explore all N apps"): skips the first-pod picker, like
  // its own "See all apps". A plain `tab=apps` (the "Start free" button) keeps the picker.
  const all = rawAll === "1";
  // Optional pod NAME the link can preset (e.g. /start?app=baserow&name=Acme%20data). Light
  // sanitize only — the wizard + launchPod validate it; absent → the wizard's "my <app>" default.
  const name = rawName?.trim().replace(/\s+/g, " ").slice(0, 60) || undefined;
  // Optional SIZE the link can preselect (a pricing card: /start?size=m). Validated against the tier
  // list; the wizard floors it to the env's minSize. A size WITHOUT an app means "a blank workspace
  // at this size" (the default-landing pricing cards).
  const size = (POD_SIZES as readonly string[]).includes(rawSize ?? "") ? rawSize : undefined;

  const qp = new URLSearchParams();
  if (app) qp.set("app", app);
  if (ref) qp.set("ref", ref);
  if (name) qp.set("name", name);
  if (size) qp.set("size", size);
  if (tab) qp.set("tab", tab);
  if (all) qp.set("all", "1");
  if (agreementId) qp.set("agreement", agreementId);
  if (remoteSignin) qp.set("remote_signin", "1");
  const startPath = `/start${qp.size ? `?${qp.toString()}` : ""}`;

  const user = await getCurrentUser();
  if (!user) {
    // Cloud app link: show the app's wizard BEFORE sign-in; Create asks for it (landing-funnel-fixes —
    // the one Show HN visitor who clicked an app left at the sign-in wall). OSS, the catalog (no app),
    // and BYO-repo envs (the repo picker needs a GitHub login) keep sign-in first.
    // The landing's main button (`/start?tab=apps`, no app): the catalog, public; its cards open the
    // signed-out wizard below with the same ref.
    if (!editionOss() && !app && !size) {
      return (
        <main className="mx-auto w-full max-w-6xl px-4 py-8">
          <DashboardPage
            backHref="/"
            backLabel="Podway"
            title="Create a pod"
            intro="Pick what to start with. You name it next, and sign in only when you create it."
            wide
          >
            {/* No tab=apps = a link about workspaces (the /agent-computer button): those come first. */}
            <EnvGallery publicRef={ref ?? ""} workspacesFirst={!tab} />
          </DashboardPage>
        </main>
      );
    }
    const anonDetail = !editionOss() && app && !HIDDEN_APPS.has(app) ? await getEnvironmentDetail(app) : null;
    // A BYO repo is optional since #512, so a BYO link shows the same value-first page (it used to jump
    // straight to sign-in: email visitors saw no offer before the ask — GTM, 2026-10-24).
    if (!anonDetail) redirect(`/signin?next=${encodeURIComponent(startPath)}`);
    const offer = ref && Object.hasOwn(FREE_POD_OFFERS, ref) ? FREE_POD_OFFERS[ref] : undefined;
    // A visitor becomes a NEW account: past the card cutoff its free pod needs a card (shared/tiers.ts), so the
    // wizard shows that pod as free with "Add a card to start your free pod" and lets the visitor go on to sign in.
    const now = new Date();
    const cardRequired = stripeConfigured() && freePodNeedsCard(now);
    const freeGb = cardRequired ? freePodGb({ ref, offer: offer ? ref : null, createdAt: now }) : noCardRamGb(ref, offer?.ramGb ?? 0);
    // "Free" is a promise only where billing is on (cloud); elsewhere the page keeps its plain title.
    const freeOffered = stripeConfigured() && freeGb > 0;
    const appTitle = catalogCopy(anonDetail).title;
    const isApp = anonDetail.kind === "app";
    const logo = anonDetail.logo ?? `${anonDetail.name}.svg`;
    // App links (docs, /host pages, the landing): name the app and what Podway does, then the form (GTM v2,
    // owner-approved 2026-12-03). Kept to one screen: these visitors already chose the app.
    const appHeading = (
      <span className="flex items-center gap-3">
        <span className={`grid size-10 shrink-0 place-items-center rounded-xl ring-1 ring-border ${DARK_LOGOS.has(logo) ? "bg-white" : "bg-white/[0.04]"}`}>
          <Image src={`/selfhost-apps/${logo}`} alt="" width={26} height={26} className="size-[26px] object-contain" />
        </span>
        Host {appTitle} on Podway
      </span>
    );
    const appIntro = (
      <>
        <p>
          Podway installs it, updates it safely every week and restarts it if it goes down.
          {freeOffered && <> {FREE_OFFER}</>}
        </p>
        <p className="mt-1 text-[12.5px]">Optional: connect Claude or ChatGPT on your own plan.</p>
      </>
    );
    // What happens after Create, per app: 23 apps put the first admin password in Secrets (manifest `signIn`);
    // the rest ask you to create the admin on your first visit (same split as the pod's first screen).
    const host = isApp ? hostApp(anonDetail.name) : undefined;
    const nextSteps = isApp ? (
      <>
        <p className="text-[12.5px] text-muted-foreground" data-testid="start-next-steps">
          Next you get your {appTitle} link.{" "}
          {anonDetail.signIn
            ? `Then you sign in${anonDetail.signIn.user ? ` as ${anonDetail.signIn.user}` : ""} with the password from your Secrets tab.`
            : ["stirling-pdf", "kroki"].includes(anonDetail.name) ? "It has no login: the link stays private to you until you share it." : "Then you sign in and set up your admin account."}
        </p>
        {host && (
          <Link href={`/host/${host.slug}`} className="w-fit text-[12.5px] text-muted-foreground underline underline-offset-2 hover:text-foreground">
            What you get with {appTitle} on Podway →
          </Link>
        )}
      </>
    ) : undefined;
    return (
      <main className="mx-auto w-full max-w-3xl px-4 py-8">
        <DashboardPage
          backHref="/"
          backLabel="Podway"
          title={isApp ? appHeading : freeOffered ? "Create your free pod" : `New pod — ${appTitle}`}
          intro={
            isApp
              ? appIntro
              : freeOffered
                ? // Value before the ask (GTM, 2026-10-24): the offer and the 3 steps, before any sign-in.
                  `${appTitle}. ${FREE_OFFER} About a minute: sign in, name it, it runs.`
                : undefined
          }
        >
          <LaunchConfigure
            env={anonDetail.name}
            secrets={anonDetail.secrets}
            publicRepo={anonDetail.publicRepo}
            minSize={anonDetail.minSize}
            sizeNote={anonDetail.sizeNote}
            appName={anonDetail.kind === "app" ? anonDetail.title : undefined}
            agentIds={anonDetail.agentIds}
            enabled={isProvisioningEnabled()}
            // The visitor's real no-card allowance (it was the 64 GB carded cap, so the signed-out wizard
            // promised "64 GB free" and then blocked after sign-in). The server still enforces it.
            ram={{ used: 0, cap: stripeConfigured() && !cardRequired ? freeGb : CARDED_RAM_GB, unlimited: false }}
            oss={false}
            initialName={name || signedTitle || catalogCopy(anonDetail).podName}
            initialSize={size as PodSize | undefined}
            deeplink
            refSource={ref ?? undefined}
            agreementId={agreementId ?? undefined}
            billingEnabled={stripeConfigured()}
            cardsPaused={billingMockCharges() ? { asked: false } : null}
            freeRamGb={freeGb}
            cardRequired={cardRequired}
            freeOffer={offer}
            agentChip={isApp ? "AI admin" : undefined}
            nextSteps={nextSteps}
            // `go=1` = the visitor already tapped Create here: after sign-in the wizard sends it (design A).
            signInHref={`/signin?next=${encodeURIComponent(`${startPath}${startPath.includes("?") ? "&" : "?"}go=1`)}`}
          />
        </DashboardPage>
      </main>
    );
  }

  // First-touch attribution: cloud growth concept only — self-host has no affiliate/attribution
  // surface (edition-parity). Set-once, never overwritten (recordFirstTouchRef).
  // The first page's ?ref= (cookie) is the true first touch, so it goes first; set-once keeps it.
  if (!editionOss()) await applyRefCookie(user.id);
  if (!editionOss() && ref) {
    await recordFirstTouchRef(user.id, ref);
    // Free-pod offer link (selfh.st insider, partners): claim it while under its cap — existing accounts too.
    await claimOffer(user.id, ref);
  }

  // `app` wins; otherwise a size-only link launches the blank workspace at that size. Neither → the
  // catalog (unchanged). Unknown app → catalog (spec: unknown app falls back safely). A HIDDEN app counts as
  // unknown: its template may not be in the pod image yet, so a shared link must not create a broken pod.
  const envSlug = app && !HIDDEN_APPS.has(app) ? app : !app && size ? SIZE_ONLY_ENV : undefined;
  const detail = envSlug ? await getEnvironmentDetail(envSlug) : null;
  if (!detail) {
    const catalog = new URLSearchParams();
    if (tab) catalog.set("tab", tab);
    if (all) catalog.set("all", "1");
    if (ref) catalog.set("ref", ref);
    if (remoteSignin) catalog.set("remote_signin", "1");
    redirect(`/dashboard/create${catalog.size ? `?${catalog}` : ""}`);
  }

  // Hand off to the existing prefilled-wizard route. `from=deeplink` marks this as a deep-link
  // create so the wizard pre-generates a name and the pod's post-create moment shows the 2-card
  // walkthrough instead of the default coach-mark tour; `ref` (if any) carries through so
  // launchPod can tag THIS pod with the session's active source (may be fresher than the
  // account's first-touch ref).
  const wizard = new URLSearchParams({ env: detail.name, from: "deeplink" });
  if (ref) wizard.set("ref", ref);
  if (name) wizard.set("name", name);
  if (size) wizard.set("size", size);
  if (agreementId) wizard.set("agreement", agreementId);
  if (remoteSignin) wizard.set("remote_signin", "1");
  if (go === "1") wizard.set("go", "1");
  redirect(`/dashboard/pods/new?${wizard.toString()}`);
}
