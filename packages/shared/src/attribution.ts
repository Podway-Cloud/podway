/**
 * Deep-link referral attribution (deeplink-onboarding, `/start?app=<slug>&ref=<source>`). `ref` is
 * opaque, user-supplied text lifted straight off a URL — it is attribution data, never trusted
 * markup, so it is validated at every write path (never just once at the edge): length-capped and
 * charset-restricted so it can't carry HTML/script content, blow out the column, or be used to
 * smuggle anything through a value that's stored verbatim and later rendered in an admin view.
 * A value outside that shape is treated as ABSENT (null) rather than rejected loudly — the wrong
 * `ref` is not worth failing a sign-in or a pod launch over.
 */

export const REF_MAX_LEN = 128;

/** Letters, digits, underscore, dot, hyphen — plenty for a campaign/source tag
 * ("hn", "partner-x", "utm.show-hn"), nothing that could read as markup or a path. */
const REF_RE = /^[A-Za-z0-9_.-]{1,128}$/;

/** Validate + normalize a `ref` value from a query param, cookie, or stored column. Returns null
 * for anything missing, oversized, or outside the allowed charset. */
/** First-touch ref cookie (2026-10-13): any page opened with ?ref= remembers it, so a landing whose
 * buttons do not carry the ref (/, /selfhost, /agent-computer) still credits the link that brought
 * the visitor. Set once (first touch wins), 30 days; read when the account is ready (/start, dashboard). */
export const REF_COOKIE = "pw_ref";
export const REF_COOKIE_MAX_AGE = 30 * 24 * 3600;

export function sanitizeRef(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim().slice(0, REF_MAX_LEN);
  return REF_RE.test(trimmed) ? trimmed : null;
}

/** First-touch UTM tags (GTM, 2026-10-24: "carry ref + utm_* through sign-in into the account, so we
 * can see the next step per campaign"). Same life as REF_COOKIE: set once from the first page that has
 * any utm_*, read when the account is ready, stored once on the account. Each value is held to the ref
 * charset — attribution data, never markup. */
export const UTM_COOKIE = "pw_utm";
export const UTM_KEYS = ["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term"] as const;

/** `utm_source=x&utm_campaign=y` from URL params (known keys only, each value sanitized), or null. */
export function utmFromParams(params: URLSearchParams): string | null {
  const out = new URLSearchParams();
  for (const k of UTM_KEYS) {
    const v = sanitizeRef(params.get(k)?.slice(0, 64));
    if (v) out.set(k, v);
  }
  return out.size ? out.toString() : null;
}

/** Re-validate a stored/cookie UTM string (it is user-controlled too). */
export function sanitizeUtm(raw: string | null | undefined): string | null {
  if (typeof raw !== "string" || raw.length > 400) return null;
  try {
    return utmFromParams(new URLSearchParams(raw));
  } catch {
    return null;
  }
}

/** First-touch referrer + landing path (GTM, 2026-11-25: "which channel did a sign-up come from"). Same
 * life as REF_COOKIE: written once, on the first page load that finds no such cookie, read when the
 * account is ready and stored once on the account. `r` = the referring page as origin + path (no query
 * string, which can carry tokens or emails), empty for a direct or same-site visit; `p` = the path the
 * visitor first landed on (no query). Taken from the page request's Referer header, which is what
 * document.referrer reports for that page. */
export const FIRST_TOUCH_COOKIE = "pw_ft";
export const FT_REFERRER_MAX = 300;
export const FT_PATH_MAX = 200;

export type FirstTouch = { referrer: string | null; landingPath: string };

/** `https://news.ycombinator.com/item` from a Referer value; null for a missing, non-http(s) or
 * same-site referrer (`host` is this request's Host; a leading `www.` is ignored on both sides). */
export function cleanReferrer(raw: string | null | undefined, host: string | null | undefined): string | null {
  if (!raw) return null;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  const bare = (h: string) => h.toLowerCase().replace(/:\d+$/, "").replace(/^www\./, "");
  if (host && bare(u.host) === bare(host)) return null;
  const out = u.origin + u.pathname;
  return out.length <= FT_REFERRER_MAX ? out : null;
}

/** A path only, held to a sane shape (it is shown in an admin view later). */
function cleanPath(raw: string | null | undefined): string | null {
  if (typeof raw !== "string" || !raw.startsWith("/") || raw.startsWith("//")) return null;
  const p = raw.split(/[?#]/)[0];
  return p.length <= FT_PATH_MAX && /^[A-Za-z0-9/_.~%-]+$/.test(p) ? p : null;
}

/** The pw_ft cookie value for a first page load, or null when the path is unusable. */
export function firstTouchCookieValue(referer: string | null, host: string | null, pathname: string): string | null {
  const p = cleanPath(pathname);
  if (!p) return null;
  return new URLSearchParams({ r: cleanReferrer(referer, host) ?? "", p }).toString();
}

/** Re-validate a pw_ft cookie (user-controlled): null unless it holds a clean landing path. */
export function parseFirstTouch(raw: string | null | undefined): FirstTouch | null {
  if (typeof raw !== "string" || raw.length > 1000) return null;
  try {
    const q = new URLSearchParams(raw);
    const landingPath = cleanPath(q.get("p"));
    if (!landingPath) return null;
    // The stored referrer is re-checked as a URL; same-site was already dropped when it was written.
    return { referrer: cleanReferrer(q.get("r"), null), landingPath };
  } catch {
    return null;
  }
}
