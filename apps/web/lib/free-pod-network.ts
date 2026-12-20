import "server-only";

import { createHash } from "node:crypto";
import { isIPv6 } from "node:net";
import { createAppDb, freePodNetworks, and, eq, gt, ne } from "@podway/db";
import { stripeConfigured } from "@podway/control-plane";
import { isAdmin } from "./access-rules";
import { editionOss } from "./session";
import { getBillingService } from "./pod-service";
import { accountMeta } from "./attribution";

/**
 * One free pod per network (owner, 2026-12-20). While the free pod needs no card, one Mac made 4 accounts in
 * 30 minutes, each with a free pod. A no-card account's free pod is refused when another no-card account
 * made one from the same network in the last 30 days. The network is the visitor IP Fly sees
 * (rate-limit.ts clientIp; podway.io is served by Fly directly, not proxied), an IPv6 address cut to its
 * /64 (one home rotates through it). Only a peppered sha256 is stored, never the IP.
 * ponytail: check-then-record is not atomic; two launches in the same second can both pass. Fine for a speed bump.
 */
const WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

/** The stored form of a visitor IP: sha256(pepper + network). Null when the IP is unknown (no gate). */
export function networkHash(ip: string): string | null {
  if (!ip || ip === "unknown") return null;
  const net = ip.includes(".") ? ip.slice(ip.lastIndexOf(":") + 1) : isIPv6(ip) ? v6Prefix64(ip) : ip; // "::ffff:1.2.3.4" is v4
  const pepper = process.env.BETTER_AUTH_SECRET ?? "";
  return createHash("sha256").update(`free-pod-network:${pepper}:${net}`).digest("hex");
}

/** The first 4 groups of an IPv6 address, "::" expanded and zeros normalised ("2001:db8::1" → "2001:db8:0:0"). */
function v6Prefix64(ip: string): string {
  const [head = "", tail = ""] = ip.toLowerCase().split("::");
  const h = head ? head.split(":") : [];
  const t = tail ? tail.split(":") : [];
  const full = [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill("0"), ...t];
  return full.slice(0, 4).map((g) => parseInt(g, 16).toString(16)).join(":");
}

/** The hash to record for this launch if it is a free-path pod, else null (exempt: admin, self-host, billing
 * off, a card or credit, a support-restored or creator-* offer, unknown IP). */
async function freePathHash(userId: string, email: string, ip: string): Promise<string | null> {
  if (isAdmin(email) || editionOss() || !stripeConfigured()) return null;
  const hash = networkHash(ip);
  if (!hash) return null;
  const billing = await getBillingService().getAccount(userId);
  if (billing.hasCard || billing.creditCents > 0) return null;
  const { offer } = await accountMeta(userId);
  if (offer === "support-restored" || offer?.startsWith("creator-")) return null;
  return hash;
}

/** Before a launch: `taken` refuses it; a non-null `hash` is recorded once the pod exists. */
export async function freePodNetwork(userId: string, email: string, ip: string): Promise<{ taken: boolean; hash: string | null }> {
  const hash = await freePathHash(userId, email, ip);
  if (!hash) return { taken: false, hash: null };
  const [other] = await createAppDb()
    .select({ id: freePodNetworks.id })
    .from(freePodNetworks)
    .where(and(eq(freePodNetworks.ipHash, hash), ne(freePodNetworks.userId, userId), gt(freePodNetworks.createdAt, new Date(Date.now() - WINDOW_MS))))
    .limit(1);
  return { taken: !!other, hash };
}

export async function recordFreePodNetwork(hash: string, userId: string): Promise<void> {
  await createAppDb().insert(freePodNetworks).values({ ipHash: hash, userId });
}
