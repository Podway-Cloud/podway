/**
 * Cloudflare Turnstile on social sign-in, as a SIGNAL only (owner, 2026-12-23). As a hard gate (2026-12-20) it cut
 * the share of people who got in from 65-87% to 42-54% a day. Now it never refuses a sign-in: the outcome is kept
 * on the new account and only adds to the free-pod risk score (apps/web/lib/free-pod-risk.ts).
 *
 * passed / failed: Cloudflare's answer. missing: the browser sent no token (blocked script, widget error, not ready
 * in time, a direct API call). unknown: we could not ask (siteverify slow, down, or our key is wrong); never held
 * against the person.
 */
export type TurnstileOutcome = "passed" | "failed" | "missing" | "unknown";

/** How long a sign-in may wait for siteverify (it normally answers in well under 300 ms). */
const SITEVERIFY_TIMEOUT_MS = 1000;
/** The only error codes that say something about the token; any other one is our or Cloudflare's fault. */
const BAD_TOKEN = ["invalid-input-response", "timeout-or-duplicate"];

/** Never throws, never takes longer than the timeout. */
export async function verifyTurnstile(secret: string, token: string | null | undefined): Promise<TurnstileOutcome> {
  if (!token) return "missing";
  try {
    const res = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ secret, response: token }),
      signal: AbortSignal.timeout(SITEVERIFY_TIMEOUT_MS),
    });
    const r = (await res.json()) as { success?: boolean; "error-codes"?: string[] };
    if (r.success === true) return "passed";
    return r["error-codes"]?.some((c) => BAD_TOKEN.includes(c)) ? "failed" : "unknown";
  } catch {
    return "unknown";
  }
}
