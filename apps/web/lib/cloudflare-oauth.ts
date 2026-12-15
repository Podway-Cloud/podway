import "server-only";
import { createHash, randomBytes } from "node:crypto";

/**
 * Cloudflare OAuth (self-managed OAuth clients, GA 2026-06-03) — the "Connect Cloudflare" one-click
 * DNS auto-setup. Authorization-Code + PKCE (S256), confidential client (Client Secret Basic). After
 * the owner consents we get an access token (and a refresh token when the client allows it), stored
 * ENCRYPTED per owner (lib/cloudflare-connection.ts, cloudflare-stay-connected) and reused to add, update
 * and remove the records of their custom domains. The token is obtained
 * and used SERVER-side only; it never reaches the browser and is never logged.
 *
 * Scope strings are Cloudflare's dot-delimited permission ids (confirmed live against
 * GET /client/v4/oauth/scopes): "DNS Write" = `dns.write`, "Zone Read" = `zone.read`. No `openid`: the
 * Cloudflare client no longer allows it (invalid_scope, 2026-11-30), and we never read an id_token anyway.
 * `offline_access` (a refresh token, so the connection outlives the
 * access token) is NOT in the default: asking for it while the OAuth client lacks the refresh_token grant
 * would break Connect. Once the client allows that grant, set `CLOUDFLARE_OAUTH_SCOPE` to
 * "dns.write zone.read offline_access" (no redeploy needed beyond the secret).
 */

const CLIENT_ID = process.env.CLOUDFLARE_OAUTH_CLIENT_ID;
const CLIENT_SECRET = process.env.CLOUDFLARE_OAUTH_CLIENT_SECRET;
const SCOPE = process.env.CLOUDFLARE_OAUTH_SCOPE?.trim() || "dns.write zone.read";

const AUTHORIZE_URL = "https://dash.cloudflare.com/oauth2/auth";
const TOKEN_URL = "https://dash.cloudflare.com/oauth2/token";

/** The path Cloudflare redirects back to; must match the OAuth client's registered redirect URI. */
export const OAUTH_CALLBACK_PATH = "/api/cloudflare/oauth/callback";

/** Name of the short-lived httpOnly cookie carrying the PKCE verifier + CSRF state + slug/host. Lives
 * here (a `server-only`, non-`"use server"` module) so both the start action and the callback route
 * can import it — a `"use server"` file may export ONLY async functions, so this const cannot live in
 * cloudflare-connect-actions.ts. */
export const CF_OAUTH_COOKIE = "cf_oauth";

/** Same-origin return paths only — never an absolute/`//host` URL (open-redirect guard). */
export function safeReturnPath(p: string | null | undefined): string {
  if (typeof p !== "string" || !p.startsWith("/") || p.startsWith("//")) return "/dashboard";
  return p;
}

/** Available only when BOTH the client id and secret are set. Without them the wizard hides the button
 * and the manual DNS records stay the universal fallback — shipping never breaks an unconfigured env. */
export function cloudflareOAuthConfigured(): boolean {
  return !!CLIENT_ID && !!CLIENT_SECRET;
}

function base64url(buf: Buffer): string {
  return buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** A PKCE pair: a high-entropy verifier (kept server-side in the state cookie) and its S256 challenge
 * (sent in the authorize URL). Defense in depth on top of the confidential-client secret. */
export function makePkce(): { verifier: string; challenge: string } {
  const verifier = base64url(randomBytes(32));
  const challenge = base64url(createHash("sha256").update(verifier).digest());
  return { verifier, challenge };
}

/** A random CSRF `state` (bound to a short-lived httpOnly cookie by the caller). */
export function makeState(): string {
  return randomBytes(16).toString("hex");
}

/** The Cloudflare authorize URL — the browser is sent here; the owner picks the account and consents. */
export function buildAuthorizeUrl(opts: { state: string; challenge: string; redirectUri: string }): string {
  if (!CLIENT_ID) throw new Error("Cloudflare OAuth isn't configured");
  const p = new URLSearchParams({
    client_id: CLIENT_ID,
    response_type: "code",
    redirect_uri: opts.redirectUri,
    scope: SCOPE,
    state: opts.state,
    code_challenge: opts.challenge,
    code_challenge_method: "S256",
  });
  return `${AUTHORIZE_URL}?${p.toString()}`;
}

/** What the token endpoint returns that we keep. `refreshToken` exists only when the OAuth client allows the
 * refresh_token grant and the scope asks for `offline_access` (cloudflare-stay-connected D2). */
export interface CloudflareTokens {
  accessToken: string;
  refreshToken: string | null;
  expiresIn: number | null; // seconds
}

async function tokenRequest(params: Record<string, string>): Promise<CloudflareTokens> {
  if (!CLIENT_ID || !CLIENT_SECRET) throw new Error("Cloudflare OAuth isn't configured");
  const basic = Buffer.from(`${CLIENT_ID}:${CLIENT_SECRET}`).toString("base64");
  const res = await fetch(TOKEN_URL, {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/x-www-form-urlencoded",
      Authorization: `Basic ${basic}`,
    },
    body: new URLSearchParams(params),
    signal: AbortSignal.timeout(10_000),
  });
  const d = (await res.json().catch(() => ({}))) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    error?: string;
    error_description?: string;
  };
  if (!res.ok || !d.access_token) {
    // error/error_description are Cloudflare's OAuth error codes — safe to surface; no token here.
    throw new Error(d.error_description || d.error || `Cloudflare token request failed (${res.status})`);
  }
  return {
    accessToken: d.access_token,
    refreshToken: d.refresh_token || null,
    expiresIn: typeof d.expires_in === "number" ? d.expires_in : null,
  };
}

/** Exchange the callback `code` for tokens — Client Secret Basic, server-side, so the secret never reaches
 * the client. `redirectUri` and `verifier` must match the ones that started the flow. */
export function exchangeCodeForToken(opts: { code: string; redirectUri: string; verifier: string }): Promise<CloudflareTokens> {
  return tokenRequest({
    grant_type: "authorization_code",
    code: opts.code,
    redirect_uri: opts.redirectUri,
    code_verifier: opts.verifier,
  });
}

/** A new access token from a stored refresh token (Cloudflare may rotate the refresh token too). */
export function refreshAccessToken(refreshToken: string): Promise<CloudflareTokens> {
  return tokenRequest({ grant_type: "refresh_token", refresh_token: refreshToken });
}
