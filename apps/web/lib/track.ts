import posthog from "posthog-js";

/**
 * Fire an analytics event that can NEVER break the thing it measures.
 *
 * Every client-side `posthog.capture(...)` in this app sat as the first statement of a
 * handler whose real work came next — sign-in, launch, suspend, resume, update, delete,
 * waitlist submit. So anything capture can throw (an uninitialised client, a missing or
 * blocked token, an adblocker, a browser extension) took the user's action with it, and the
 * UI simply appeared to ignore the click. The server side already states this rule in
 * `lib/actions.ts`: "Analytics must never be able to fail — or slow — the operation it
 * observes." This is the client half.
 *
 * Deliberately swallows: there is no user-facing recovery for a lost metric, and surfacing
 * one would be strictly worse than the missing datapoint.
 */
/**
 * The Claude sign-in outcome (owner, 2026-11-05: 7 of 13 sign-ups stopped at this step and nothing said
 * why). One event for both outcomes; a failure also goes to PostHog error capture, because a caught
 * error never reaches `capture_exceptions`. Never pass the code, the link or an email in `props`.
 */
export function trackSigninResult(
  result: "success" | "fail",
  props: { agent: string; reason?: string; plan?: string | null; error?: string },
): void {
  track("claude_signin_result", { result, ...props });
  if (result !== "fail") return;
  try {
    posthog.captureException(new Error(`claude sign-in failed: ${props.reason ?? "unknown"}`), props);
  } catch {
    /* never break the flow it measures */
  }
}

/** `beacon`: the click navigates away in the same tab, so send now by sendBeacon (survives the unload) instead
 * of the batch queue, which the navigation drops (blog_cta_click had 0 records in 28 days, 2026-12-14). */
export function track(event: string, props: Record<string, unknown> = {}, opts: { beacon?: boolean } = {}): void {
  try {
    if (opts.beacon) posthog.capture(event, props, { send_instantly: true, transport: "sendBeacon" });
    else posthog.capture(event, props);
  } catch {
    /* a dropped metric is never worth a broken action */
  }
  // Also a DOM event — e2e asserts on it (no PostHog token there), and it shows in devtools.
  try {
    window.dispatchEvent(new CustomEvent("podway:track", { detail: { event, props } }));
  } catch {
    /* SSR / no window */
  }
}

/** Where the OAuth round trip ended — the tab remembers which provider it left for. */
const SIGNIN_MARK = "pw_signin";

export function markSigninStart(provider: string): void {
  try { sessionStorage.setItem(SIGNIN_MARK, provider); } catch { /* private mode: no metric */ }
}

/**
 * The `sign_in_result` event for a page load after a social sign-in started in this tab, or null.
 * Back on /signin with `?error=` = the provider or better-auth refused; anywhere else = signed in. No PII:
 * the provider and better-auth's error code only.
 */
export function signinResultFrom(
  provider: string | null,
  pathname: string,
  search: string,
): { result: "ok" | "error"; provider: string; error?: string } | null {
  if (!provider) return null;
  const error = new URLSearchParams(search).get("error");
  if (pathname === "/signin") return error ? { result: "error", provider, error: error.slice(0, 64) } : null;
  return { result: "ok", provider };
}

/** Read and clear the marker; fire the event when the round trip finished. Called once per page load. */
export function reportSigninResult(): void {
  try {
    const r = signinResultFrom(sessionStorage.getItem(SIGNIN_MARK), location.pathname, location.search);
    if (!r) return;
    sessionStorage.removeItem(SIGNIN_MARK);
    track("sign_in_result", r);
  } catch { /* never break the page it measures */ }
}

/** What the browser's own passkey step reports when the visitor cancels OR has no passkey here: the two look
 * the same (NotAllowedError), and better-auth's client adds AUTH_CANCELLED for anything else it caught. */
const PASSKEY_CANCELLED = new Set(["AUTH_CANCELLED", "ERROR_CEREMONY_ABORTED", "ERROR_PASSTHROUGH_SEE_CAUSE_PROPERTY"]);

/** The `error` of a failed passkey sign_in_result: "cancelled_or_no_passkey", else the refusal's own code
 * (the server's, e.g. PASSKEY_NOT_FOUND, or the browser's, e.g. ERROR_INVALID_RP_ID). Never a message: no PII. */
export function passkeyFailure(e: { code?: string; status?: number }): string {
  if (e.code && PASSKEY_CANCELLED.has(e.code)) return "cancelled_or_no_passkey";
  return (e.code ?? `http_${e.status ?? 0}`).slice(0, 64);
}
