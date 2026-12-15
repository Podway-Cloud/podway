/**
 * The viewer's time zone and language for the remote sign-in browser (agent-credentials: remote
 * sign-in) — so the pod's Chrome reports the owner's own zone and language like their real browser
 * does. Both come from the client: the gateway forwards only values that pass these, and pod-agent
 * re-checks before they reach an env var or a Chrome flag. Anything else → null (the pod default).
 */

/** An IANA zone name ("Europe/Berlin", "America/Argentina/Buenos_Aires", "UTC", "Etc/GMT+1"). */
export function safeTimeZone(v: unknown): string | null {
  return typeof v === "string" && v.length <= 64 && /^[A-Za-z][A-Za-z0-9_+-]*(\/[A-Za-z0-9_+-]+){0,2}$/.test(v) ? v : null;
}

/** A BCP-47 language tag ("en", "de-DE", "zh-Hant-TW"). */
export function safeLang(v: unknown): string | null {
  return typeof v === "string" && v.length <= 35 && /^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8}){0,4}$/.test(v) ? v : null;
}
