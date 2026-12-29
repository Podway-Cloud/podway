import { APP_JOBS } from "@/lib/app-jobs";
import { notFound } from "next/navigation";
import { HOST_APPS } from "@/lib/host-pages";
import { catalogCopy } from "@/lib/app-catalog";
import { customDomainsProvisioned } from "@/lib/custom-domain-config";
import { listCustomDomains } from "@/lib/custom-domain-actions";
import { getPodService, localPreviewUrl, hostCapacity, latestPodImageDigest } from "@/lib/pod-service";
import { appSignInFor } from "@/lib/app-sign-in";
import { imageState, sameDigest, releaseVersion } from "@/lib/pod-image";
import { fetchSelfHostRelease } from "@/lib/self-host-releases";
import { getEnvironmentDetail } from "@/lib/environments";
import { imageByDigest, listImages, currentImage } from "@/lib/image-manifest";
import { pendingBundleUpdate, bundleRow } from "@/lib/bundle-update";
import { ControlError, DrizzlePodStore, loadPodFree } from "@podway/control-plane";
import { createAppDb } from "@podway/db";
import PodCockpit from "@/components/pod-cockpit";
import HideSupportChat from "@/components/hide-support-chat";
import PodErrorActions from "@/components/pod-error-actions";
import IncidentBanner from "@/components/incident-banner";
import { getPodActivity } from "@/lib/pod-activity";
import { hasSeenWalkthrough } from "@/lib/walkthrough";
import DashboardPage from "@/components/dashboard-page";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { deriveSetupStep } from "@/lib/pod-onboarding";
import { recordAttributedUserEvent } from "@/lib/landing-experiment-store";
import { suspendDropsMachine } from "@/lib/pod-copy";
import { editionOss, requireUser } from "@/lib/session";
import { mintBridgeToken, BRIDGE_TOKEN_PARAM } from "@podway/auth/bridge-token";

export const dynamic = "force-dynamic";

/** Tab title = the pod's display name (or slug) so each cockpit tab is distinct. */
export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  try {
    const user = await requireUser();
    const pod = await getPodService().getPod(user.id, slug);
    return { title: pod.name?.trim() || slug };
  } catch {
    return { title: slug };
  }
}

/** Manifest row → a client-safe shape (Dates as ISO strings) for the cockpit. */
type SerializedImage = {
  digest: string | null;
  alias: string | null;
  notes: string | null;
  summary: string | null;
  version: string | null;
  sizeBytes: number | null;
  builtAt: string | null;
};

function serializeImage(
  img: Awaited<ReturnType<typeof imageByDigest>>,
): SerializedImage | null {
  if (!img) return null;
  return {
    digest: img.digest,
    alias: img.alias,
    notes: img.notes,
    summary: img.summary,
    version: img.version,
    sizeBytes: img.sizeBytes,
    builtAt: img.builtAt ? img.builtAt.toISOString() : null,
  };
}

/**
 * A pod's cockpit — the durable, DB-reflected control room. The step is derived
 * server-side from the pod's state (status + onboarding milestones), so a
 * refresh / close+reopen resumes exactly where it was; the client advances it
 * live and exposes every control.
 */
export default async function PodCockpitPage({ params }: { params: Promise<{ slug: string }> }) {
  const user = await requireUser();
  const { slug } = await params;
  const svc = getPodService();
  let pod;
  try {
    pod = await svc.getPod(user.id, slug);
  } catch (e) {
    if (e instanceof ControlError && e.code === "not_found") notFound();
    throw e;
  }

  // Queue position only matters while this pod is actually waiting, and computing it walks the
  // pod rows — no reason to pay for that on every cockpit render. Best-effort: a failure costs
  // only the number, and the screen then reads "Waiting for its turn" instead of a count.
  const queueAhead = pod.updateQueuedSince
    ? await svc.queueAheadOf(pod.id).catch(() => null)
    : null;

  if (pod.status === "error") {
    // If the pod's environment no longer resolves (renamed/removed), retrying
    // can't help — rebuilding needs the template. Say so and offer only Delete.
    const envGone = !(await getEnvironmentDetail(pod.environmentName).catch(() => null));
    return (
      <DashboardPage backHref="/dashboard" backLabel="Dashboard">
        <Card>
          <CardHeader>
            <CardTitle>{envGone ? "This pod can’t be rebuilt" : "This pod didn’t start"}</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            <p className="text-sm text-muted-foreground">
              {envGone ? (
                <>
                  The workspace or app it was created from (<strong>{pod.environmentName}</strong>) no
                  longer exists — it was renamed or removed, so there’s nothing to rebuild from. Delete
                  this pod and launch a new one from the current catalog.
                </>
              ) : (
                <>
                  Something went wrong building the machine. Your name and secrets are saved on this
                  pod — <strong>Try again</strong> to rebuild it, or delete it and start fresh.
                </>
              )}
            </p>
            {pod.provisionError && (
              <pre className="ph-no-capture max-h-40 overflow-auto whitespace-pre-wrap rounded-lg border border-border/60 bg-muted/40 px-3 py-2 text-[12px] leading-relaxed text-muted-foreground">
                {pod.provisionError}
              </pre>
            )}
            <PodErrorActions slug={slug} canRetry={!envGone} />
          </CardContent>
        </Card>
      </DashboardPage>
    );
  }

  const previewBase = process.env.PODWAY_PREVIEW_BASE?.replace(/^\.+|\.+$/g, "") || null;
  // Cloud derives the preview from PODWAY_PREVIEW_BASE; self-host has none, so fall back to the
  // container's published :3000 (http://127.0.0.1:<port>) so the running dev server is openable.
  const previewUrl = previewBase ? `https://${pod.id}.${previewBase}` : await localPreviewUrl(pod.id);
  // The cockpit frames the preview in an iframe on podway.io while the preview itself lives on
  // *.podway.site — a different registrable domain, so the owner's session cookie is third-party in
  // that frame and cannot ride along. An owner-only preview therefore 401'd and showed the Podway
  // sign-in page INSIDE the card instead of the app (owner report, 2026-09-08). We already hold the
  // session HERE, so mint a one-time preview bridge token and give the FRAME a `?__pw_t=` URL: the
  // gateway consumes it, sets the host-only Partitioned cookie, and serves the app — no cross-site
  // cookie needed. Only for a PRIVATE CLOUD preview; a public preview or self-host (same origin, no
  // preview base) needs nothing, so the frame just uses the plain URL.
  let previewFrameUrl = previewUrl;
  if (previewBase && !pod.previewPublic && previewUrl) {
    const secret = process.env.BETTER_AUTH_SECRET;
    if (secret) {
      const token = mintBridgeToken({
        userId: user.id,
        podId: pod.id,
        purpose: "preview",
        now: Date.now(),
        ttlMs: 60 * 60_000, // 1h; the gateway cookie carries the session, the frame re-mints on reload
        secret,
      });
      previewFrameUrl = `${previewUrl}?${BRIDGE_TOKEN_PARAM}=${encodeURIComponent(token)}`;
    }
  }
  // Once an owner's own domain is LIVE it is the pod's real address, so the preview card leads with
  // it and keeps the preview URL as the always-there fallback. Only an `active` domain counts: a
  // domain still verifying has no certificate, so pointing anyone at it yields a TLS error.
  const domains = customDomainsProvisioned() ? await listCustomDomains(slug).catch(() => []) : [];
  const liveDomain = domains.find((d) => d.status === "active" && !d.redirectTo) ?? null;
  // Any attached domain (live or not) locks the preview public — see setPodPreviewPublic.
  const attachedDomain = domains.find((d) => !d.redirectTo)?.hostname ?? null;
  const customDomainUrl = liveDomain ? `https://${liveDomain.hostname}` : null;
  const [envDetail, usage, adminActions] = await Promise.all([
    getEnvironmentDetail(pod.environmentName),
    // Usage is derived from this pod's event log (Stats tab). Null until the log
    // has anything — events only exist from their deploy forward, no backfill.
    svc.podUsage(user.id, pod.id).catch(() => null),
    // What Podway did to this pod. Shown to the owner because we can suspend,
    // update, roll back and repair their pod — and they had no way to know it was
    // us. Comfortable doing it ⇒ comfortable saying it.
    svc.podAdminActions(user.id, pod.id).catch(() => []),
  ]);
  // "Update available" without a live provider call: compare the digest recorded
  // on the row against the image we pin NOW — per provider, since a Fly OCI digest
  // and an Incus image fingerprint live in different namespaces and would never
  // match (which made every Incus pod falsely show an update).
  // Offer the update when the pod is behind the pin — OR keep the update row
  // visible while an update is in flight (updatingSince), so the progress shows.
  // Shared with the admin drill-in so the two surfaces cannot disagree.
  const { pinned, showUpdate: cloudUpdateAvailable } = imageState(pod);
  // Self-host has no image manifest: an update is available when the pod's recorded digest differs
  // from the pod-base tag currently pulled on the host (the owner refreshes it with a compose pull).
  const ossLatestDigest = editionOss() ? await latestPodImageDigest() : null;
  const imageUpdateAvailable = editionOss()
    ? Boolean(pod.imageDigest && ossLatestDigest && !sameDigest(pod.imageDigest, ossLatestDigest))
    : cloudUpdateAvailable;
  // App bundles (fast-ship-loop D4): with the IMAGE current, an older app bundle is a "Quick" update. Same
  // row, same Update button, one version number; the dialog names the kind.
  const quick = !imageUpdateAvailable ? await pendingBundleUpdate(pod).catch(() => null) : null;
  const runningBundle = await bundleRow(pod.bundleId).catch(() => null);
  const updateAvailable = imageUpdateAvailable || quick !== null;

  // Self-host: what the pending update CONTAINS, from the public release manifest (release-versioning
  // §4). Never throws — offline/air-gapped falls back to the from→to digest line. Only when an update
  // is actually offered, so a quiet cockpit does no network.
  const ossRelease =
    editionOss() && updateAvailable ? await fetchSelfHostRelease(ossLatestDigest) : null;

  // A recent unplanned incident (OOM, crash, wedged) to surface at the top of the pod's
  // dashboard. Best-effort — never block the cockpit if activity can't be read.
  const activity = await getPodActivity(pod.id).catch(() => null);
  const incidentBanner = activity && !("error" in activity) ? activity.banner : null;
  const activityEvents = activity && !("error" in activity) ? activity.events : [];
  // Per-USER walkthrough gate: once seen on any pod it never re-runs on a new one.
  const walkthroughSeen = await hasSeenWalkthrough(user.id);

  // Release notes for the update modal: the manifest rows for what the pod runs
  // NOW and what it would update TO. Either may be null (an image built before the
  // manifest, or not yet recorded) — the modal degrades gracefully. Only fetched
  // when an update is actually offered.
  // Fetch the WHOLE manifest (newest-build first) when an update is offered, so the
  // modal can show every image BETWEEN the pod's current build and the target — not
  // just the target's own notes. A multi-build-behind pod then sees the full ladder
  // of what it's catching up on, one changelog per intermediate build.
  const allImages = imageUpdateAvailable
    ? await listImages().catch(() => [] as Awaited<ReturnType<typeof listImages>>)
    : [];
  // Match on the CANONICAL short form: the pin + some pod rows are 12-char fingerprints while the
  // manifest stores the full 64-char digest, so a raw `i.digest === pinned` never matched — the range
  // came back empty and the modal wrongly said "nothing changed" for a real build (2026-08-18).
  const targetImage = pinned ? (allImages.find((i) => sameDigest(i.digest, pinned)) ?? null) : null;
  const currentImageRow = pod.imageDigest
    ? (allImages.find((i) => sameDigest(i.digest, pod.imageDigest)) ?? null)
    : null;
  // The range: builds newer than the pod's current one, up to and including target.
  // listImages is newest-first, so that's slice(target .. current). If the current
  // build isn't in the manifest (pre-manifest), fall back to just the target.
  const targetIdx = pinned ? allImages.findIndex((i) => sameDigest(i.digest, pinned)) : -1;
  const currentIdx = pod.imageDigest
    ? allImages.findIndex((i) => sameDigest(i.digest, pod.imageDigest))
    : -1;
  const rangeRows =
    targetIdx >= 0 && currentIdx > targetIdx
      ? allImages.slice(targetIdx, currentIdx)
      : targetImage
        ? [targetImage]
        : [];
  // What the pod runs now, by release number: its bundle only when that bundle is NEWER than its image
  // (releaseVersion) — a pod on image 0.8.123 that took bundle 0.8.116 is still on 0.8.123.
  const runningMeta = (img: SerializedImage | null): SerializedImage | null =>
    runningBundle?.version && releaseVersion(img?.version, runningBundle.version) === runningBundle.version
      ? { ...(img ?? { digest: null, alias: null, notes: null, summary: null, sizeBytes: null, builtAt: null, version: null }),
          version: runningBundle.version, builtAt: (runningBundle.builtAt ?? runningBundle.recordedAt).toISOString() }
      : img;
  const bundleMeta = (b: NonNullable<typeof quick>["bundle"]): SerializedImage => ({
    digest: null, alias: null, sizeBytes: null,
    notes: b.notes, summary: b.summary, version: b.version,
    builtAt: (b.builtAt ?? b.recordedAt).toISOString(),
  });
  const quickTarget: SerializedImage | null = quick ? bundleMeta(quick.bundle) : null;
  // A full update now ends on the current bundle too (it goes on right after the new image), so the dialog
  // names that final version and lists the bundles after the image above the image builds.
  // Only a bundle NEWER than the target image counts — an older current bundle is not what the pod ends on.
  const fullBundleRaw =
    imageUpdateAvailable && pinned
      ? await pendingBundleUpdate({ imageDigest: pinned, bundleId: null }, allImages).catch(() => null)
      : null;
  const fullBundle =
    fullBundleRaw && releaseVersion(targetImage?.version, fullBundleRaw.bundle.version) === fullBundleRaw.bundle.version
      ? fullBundleRaw
      : null;
  const updateInfo =
    imageUpdateAvailable && pinned
      ? {
          kind: "full" as const,
          targetDigest: pinned,
          currentDigest: pod.imageDigest,
          target: fullBundle
            ? { ...(serializeImage(targetImage) ?? bundleMeta(fullBundle.bundle)), version: fullBundle.bundle.version,
                builtAt: (fullBundle.bundle.builtAt ?? fullBundle.bundle.recordedAt).toISOString() }
            : serializeImage(targetImage),
          current: runningMeta(serializeImage(currentImageRow)),
          images: [
            ...(fullBundle?.ladder.map(bundleMeta) ?? []),
            ...rangeRows.map(serializeImage).filter((x): x is SerializedImage => x !== null),
          ],
        }
      : quick && quickTarget
        ? {
            kind: "quick" as const,
            targetDigest: quick.bundle.id,
            currentDigest: pod.bundleId ?? pod.imageDigest,
            target: quickTarget,
            current: runningMeta(serializeImage(quick.podImage)),
            images: quick.ladder.map(bundleMeta),
          }
        : null;

  // The release version of the image this pod is RUNNING, for the cockpit's "Up to date" line.
  // When an update is pending, the pod's current row is already in the fetched manifest range; when
  // up to date, the pod IS on the current image, so currentImage() names it (one indexed lookup on a
  // tiny table). Null until a release is cut — then the digest shows alone, exactly as today.
  const currentVersion = editionOss()
    ? null
    : releaseVersion(
        imageUpdateAvailable
          ? (currentImageRow?.version ?? null)
          : ((await currentImage("pod-base").catch(() => null))?.version ?? null),
        runningBundle?.version,
      );

  // The active agent drives both onboarding copy AND the "ready" derivation —
  // Codex has no RC session URL, so its ready signal differs (see deriveSetupStep).
  const agent = pod.agents?.[0] ?? envDetail?.agentIds?.[0] ?? "claude-code";
  // Multi-agent (slice 3): everything the pod RUNS, and what the env would still
  // allow it to gain. The cockpit needs both — one to render connection state for
  // each, one to decide whether "Add agent" has anything to offer.
  // App-first (owner, 2026-11-10): a cloud app pod opens on its running app; Claude is optional.
  const appFirst = !editionOss() && envDetail?.kind === "app";
  // Only when this pod really HAS the generated secret (keys only, never a value): an older pod made
  // before its app generated it keeps "create your admin account" instead of a Reveal that errors.
  const appSignIn =
    appFirst && envDetail?.signIn
      ? appSignInFor(envDetail.signIn, await svc.listSecrets(user.id, pod.id).catch(() => []))
      : null;
  // Opened once, on any device: the pod page moves on from "here is how to sign in" to its everyday view.
  const appOpened = appFirst && (await new DrizzlePodStore(createAppDb()).listEvents(pod.id).catch(() => [])).some((e) => e.type === "app_opened");
  const hostApp = appFirst ? HOST_APPS.find((a) => a.slug === pod.environmentName) : undefined;
  const podAgents: string[] = pod.agents?.length ? pod.agents : [agent];
  const addableAgents: string[] = (envDetail?.agentIds ?? []).filter((a) => !podAgents.includes(a));

  // Landing-experiment attribution (idempotent): the owner opening their cockpit is
  // `first_project_opened`, and a durable authedAt milestone is `agent_connected`.
  // Skipped in self-host — it's cloud marketing/experiment tracking with no place in a
  // single-tenant OSS install (and its tables/config aren't part of the OSS surface).
  if (!editionOss()) {
    await Promise.all([
      recordAttributedUserEvent(user.id, "first_project_opened", pod.id),
      pod.authedAt
        ? recordAttributedUserEvent(user.id, "agent_connected", pod.id)
        : Promise.resolve(),
    ]);
  }

  // "Made with Podway" badge — the EFFECTIVE state (the owner's choice, else the plan default). Cloud only.
  // Free = billing never charges for this pod (badge.ts); it also words the Resume/Resize dialogs.
  const freePod = editionOss()
    ? false
    : await loadPodFree(createAppDb(), (o) => new DrizzlePodStore(createAppDb()).listByOwner(o), { podId: pod.id, ownerId: user.id }).catch(() => undefined);
  const badge = editionOss() || freePod === undefined ? undefined : (pod.badge ?? freePod);

  // Self-host: the Docker host's capacity for the resize chooser (null in cloud / docker down).
  const capacity = editionOss() ? await hostCapacity() : null;

  return (
    <DashboardPage backHref="/dashboard" backLabel="Dashboard">
      {/* The fixed support launcher collides with the pod's sticky/compact UI on a phone (setup
          progress, tab actions). Hide it on small screens only; desktop keeps it. */}
      <HideSupportChat mobileOnly />
      {incidentBanner && <IncidentBanner slug={pod.id} incident={incidentBanner} />}
      <PodCockpit
        slug={pod.id}
        name={pod.name}
        environmentName={pod.environmentName}
        envTitle={envDetail?.title}
        envLabel={envDetail ? catalogCopy(envDetail).title : undefined}
        skills={envDetail?.skills ?? []}
        rules={envDetail?.rules ?? []}
        usage={usage ? { runningMs: usage.runningMs, suspendedMs: usage.suspendedMs, suspends: usage.suspends, currentRunningMs: usage.currentRunningMs, currentSuspendedMs: usage.currentSuspendedMs, intervals: usage.intervals, since: usage.since } : null}
        crashes={[]}
        maintenance={
          activity && !("error" in activity)
            ? activity.events
                // Momentary events the pod ran THROUGH: updates/restarts/resizes, plus
                // OOMs it survived — all orange marks, not downtime. The severity of a
                // crash lives in the incident banner, not as a red alarm here.
                .filter(
                  (e) =>
                    ["updated", "resized", "pod_repaired", "repair_gave_up"].includes(e.type) ||
                    (e.unplanned && e.severity === "critical"),
                )
                .map((e) => ({ at: new Date(e.at).getTime(), title: e.title }))
            : []
        }
        imageDigest={pod.imageDigest}
        currentVersion={currentVersion}
        updateAvailable={updateAvailable}
        newImageDigest={ossLatestDigest}
        ossReleaseVersion={ossRelease?.version ?? null}
        ossReleaseSummary={ossRelease?.summary ?? null}
        updateInfo={updateInfo}
        agent={agent}
        adminActions={adminActions}
        podAgents={podAgents}
        addableAgents={addableAgents}
        updatingSince={pod.updatingSince}
        relentlessHold={pod.relentlessHold}
        relentlessWake={pod.relentlessWake}
        relentlessAutopick={pod.relentlessAutopick}
        relentlessSettings={pod.relentlessSettings ?? null}
        updateQueuedSince={pod.updateQueuedSince}
        queueAhead={queueAhead}
        updateStageInitial={pod.updateStage}
        operationInitial={pod.operation ?? null}
        maintenanceKindInitial={pod.maintenanceKind}
        machineDropped={Boolean(pod.machineDroppedAt)}
        status={pod.status}
        size={pod.size}
        diskGb={pod.diskGb}
        lifecycle={pod.lifecycle}
        lifecycleLocked={envDetail?.lifecycle.locked ?? false}
        previewUrl={previewUrl}
        previewFrameUrl={previewFrameUrl}
        customDomainUrl={customDomainUrl}
        attachedDomain={attachedDomain}
        previewPublic={pod.previewPublic}
        autoUpdate={pod.autoUpdate}
        appWatch={envDetail?.kind === "app" ? pod.appWatch !== false : undefined}
        appAutoUpdate={envDetail?.kind === "app" ? pod.appAutoUpdate !== false : undefined}
        badge={badge}
        freePod={freePod ?? false}
        appPod={envDetail?.kind === "app"}
        sessionUrl={pod.sessionUrl}
        authUrl={pod.authUrl}
        authedAt={pod.authedAt}
        createdAt={pod.createdAt}
        lastActiveAt={pod.lastActiveAt}
        walkthroughSeen={walkthroughSeen}
        activityEvents={activityEvents}
        oss={editionOss()}
        suspendDropsMachine={suspendDropsMachine(process.env, editionOss())}
        customDomainsAvailable={customDomainsProvisioned()}
        cpus={pod.cpus}
        memoryMb={pod.memoryMb}
        hostCapacity={capacity}
        gatewayUrl={
          // Read SERVER-side at request time (dynamic page), so none of these need a rebuild.
          // "auto" = same-origin: a reverse proxy in front routes /pods/* to the gateway (the
          // self-host compose install) and the client derives ws(s):// from the page location.
          process.env.NEXT_PUBLIC_GATEWAY_URL ??
          (process.env.PODWAY_GATEWAY_SAMEORIGIN === "1" ? "auto" : "")
        }
        appFirst={appFirst}
        appSignIn={appSignIn}
        appOpened={appOpened}
        appGuide={appFirst ? { firstStep: hostApp?.firstStep ?? null, jobs: APP_JOBS[pod.environmentName] ?? null } : null}
        initialStep={deriveSetupStep({ ...pod, agent, appFirst })}
      />
    </DashboardPage>
  );
}
