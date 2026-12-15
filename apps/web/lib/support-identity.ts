import { createHmac } from "node:crypto";

/**
 * The identity hash for PostHog Support's verified-identity mode: HMAC-SHA256 of the
 * user's distinct_id (their podway user id, the same value we `posthog.identify` with)
 * keyed by the team secret. Computed server-side ONLY — the secret never reaches the
 * client; just the hash does, which the widget verifies so a user's support tickets
 * follow them across browsers/devices.
 *
 * Returns null when `POSTHOG_SUPPORT_SECRET` isn't set, so the widget simply runs in
 * unverified (per-browser) mode until the secret exists — no-op, never an error.
 */
export function supportIdentityHash(distinctId: string): string | null {
  const secret = process.env.POSTHOG_SUPPORT_SECRET;
  if (!secret || !distinctId) return null;
  return createHmac("sha256", secret).update(distinctId).digest("hex");
}

/**
 * Support chat (dashboard spec: "Support chat"): self-hosted Chatwoot on the "podway support" pod.
 * Cloud only, and only once all three are set — URL + website token (public) and the inbox's
 * identity-validation secret (server-only). The identifier_hash proves to Chatwoot that the widget
 * user IS this Podway user, so one user can never open another's conversation.
 */
export function chatwootConfig(): { url: string; websiteToken: string; secret: string } | null {
  const url = process.env.CHATWOOT_URL?.replace(/\/+$/, "");
  const websiteToken = process.env.CHATWOOT_WEBSITE_TOKEN;
  const secret = process.env.CHATWOOT_HMAC_SECRET;
  if (process.env.PODWAY_EDITION === "oss" || !url || !websiteToken || !secret) return null;
  return { url, websiteToken, secret };
}

export function chatwootIdentifierHash(userId: string, secret: string): string {
  return createHmac("sha256", secret).update(userId).digest("hex");
}
