import "server-only";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getSessionWithRetry } from "@podway/auth";
import { authConfigured, getAuth } from "./auth";
import { REQUEST_PATH_HEADER, signInUrlFor } from "./signin-callback";

/** OSS / self-host single-tenant edition (one owner, no cloud account surfaces). The owner is
 * authenticated by a real session (self-host-auth-gate) — this flag no longer implies "no login". */
export function editionOss(): boolean {
  return process.env.PODWAY_EDITION === "oss";
}

export interface CurrentUser {
  id: string;
  email: string;
  name: string;
  image?: string | null;
  /** Whether the auth provider verified this email. GitHub OAuth always does; a future
   * unverified provider must not clear the admin gate on an allowlist match alone. */
  emailVerified: boolean;
  /** Account creation time (ISO) — the Google Ads sign-up conversion fires only for a minutes-old account. */
  createdAt?: string;
  /** When this session started (ISO) — equal to `createdAt` (±seconds) only for the sign-up session. */
  sessionCreatedAt?: string;
}

/**
 * Resolve the current session to a user, or null. The user id is the `ownerId`
 * used with @podway/control-plane. Returns null when auth isn't configured, so
 * pages render as logged-out rather than crashing.
 */
export async function getCurrentUser(): Promise<CurrentUser | null> {
  // Both editions now resolve the same way — a signed-in better-auth session. OSS differs only in
  // HOW you sign in (email+password owner vs GitHub) and is "configured" without GitHub creds
  // (see isAuthConfigured). No more hardcoded local owner: the owner is a real, created account.
  if (!authConfigured()) return null;
  // Retry a transient DB connection blip rather than crash the dashboard to an error page.
  const session = await getSessionWithRetry(getAuth(), await headers());
  if (!session?.user) return null;
  const u = session.user;
  return {
    id: u.id,
    email: u.email,
    name: u.name,
    image: u.image,
    emailVerified: Boolean(u.emailVerified),
    createdAt: u.createdAt ? new Date(u.createdAt).toISOString() : undefined,
    sessionCreatedAt: session.session?.createdAt ? new Date(session.session.createdAt).toISOString() : undefined,
  };
}

/** Require an authenticated user; redirect to sign-in otherwise. */
export async function requireUser(): Promise<CurrentUser> {
  const user = await getCurrentUser();
  if (!user) redirect(signInUrlFor((await headers()).get(REQUEST_PATH_HEADER)));
  return user;
}
