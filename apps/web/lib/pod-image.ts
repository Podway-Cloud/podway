import type { PodRecord } from "@podway/control-plane";
import { isIncusProvider } from "@podway/shared/boxes";

/**
 * One image identity, shared by the owner cockpit and the admin drill-in.
 *
 * These lived as two copies of the same logic, and drifted in exactly the way
 * duplicated predicates do: the cockpit kept the update row visible while an
 * update was in flight, the admin page did not — so mid-update the owner was told
 * "Update available" while the operator's chip said "up to date". When those two
 * people are on a call together, that is the worst possible moment to disagree.
 */

/** The digest this deployment pins, per provider. An Incus image FINGERPRINT and a
 * Fly OCI digest live in different namespaces and would never match — comparing
 * across them made every Incus pod falsely show an update. */
export function pinnedDigest(provider: string | null | undefined): string | null {
  return isIncusProvider(provider)
    ? (process.env.PODWAY_INCUS_IMAGE_DIGEST ?? null)
    : (process.env.PODWAY_BASE_IMAGE?.split("@")[1] ?? null);
}

export interface ImageState {
  pinned: string | null;
  /** The pod's image differs from the pin. */
  behind: boolean;
  /** An update is running right now. */
  updating: boolean;
  /** Show the update affordance — behind OR mid-update, so progress stays visible. */
  showUpdate: boolean;
}

export function imageState(
  pod: Pick<PodRecord, "provider" | "imageDigest" | "updatingSince">,
): ImageState {
  const pinned = pinnedDigest(pod.provider);
  const behind = Boolean(pinned && pod.imageDigest && !sameDigest(pod.imageDigest, pinned));
  const updating = Boolean(pod.updatingSince);
  return { pinned, behind, updating, showUpdate: behind || updating };
}

/**
 * Do two image digests identify the SAME image, even in different forms?
 *
 * A single incus image appears as a 12-char fingerprint prefix (the `PODWAY_INCUS_IMAGE_DIGEST`
 * pin, and some pod rows), a full 64-char fingerprint (the `pod_base_images` manifest, and other pod
 * rows), or a `sha256:`-prefixed OCI digest. Raw `===` across those forms is ALWAYS false — which is
 * the bug behind a pod showing "update available" that then says "nothing changed" (a 12-char pin
 * never equals a 64-char manifest digest, so the update-info range comes back empty). Compare the
 * canonical short form instead.
 */
export function sameDigest(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  return shortDigest(a) === shortDigest(b);
}

/**
 * The same 12 characters of a digest everywhere.
 *
 * It was rendered three ways — `slice(7,19)`, `slice(0,19)`, `slice(0,24)` — so an
 * owner reading their cockpit and an operator reading admin quoted NON-OVERLAPPING
 * substrings of one digest. You cannot match those by eye, which defeats the entire
 * purpose of showing a digest.
 */
export function shortDigest(d: string | null | undefined): string {
  if (!d) return "—";
  return d.startsWith("sha256:") ? d.slice(7, 19) : d.slice(0, 12);
}

/**
 * The owner-facing identity of a build: the release version when it has one, ALWAYS with the short
 * digest kept alongside it — `v0.4.2 (a1b2c3)`. The digest is never dropped, because a version is
 * not unique per build (an untagged rebuild inherits the current version), so support must still be
 * able to disambiguate two builds that share a version. With no version this is exactly today's
 * short digest, so every pre-versioning row — the common case until releases are cut — is unchanged.
 * A leading `v` is normalized so a stored "0.1.0" and a stored "v0.1.0" render identically.
 */
export function imageVersionLabel(
  version: string | null | undefined,
  digest: string | null | undefined,
): string {
  const short = shortDigest(digest);
  if (!version || !version.trim()) return short;
  const v = version.trim().replace(/^v/i, "");
  return short === "—" ? `v${v}` : `v${v} (${short})`;
}

/**
 * Version-ONLY display for OWNER-facing surfaces (the cockpit Software row, the update modal) —
 * "v0.4.2", never the digest. Owners think in versions; the hash is developer/support wayfinding
 * and lives in the operator views (imageVersionLabel keeps it). Returns null when the image carries
 * no recorded version (a pre-versioning build) so the caller can fall back to a date, not a hash.
 */
export function imageVersionName(version: string | null | undefined): string | null {
  const v = version?.trim().replace(/^v/i, "");
  return v ? `v${v}` : null;
}

/**
 * The release a pod — or an update target — is on, by number. Images and quick-update bundles share ONE
 * version sequence, so a pod on image 0.8.123 that later took bundle 0.8.116 is NOT "on 0.8.116": that
 * bundle predates its image. Name the newer of the two; a bundle only names the release when it is newer
 * than the image under it. (Labelling by the bundle alone showed "v0.8.116 → v0.8.116" for an
 * 0.8.123 → 0.8.124 update, 2026-11-18.)
 */
export function releaseVersion(
  imageVersion: string | null | undefined,
  bundleVersion: string | null | undefined,
): string | null {
  const norm = (v: string | null | undefined) => v?.trim().replace(/^v/i, "") || null;
  const img = norm(imageVersion);
  const bun = norm(bundleVersion);
  if (!img || !bun) return img ?? bun;
  return bun.localeCompare(img, undefined, { numeric: true }) > 0 ? bun : img;
}
