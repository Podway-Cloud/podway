import { billingAccounts, user, eq, type Database } from "@podway/db";
import { freePodGb, isPodSize, type PodSize } from "@podway/shared";
import { freePodId, stripeConfigured } from "./billing.js";
import type { PodRecord } from "./types.js";

/** Pods billing still counts (same rule as BillingService.syncSubscription). */
const billable = (s: string) => s !== "error" && s !== "gone" && s !== "destroyed" && s !== "destroying";

/**
 * "Made with Podway" badge on/off for a pod's public site. The owner's explicit choice wins; otherwise
 * it is ON for a FREE pod and OFF for a paid one. A pod is free exactly when billing never charges for
 * it: the owner has no card on file (nothing is billed before a card), or it is the account's free pod
 * (a claimed offer / early-access, billing.ts freePodId). Self-host has no Podway plan → always off.
 */
export function badgeOn(
  pod: { id: string; badge?: boolean | null },
  owner: { hasCard: boolean; freePodGb: number; pods: { podId: string; size: string; status: string }[] },
  edition: "cloud" | "oss" = "cloud",
): boolean {
  if (edition === "oss") return false;
  if (pod.badge != null) return pod.badge;
  if (!owner.hasCard) return true;
  const pods = owner.pods.filter((p) => billable(p.status) && isPodSize(p.size));
  return freePodId(pods as { podId: string; size: PodSize }[], owner.freePodGb) === pod.id;
}

/** Is this pod free — does billing never charge for it? badgeOn's plan default, without the owner's badge
 * choice (the cockpit's Resume/Resize copy). A few small queries; callers cache it. */
export async function loadPodFree(
  db: Database,
  listByOwner: (ownerId: string) => Promise<PodRecord[]>,
  pod: { podId: string; ownerId: string },
): Promise<boolean> {
  const pods = await listByOwner(pod.ownerId);
  if (!pods.some((p) => p.id === pod.podId)) return false;
  const [acct] = await db.select({ hasCard: billingAccounts.hasCard }).from(billingAccounts).where(eq(billingAccounts.ownerId, pod.ownerId));
  const [meta] = await db
    .select({ offer: user.freeOffer, ref: user.ref, createdAt: user.createdAt })
    .from(user)
    .where(eq(user.id, pod.ownerId));
  return badgeOn({ id: pod.podId, badge: null }, {
    hasCard: stripeConfigured() && (acct?.hasCard ?? false),
    freePodGb: freePodGb(meta ?? {}),
    pods: pods.map((p) => ({ podId: p.id, size: p.size, status: p.status })),
  });
}

/** Load what badgeOn needs for one pod (cloud gateway; a few small queries — callers cache it). */
export async function loadBadgeOn(
  db: Database,
  listByOwner: (ownerId: string) => Promise<PodRecord[]>,
  pod: { podId: string; ownerId: string },
): Promise<boolean> {
  const self = (await listByOwner(pod.ownerId)).find((p) => p.id === pod.podId);
  if (!self) return false;
  return self.badge ?? loadPodFree(db, listByOwner, pod);
}
