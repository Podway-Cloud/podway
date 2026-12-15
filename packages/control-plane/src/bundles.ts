/**
 * App bundles (fast-ship-loop D4): the pure rules shared by the gateway's auto-apply and the web cockpit.
 * No I/O here.
 */

/** "0.8.77" < "0.8.77.2" < "0.8.78": numeric, part by part; a missing part counts as 0. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return Math.sign(d);
  }
  return 0;
}

/** "v0.8.123" / " 0.8.123 " → "0.8.123"; anything that is not dotted numbers → null (unknown). */
function cleanVersion(v: string | null | undefined): string | null {
  const s = v?.trim().replace(/^v/i, "");
  return s && /^\d+(\.\d+)*$/.test(s) ? s : null;
}

/**
 * Is this pod behind the current bundle? Bundle ids say only "different", never "newer": images carry
 * their own baked bundle, so a pod on image 0.8.123 runs code NEWER than current bundle 0.8.116 even
 * though the ids differ (the 2026-11-18 night run downgraded 34 such pods). So a pod is behind ONLY when
 * the bundle's version is higher than the newest code the pod runs: the max of its image's version and
 * the version of the bundle it reports (`podBundleVersion`, which the caller looks up by `pod.bundleId`).
 * Any version unknown → NOT behind (fail safe: never apply what we cannot order). An image older than the
 * bundle's `requiresImageMin` cannot take it (that pod needs the image update instead): not behind.
 */
export function bundleBehind(
  pod: { bundleId?: string | null },
  podImage: { version: string | null; bundleId: string | null } | null,
  current: { id: string; version: string | null; requiresImageMin: string | null } | null,
  podBundleVersion: string | null | undefined,
): boolean {
  if (!current) return false;
  const runs = pod.bundleId ?? podImage?.bundleId ?? null;
  if (runs === current.id) return false;
  const target = cleanVersion(current.version);
  const image = cleanVersion(podImage?.version);
  if (!target || !image) return false;
  if (current.requiresImageMin && compareVersions(image, cleanVersion(current.requiresImageMin) ?? "999999") < 0) return false;
  let runsVersion = image;
  if (pod.bundleId) {
    const bundle = cleanVersion(podBundleVersion);
    if (!bundle) return false;
    if (compareVersions(bundle, image) > 0) runsVersion = bundle;
  }
  return compareVersions(target, runsVersion) > 0;
}
