import "server-only";

import { createHash, randomUUID } from "node:crypto";
import { isIPv6 } from "node:net";
import { createAppDb, freePodNetworks, session, and, eq, gt, ne, inArray, sql } from "@podway/db";
import { stripeConfigured } from "@podway/control-plane";
import { isAdmin } from "./access-rules";
import { editionOss } from "./session";
import { getBillingService } from "./pod-service";
import { accountMeta } from "./attribution";
import { getPostHogClient } from "./posthog-server";
import { createLogger } from "@podway/shared/log";

const log = createLogger("web");

/**
 * One free pod per network (owner, 2026-12-20). While the free pod needs no card, one Mac made 4 accounts in
 * 30 minutes, each with a free pod. A no-card account's free pod is refused when another no-card account
 * made one from the same network in the last 30 days. The network is the visitor IP Fly sees
 * (rate-limit.ts clientIp; podway.io is served by Fly directly, not proxied), an IPv6 address cut to its
 * /64 (one home rotates through it). Only a peppered sha256 is stored, never the IP.
 * The launch request's IP alone missed 14 of the first 38 free pods (2026-12-21): a visitor signs in from one
 * address and launches from another (dual-stack v4/v6, a rotating proxy) — two accounts whose sessions share
 * one IPv6 got two free pods. So the networks of the account's sign-in sessions count too: checked and recorded.
 * A network that more than SHARED_ACCOUNTS accounts signed in from is skipped (owner, 2026-12-21): a shared VPN
 * exit blocked a real user on every network after one other account made a free pod through it.
 * The device counts too (owner, 2026-12-24: one phone made 5 accounts, each from a new address): a random id in a
 * 30-day cookie, set when the free pod is made. Hashed and stored like a network, never skipped as shared.
 * ponytail: another browser or cleared cookies pass; check-then-record is not atomic; two launches in the same second can both pass. Fine for a speed bump.
 */
const WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
const SHARED_ACCOUNTS = 2;
export const DEVICE_COOKIE = "podway_device";
export const DEVICE_COOKIE_MAX_AGE = WINDOW_MS / 1000;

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

/** Privacy-relay and common disposable mail domains (a domain or any subdomain of one). A bot farm made 24
 * GitHub accounts on @duck.com relays in a day (owner, 2026-12-20): no free pod for these. */
export const RELAY_EMAIL_DOMAINS = [
  "duck.com", "relay.firefox.com", "mozmail.com", "privaterelay.appleid.com",
  "simplelogin.com", "simplelogin.io", "simplelogin.fr", "aleeas.com", "slmail.me",
  "anonaddy.com", "anonaddy.me", "addy.io",
  "mailinator.com", "guerrillamail.com", "sharklasers.com", "10minutemail.com", "temp-mail.org",
  "yopmail.com", "maildrop.cc", "trashmail.com", "dispostable.com", "getnada.com", "tinkmail.me",
  // Real ISP mail, but the bot farm used it (owner accepts blocking rare real users; support helps).
  "freenet.de", "freenet-mail.de",
  // One person made 3 accounts here, each for another free pod (owner, 2026-12-25; support helps a real student).
  "park.edu",
];

export function isRelayEmail(email: string): boolean {
  const domain = email.slice(email.lastIndexOf("@") + 1).trim().toLowerCase();
  return RELAY_EMAIL_DOMAINS.some((d) => domain === d || domain.endsWith(`.${d}`));
}

const NEW_GITHUB_MS = 7 * 24 * 60 * 60 * 1000;

/** True when this launch is on the free path (no card, no credit, no exemption: admin, self-host, billing
 * off, a support-restored or creator-* offer). */
async function onFreePath(userId: string, email: string, offer: string | null): Promise<boolean> {
  if (isAdmin(email) || editionOss() || !stripeConfigured()) return false;
  if (offer === "support-restored" || offer?.startsWith("creator-")) return false;
  const billing = await getBillingService().getAccount(userId);
  return !billing.hasCard && billing.creditCents <= 0;
}

const countedRefusals = new Set<string>();
/** Count a refused free pod in PostHog: the reason only, never who. One event per account and reason, so a retry
 * is not a second person. ponytail: remembered per process, so a deploy can count someone again. */
export function countFreePodRefusal(userId: string, reason: "relay-email" | "new-github" | "quiet-github" | "network" | "denied"): void {
  const key = `${userId}:${reason}`;
  if (countedRefusals.has(key)) return;
  countedRefusals.add(key);
  try {
    const ph = getPostHogClient();
    ph?.capture({ distinctId: randomUUID(), event: "free_pod_refused", properties: { reason, $process_person_profile: false, $geoip_disable: true } });
    void ph?.flush().catch(() => undefined);
  } catch (err) {
    log.warn("free_pod_refusal_count_failed", { err }); // a counter never breaks a launch
  }
}

/** Before a launch: `blocked` (relay/disposable email, GitHub login < 7 days old or with no public activity) or `taken` (another account's
 * free pod on one of this account's networks: the launch IP's or a sign-in session's) refuses it; `hashes` are
 * recorded once the pod exists. */
export async function freePodNetwork(userId: string, email: string, ip: string, device?: string): Promise<{ free: boolean; blocked: boolean; taken: boolean; hashes: string[] }> {
  const meta = await accountMeta(userId);
  if (!(await onFreePath(userId, email, meta.offer))) return { free: false, blocked: false, taken: false, hashes: [] };
  // Unknown GitHub age (older accounts, Google sign-in, API failure) fails open: auth logs the failure.
  const newGithub = !!meta.githubCreatedAt && Date.now() - meta.githubCreatedAt.getTime() < NEW_GITHUB_MS;
  // Aged bot logins have no public activity: 0 public repos AND 0 followers (unknown = allowed).
  const quietGithub = meta.githubPublicRepos === 0 && meta.githubFollowers === 0;
  if (isRelayEmail(email) || newGithub || quietGithub) {
    log.info("free_pod_account_blocked", { userId, relay: isRelayEmail(email), newGithub, quietGithub });
    countFreePodRefusal(userId, isRelayEmail(email) ? "relay-email" : newGithub ? "new-github" : "quiet-github");
    return { free: true, blocked: true, taken: false, hashes: [] };
  }
  const db = createAppDb();
  const sessions = await db.select({ ip: session.ipAddress }).from(session).where(eq(session.userId, userId));
  const ips = [...new Set([ip, ...sessions.map((s) => s.ip ?? "")].filter(Boolean))];
  const shared = new Set(
    (await db
      .select({ ip: session.ipAddress, n: sql<number>`count(distinct ${session.userId})::int` })
      .from(session)
      .where(inArray(session.ipAddress, ips))
      .groupBy(session.ipAddress))
      .filter((r) => r.n > SHARED_ACCOUNTS)
      .map((r) => r.ip),
  );
  const keys = ips.filter((a) => !shared.has(a));
  if (device) keys.push(`device:${device}`);
  const hashes = [...new Set(keys.map(networkHash).filter((h): h is string => !!h))];
  if (!hashes.length) return { free: true, blocked: false, taken: false, hashes };
  const [other] = await db
    .select({ id: freePodNetworks.id })
    .from(freePodNetworks)
    .where(and(inArray(freePodNetworks.ipHash, hashes), ne(freePodNetworks.userId, userId), gt(freePodNetworks.createdAt, new Date(Date.now() - WINDOW_MS))))
    .limit(1);
  if (other) countFreePodRefusal(userId, "network");
  return { free: true, blocked: false, taken: !!other, hashes };
}

export async function recordFreePodNetwork(hashes: string[], userId: string): Promise<void> {
  if (hashes.length) await createAppDb().insert(freePodNetworks).values(hashes.map((ipHash) => ({ ipHash, userId })));
}
