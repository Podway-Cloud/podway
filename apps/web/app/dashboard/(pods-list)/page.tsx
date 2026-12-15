import Link from "next/link";
import { getPodService, isProvisioningEnabled } from "@/lib/pod-service";
import PodCardList from "@/components/pod-card-list";
import type { PodCardProps } from "@/components/pod-card";
import AutoRefresh from "@/components/auto-refresh";
import DashboardPage from "@/components/dashboard-page";
import { editionOss, requireUser } from "@/lib/session";
import { accountOffer, applyRefCookie } from "@/lib/attribution";
import { FREE_POD_OFFERS, isIncusProvider } from "@podway/shared";
import { withDbRetry } from "@podway/auth";
import { sameDigest } from "@/lib/pod-image";
import { currentImage, listImages } from "@/lib/image-manifest";
import { pendingBundleUpdate } from "@/lib/bundle-update";
import { Button } from "@/components/ui/button";
import { getEnvironmentDetail } from "@/lib/environments";
import { Plus } from "lucide-react";

/** Statuses that resolve on their own soon — poll fast while any are present. */
const TRANSITIONAL = new Set(["destroying", "provisioning", "waking"]);

export const dynamic = "force-dynamic";

function ago(iso: string): string {
  const s = Math.floor((Date.now() - Date.parse(iso)) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

export const metadata = { title: "Pods" };

export default async function Dashboard() {
  const user = await requireUser();
  // Someone who signed in straight from a landing (not via /start) still gets the link's ref credited.
  if (!editionOss()) await applyRefCookie(user.id).catch(() => undefined);
  const offer = editionOss() ? null : await accountOffer(user.id).catch(() => null);
  const offerLabel = offer && Object.hasOwn(FREE_POD_OFFERS, offer) ? FREE_POD_OFFERS[offer]!.label : null;
  const svc = getPodService();
  const pods = await withDbRetry(() => svc.listPods(user.id));
  // Live signals (agent activity, :3000 liveness, live-critical trouble) are fetched
  // CLIENT-side in PodCardList — NOT here — so a dashboard navigation renders instantly
  // from lifecycle state instead of blocking on an N-pod /healthz sweep first.
  const previewBase = process.env.PODWAY_PREVIEW_BASE?.replace(/^\.+|\.+$/g, "") || null;

  // "update ready" per pod — compared to ITS provider's pinned image (Incus
  // fingerprint vs Fly OCI digest live in different namespaces), same as the
  // cockpit + admin. Surfaced as an amber badge on the card.
  const incusPin = process.env.PODWAY_INCUS_IMAGE_DIGEST ?? null;
  const flyPin = process.env.PODWAY_BASE_IMAGE?.split("@")[1] ?? null;
  // An in-flight update is durable on the row (updatingSince) — it wins over
  // "update ready", so a pod mid-update shows progress, not the stale offer.
  const isUpdating = (p: (typeof pods)[number]): boolean => Boolean(p.updatingSince);
  const updateReady = (p: (typeof pods)[number]): boolean => {
    if (isUpdating(p)) return false;
    const pin = isIncusProvider(p.provider) ? incusPin : flyPin;
    return Boolean(pin && p.imageDigest && !sameDigest(p.imageDigest, pin));
  };
  // A Quick update (only the app bundle is behind) is an update too — the card showed no tag for it.
  // Kept apart from updateReady: bulk update gives these a Quick update, image-behind pods a full one.
  const images = editionOss() ? [] : await listImages().catch(() => []);
  const quickReady = new Set<string>();
  await Promise.all(
    pods.map(async (p) => {
      if (isUpdating(p) || updateReady(p)) return;
      if (await pendingBundleUpdate(p, images).catch(() => null)) quickReady.add(p.id);
    }),
  );
  // Every update — Quick, or Full (the image update puts the current bundle on right after) — ends on the
  // current bundle. For the bulk modal: that bundle and the shipped bundles after the pinned image, newest first.
  const lad = incusPin ? await pendingBundleUpdate({ imageDigest: incusPin, bundleId: null }, images).catch(() => null) : null;
  const targetBundle = lad
    ? {
        digest: null,
        notes: null,
        sizeBytes: null,
        version: lad.bundle.version,
        builtAt: (lad.bundle.builtAt ?? lad.bundle.recordedAt).toISOString(),
        summary: lad.ladder.map((b) => b.summary?.trim()).filter(Boolean).join("\n") || null,
      }
    : null;

  // The image every eligible pod updates TO — the current pod-base, for the bulk-update modal's
  // "what's new" panel. Cloud-only (bulk update is Incus); a serializable slice for the client.
  // Best-effort: a manifest read failure just leaves the modal without the changelog.
  const targetImageRow = editionOss() ? null : await currentImage("pod-base").catch(() => null);
  const targetImage = targetImageRow
    ? {
        digest: targetImageRow.digest,
        summary: targetImageRow.summary,
        notes: targetImageRow.notes,
        version: targetImageRow.version,
        builtAt: targetImageRow.builtAt ? targetImageRow.builtAt.toISOString() : null,
        sizeBytes: targetImageRow.sizeBytes,
      }
    : null;

  // Which of the on-screen envs declare secrets — resolve each distinct env once
  // so cards can offer a Secrets panel only where it's meaningful.
  const envNames = [...new Set(pods.map((p) => p.environmentName))];
  const declaresSecrets = new Map<string, boolean>();
  const lifecycleLocked = new Map<string, boolean>();
  const environmentTitles = new Map<string, string>();
  const envAgents = new Map<string, string[]>();
  const envIsApp = new Map<string, boolean>();
  // An env that no longer resolves (renamed/removed) means an errored pod on it
  // can't be rebuilt — the card hides "Try again", matching the cockpit.
  const envMissing = new Map<string, boolean>();
  await Promise.all(
    envNames.map(async (n) => {
      declaresSecrets.set(n, await svc.environmentDeclaresSecrets(n));
      const detail = await getEnvironmentDetail(n).catch(() => null);
      environmentTitles.set(n, detail?.title ?? n);
      lifecycleLocked.set(n, detail?.lifecycle.locked ?? false);
      envAgents.set(n, detail?.agentIds ?? []);
      envIsApp.set(n, detail?.kind === "app");
      envMissing.set(n, !detail);
    }),
  );

  return (
    <DashboardPage
      roomy
      title="Your pods"
      actions={
        <Button asChild variant="outline" size="sm" className="h-10 sm:h-8">
          <Link href="/dashboard/create"><Plus className="size-4" />New pod</Link>
        </Button>
      }
    >
      {offerLabel && (
        <p className="mb-4 w-fit rounded-full border border-success/40 bg-success/10 px-2.5 py-0.5 text-[11.5px] font-semibold text-success">
          {offerLabel}
        </p>
      )}
      <AutoRefresh fast={pods.some((p) => TRANSITIONAL.has(p.status) || isUpdating(p))} />

      {!isProvisioningEnabled() && (
        <div className="rounded-xl border border-border bg-card px-3.5 py-3 text-sm text-muted-foreground">
          Pod provisioning isn&apos;t enabled yet — launching is coming soon.
        </div>
      )}

      {pods.length === 0 ? (
        <div className="flex flex-col items-center gap-4 rounded-2xl border border-dashed border-border p-10 text-center">
          <h2 className="text-lg font-semibold tracking-tight">No pods yet</h2>
          <p className="text-sm text-muted-foreground">
            Choose a workspace or app to create your first pod.
          </p>
          <Button asChild>
            <Link href="/dashboard/create">Create your first pod</Link>
          </Button>
        </div>
      ) : (
        <section>
          <PodCardList
            bulkUpdate={!editionOss()}
            targetImage={targetImage}
            targetBundle={targetBundle}
            cards={pods.map((p): PodCardProps => ({
              slug: p.id,
              name: p.name,
              environmentTitle: environmentTitles.get(p.environmentName) ?? p.environmentName,
              status: p.status,
              agoLabel: ago(p.lastActiveAt),
              previewPublic: p.previewPublic,
              previewUrl: previewBase ? `https://${p.id}.${previewBase}` : null,
              hasSecrets: declaresSecrets.get(p.environmentName) ?? false,
              lifecycle: p.lifecycle,
              lifecycleLocked: lifecycleLocked.get(p.environmentName) ?? false,
              authedAt: p.authedAt,
              // App-first is cloud-only, same gate as the pod page (pods/[slug]/page.tsx appFirst).
              appPod: !editionOss() && (envIsApp.get(p.environmentName) ?? false),
              sessionUrl: p.sessionUrl,
              updateReady: updateReady(p),
              quickReady: quickReady.has(p.id),
              queued: Boolean(p.updateQueuedSince),
              updateWhenIdle: Boolean(p.updateWhenIdleSince),
              updating: isUpdating(p),
              imageDigest: p.imageDigest,
              autoUpdate: p.autoUpdate,
              lastActiveAtIso: p.lastActiveAt,
              canRetry: !envMissing.get(p.environmentName),
              podAgents: p.agents ?? envAgents.get(p.environmentName) ?? [],
              codexDevices: p.codexDevices ?? [],
              // live signals arrive client-side (PodCardList) — cards start on lifecycle.
              live: null,
            }))}
          />
        </section>
      )}
    </DashboardPage>
  );
}
