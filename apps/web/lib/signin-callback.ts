const SIGNIN_ORIGIN = "https://podway.invalid";

export function resolveSignInCallback(next?: string): string {
  if (!next || !next.startsWith("/") || next.startsWith("//") || next.startsWith("/\\")) {
    return "/dashboard";
  }

  try {
    const url = new URL(next, SIGNIN_ORIGIN);
    if (url.origin !== SIGNIN_ORIGIN) return "/dashboard";
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return "/dashboard";
  }
}

/** Request header the proxy sets on gated pages: the path + query the visitor asked for. */
export const REQUEST_PATH_HEADER = "x-podway-path";

/** /signin for a signed-out visitor, carrying where they were going as ?next= (validated, same-origin only). */
export function signInUrlFor(path?: string | null): string {
  const next = resolveSignInCallback(path ?? undefined);
  return next === "/dashboard" ? "/signin" : `/signin?next=${encodeURIComponent(next)}`;
}
