import "server-only";
import { createAppDb, cloudflareConnections, eq } from "@podway/db";
import { encryptSecret, decryptSecret } from "@podway/shared/crypto";
import { refreshAccessToken, type CloudflareTokens } from "@/lib/cloudflare-oauth";

/**
 * The owner's Cloudflare connection (cloudflare-stay-connected). Same contract as github-connect.ts: tokens
 * are stored ENCRYPTED (AES-256-GCM under PODWAY_CRED_KEY) and NEVER returned to the client or logged —
 * callers get a status, or (server-only) a usable access token. An expired access token is refreshed with
 * the stored refresh token; with no refresh token the connection simply ends at expiry ("expired").
 */

export type CloudflareStatus = "connected" | "expired" | "none";

/** Refresh this long before the access token's stated expiry, so a slow write never uses a dying token. */
const EARLY_MS = 60_000;

async function row(userId: string) {
  const rows = await createAppDb().select().from(cloudflareConnections).where(eq(cloudflareConnections.userId, userId));
  return rows[0] ?? null;
}

function expiresAt(t: CloudflareTokens, now = Date.now()): Date | null {
  return t.expiresIn ? new Date(now + t.expiresIn * 1000) : null;
}

/** Store (replace) the owner's connection from a fresh token response. */
export async function storeCloudflareConnection(userId: string, t: CloudflareTokens): Promise<void> {
  const db = createAppDb();
  await db.delete(cloudflareConnections).where(eq(cloudflareConnections.userId, userId));
  await db.insert(cloudflareConnections).values({
    userId,
    accessEnc: encryptSecret(t.accessToken),
    refreshEnc: t.refreshToken ? encryptSecret(t.refreshToken) : null,
    accessExpiresAt: expiresAt(t),
  });
}

/** Connected, expired (needs a new Connect), or none. NEVER the token. */
export async function cloudflareStatus(userId: string): Promise<CloudflareStatus> {
  const r = await row(userId);
  if (!r) return "none";
  const live = !r.accessExpiresAt || r.accessExpiresAt.getTime() - EARLY_MS > Date.now();
  return live || r.refreshEnc ? "connected" : "expired";
}

/**
 * A usable access token — SERVER-ONLY. Refreshes (and re-stores, since Cloudflare may rotate the refresh
 * token) when the stored one is at or near expiry. Null when there is no connection, it expired without a
 * refresh token, or the refresh was refused (then the row is removed: the owner must Connect again).
 */
export async function cloudflareAccessToken(userId: string): Promise<string | null> {
  const r = await row(userId);
  if (!r) return null;
  try {
    if (!r.accessExpiresAt || r.accessExpiresAt.getTime() - EARLY_MS > Date.now()) return decryptSecret(r.accessEnc);
    if (!r.refreshEnc) return null;
    const t = await refreshAccessToken(decryptSecret(r.refreshEnc));
    await storeCloudflareConnection(userId, { ...t, refreshToken: t.refreshToken ?? decryptSecret(r.refreshEnc) });
    return t.accessToken;
  } catch {
    // A refused refresh (revoked on Cloudflare) or an undecryptable row: drop it so the UI offers Connect.
    await disconnectCloudflare(userId).catch(() => {});
    return null;
  }
}

/** Forget the connection. ponytail: tokens are dropped, not revoked at Cloudflare — the owner can revoke the
 * app in their Cloudflare profile; add a revoke call if Cloudflare documents one for self-managed clients. */
export async function disconnectCloudflare(userId: string): Promise<void> {
  await createAppDb().delete(cloudflareConnections).where(eq(cloudflareConnections.userId, userId));
}
