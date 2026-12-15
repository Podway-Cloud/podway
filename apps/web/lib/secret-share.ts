/** Share-with-pod planning (pure). A target that already has the key is SKIPPED unless the owner
 * ticked "Replace existing values"; every other target is written. Kept pure so the override rule
 * is unit-tested without the service. */
export function planSecretShare(
  targets: { slug: string; hasKey: boolean }[],
  replace: boolean,
): { write: string[]; skip: string[] } {
  const write: string[] = [];
  const skip: string[] = [];
  for (const t of targets) (t.hasKey && !replace ? skip : write).push(t.slug);
  return { write, skip };
}

/** A pod the owner can share a secret into — names + status + which KEY NAMES it has set, never values. */
export type ShareTarget = { slug: string; name: string; status: string; keys: string[] };

/** Pods that can't take a secret any more (being removed / gone) aren't offered as targets. */
export const UNSHAREABLE_STATUSES = new Set(["destroying", "gone"]);
