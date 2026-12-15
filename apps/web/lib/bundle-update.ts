import "server-only";
import type { PodRecord } from "@podway/control-plane";
import type { BundleDelivery } from "@podway/provider";
import { editionOss } from "@/lib/session";
import { listImages, type ImageRow } from "@/lib/image-manifest";
import { currentBundle, bundleBehind, listBundles, compareVersions, type BundleRow } from "@/lib/bundle-manifest";
import { sameDigest } from "@/lib/pod-image";

/**
 * A "Quick" update (fast-ship-loop D4, owner-approved UI 2026-11-02): the pod's IMAGE is current and only
 * its app bundle is behind BY VERSION (newer than both its image and its bundle), and the image meets the
 * bundle's requiresImageMin (bundleBehind). Cloud only,
 * and only once the box serves bundle archives (PODWAY_BUNDLE_BASE_URL). Null = no quick update; the
 * caller then offers the image update (or nothing). The same answer drives the cockpit row and the click.
 */
export async function pendingBundleUpdate(
  pod: Pick<PodRecord, "imageDigest" | "bundleId">,
  images?: ImageRow[],
): Promise<{ bundle: BundleRow; delivery: BundleDelivery; podImage: ImageRow | null; ladder: BundleRow[] } | null> {
  const baseUrl = process.env.PODWAY_BUNDLE_BASE_URL;
  if (editionOss() || !baseUrl) return null;
  const bundle = await currentBundle();
  if (!bundle) return null;
  const imgs = images ?? (await listImages());
  const podImage = pod.imageDigest ? (imgs.find((i) => sameDigest(i.digest, pod.imageDigest)) ?? null) : null;
  const img = podImage ? { version: podImage.version, bundleId: podImage.bundleId ?? null } : null;
  const all = await listBundles();
  const runsBundle = pod.bundleId ? all.find((b) => b.id === pod.bundleId)?.version : null;
  if (!bundleBehind(pod, img, bundle, runsBundle)) return null;
  // What the pod runs = the newer of its bundle and its image (an older bundle on a newer image is not "from").
  const iv = podImage?.version ?? null;
  const from = runsBundle && (!iv || compareVersions(runsBundle, iv) > 0) ? runsBundle : iv;
  return {
    bundle,
    podImage,
    ladder: bundlesBetween(all, from, bundle),
    delivery: { id: bundle.id, baseUrl, coreSha256: bundle.coreSha256, parts: bundle.parts.map((p) => ({ name: p.name, sha256: p.sha256 })) },
  };
}

/** The recorded bundle a pod reports it runs, or null (an image's own files, or not recorded). */
export async function bundleRow(id: string | null | undefined): Promise<BundleRow | null> {
  if (!id) return null;
  return (await listBundles()).find((b) => b.id === id) ?? null;
}

/**
 * Every shipped bundle a pod catches up on: newer than what it runs (`from`, its bundle's or image's
 * version), up to and including the target, newest first. Only bundles that were live (current or
 * superseded) — never a test-only candidate or a retired bad build. Each bundle is cumulative, so the
 * update applies the target only; this list is just what the owner gains.
 */
export function bundlesBetween(all: BundleRow[], from: string | null, target: BundleRow): BundleRow[] {
  const out = all.filter(
    (b) =>
      b.id === target.id ||
      ((b.status === "current" || b.status === "superseded") &&
        b.version != null &&
        compareVersions(b.version, target.version ?? b.version) <= 0 &&
        (from == null || compareVersions(b.version, from) > 0)),
  );
  return out.sort((a, b) => compareVersions(b.version ?? "0", a.version ?? "0"));
}

/**
 * The current bundle as a bulk target: its delivery, and which pods are behind it (the same bundleBehind
 * rule as one pod's Quick update and the gateway's night run). Null when quick updates are off.
 */
export async function bulkBundleTarget(): Promise<{ delivery: BundleDelivery; behind: (p: PodRecord) => boolean } | null> {
  const baseUrl = process.env.PODWAY_BUNDLE_BASE_URL;
  if (editionOss() || !baseUrl) return null;
  const bundle = await currentBundle();
  if (!bundle) return null;
  const [imgs, all] = await Promise.all([listImages(), listBundles()]);
  const versionOf = new Map(all.map((b) => [b.id, b.version]));
  const imgOf = (p: PodRecord) => {
    const i = p.imageDigest ? imgs.find((x) => sameDigest(x.digest, p.imageDigest)) : undefined;
    return i ? { version: i.version, bundleId: i.bundleId ?? null } : null;
  };
  return {
    delivery: { id: bundle.id, baseUrl, coreSha256: bundle.coreSha256, parts: bundle.parts.map((p) => ({ name: p.name, sha256: p.sha256 })) },
    behind: (p) => bundleBehind(p, imgOf(p), bundle, p.bundleId ? versionOf.get(p.bundleId) : null),
  };
}
