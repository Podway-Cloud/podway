"use server";

import { revalidatePath } from "next/cache";
import { createLogger } from "@podway/shared/log";
import { requireUser } from "./session";
import { getPodService } from "./pod-service";
import { planSecretShare, UNSHAREABLE_STATUSES } from "./secret-share";

const log = createLogger("web");
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * Copy ONE secret from `fromSlug` into each of `toSlugs`, server-side — the value never reaches the
 * browser. Same gate as setPodSecret (requireUser) plus ownership of the source AND every target,
 * all checked before any write. Each target is written through the same `setSecret` path the panel
 * uses (encrypted at rest; pushed live to a running pod, applied on next start otherwise). A target
 * that already has the key is skipped unless `replace`.
 */
export async function sharePodSecret(
  fromSlug: string,
  key: string,
  toSlugs: string[],
  replace: boolean,
): Promise<{ shared: string[]; skipped: string[]; failed: { slug: string; error: string }[] } | { error: string }> {
  const user = await requireUser();
  const svc = getPodService();
  const targets = [...new Set(toSlugs)].filter((s) => s !== fromSlug);
  if (targets.length === 0) return { error: "Pick at least one other pod." };
  try {
    const owned = new Map((await svc.listPods(user.id)).map((p) => [p.id, p]));
    if (!owned.has(fromSlug)) return { error: "pod not found" };
    for (const t of targets) {
      const pod = owned.get(t);
      if (!pod || UNSHAREABLE_STATUSES.has(pod.status)) return { error: `pod not found: ${t}` };
    }
    const value = await svc.revealSecret(user.id, fromSlug, key); // owner-scoped + audited read
    const withState = await Promise.all(
      targets.map(async (slug) => ({
        slug,
        hasKey: (await svc.listSecrets(user.id, slug)).some((s) => s.key === key && s.set),
      })),
    );
    const plan = planSecretShare(withState, replace);
    const shared: string[] = [];
    const failed: { slug: string; error: string }[] = [];
    for (const slug of plan.write) {
      try {
        await svc.setSecret(user.id, slug, key, value);
        shared.push(slug);
        revalidatePath(`/dashboard/pods/${slug}`);
      } catch (e) {
        log.error("share_secret_failed", { userId: user.id, podId: slug, from: fromSlug, key, err: e });
        failed.push({ slug, error: message(e) });
      }
    }
    return { shared, skipped: plan.skip, failed };
  } catch (e) {
    log.error("share_secret_failed", { userId: user.id, podId: fromSlug, key, err: e });
    return { error: message(e) };
  }
}
