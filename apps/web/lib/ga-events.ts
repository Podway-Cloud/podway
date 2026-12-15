import { readConsentFromDocument } from "./consent";

/**
 * GA4 funnel events (sign_up, pod_created). Client-side gtag only, cloud only (self-host loads no
 * Google tag — app/layout.tsx), and ONLY with analytics consent granted: Consent Mode would otherwise
 * still send a cookieless ping, and we promise nothing is captured before Accept.
 */

/** better-auth signs you in as part of sign-up, so the sign-up session starts within seconds of the
 * account. A later sign-in (another device, after sign-out) opens a session well after that. */
const SIGNUP_SESSION_MS = 60_000;
/** How long a not-yet-sent sign_up stays queued (waiting for gtag to load or for Accept). */
const SIGNUP_PENDING_MS = 24 * 3600_000;

/** Is this the session that created the account (→ one sign_up), rather than a returning sign-in? */
export function isSignupSession(userCreatedAt: string | undefined, sessionCreatedAt: string | undefined, now: number): boolean {
  if (!userCreatedAt || !sessionCreatedAt) return false;
  const u = Date.parse(userCreatedAt);
  const s = Date.parse(sessionCreatedAt);
  return s - u >= -5_000 && s - u < SIGNUP_SESSION_MS && now - u < SIGNUP_PENDING_MS;
}

/** GA `method` for the account's provider rows (better-auth `account.providerId`). */
export function signupMethod(providerIds: string[]): string {
  if (providerIds.includes("github")) return "github";
  if (providerIds.includes("google")) return "google";
  return providerIds.includes("credential") ? "email" : providerIds[0] ?? "unknown";
}

/** Send one GA event if gtag is loaded AND analytics consent is granted. Returns whether it was sent. */
export function sendGaEvent(name: string, params: Record<string, unknown>): boolean {
  if (typeof window === "undefined" || typeof window.gtag !== "function") return false;
  if (readConsentFromDocument() !== "granted") return false;
  try {
    window.gtag("event", name, params);
    return true;
  } catch {
    return false;
  }
}

function once(key: string, send: () => boolean): boolean {
  try {
    if (localStorage.getItem(key)) return true;
    if (!send()) return false;
    localStorage.setItem(key, "1");
    return true;
  } catch {
    return true; // ponytail: no storage → can't dedupe, so drop the event rather than repeat it per page
  }
}

/** Flush the queued sign-up for this account: the Google Ads conversion (owner, 2026-10-14: not
 * consent-gated) as soon as gtag is up, and GA `sign_up` once consent is granted. Each at most once per
 * browser. Returns true when nothing is left to send. */
export function flushSignup(userId: string, method: string): boolean {
  if (typeof window === "undefined" || typeof window.gtag !== "function") return false;
  const ads = once(`pw_signup_ads:${userId}`, () => {
    window.gtag!("event", "conversion", { send_to: "AW-18501280601/fKyYCLy8g50dENnGjPZE" });
    return true;
  });
  const ga = once(`pw_signup_ga:${userId}`, () => sendGaEvent("sign_up", { method }));
  return ads && ga;
}

/** Fired by the consent banner after a choice, so a queued sign_up can go out without a reload. */
export const CONSENT_EVENT = "pw-consent";
