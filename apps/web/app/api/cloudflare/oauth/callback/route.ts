import "server-only";
import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { createLogger } from "@podway/shared/log";
import { getCurrentUser, editionOss } from "@/lib/session";
import { exchangeCodeForToken, OAUTH_CALLBACK_PATH, CF_OAUTH_COOKIE, safeReturnPath } from "@/lib/cloudflare-oauth";
import { customDomainService } from "@/lib/custom-domain-service";
import { writeCustomDomainRecords } from "@/lib/cloudflare-dns";
import { storeCloudflareConnection } from "@/lib/cloudflare-connection";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const log = createLogger("web-cf-oauth-callback");

/** Status markers the wizard reads from `?cf=`: what to tell the owner on return. */
type CfStatus = "ok" | "declined" | "cferror" | "badstate" | "notzone" | "scope" | "blocked" | "error";

/**
 * Cloudflare OAuth callback: validate the CSRF `state` against our short-lived cookie, exchange the
 * `code` for tokens SERVER-side, store them encrypted (cloudflare-stay-connected: later domains, changes and
 * removals reuse them), then write the custom domain's records into the owner's zone. Any failure leaves the manual records intact and bounces
 * back with a specific `?cf=` reason. The token is never sent to the client and never logged.
 */
export async function GET(req: Request): Promise<Response> {
  const url = new URL(req.url);
  // Redirect to the app's canonical URL, NOT url.origin — behind Fly, url.origin is the pod's internal
  // 0.0.0.0:3000 bind (velsa, 2026-08-31, the GitHub flow hit this).
  const base = process.env.BETTER_AUTH_URL?.trim().replace(/\/+$/, "") || url.origin;

  const jar = await cookies();
  const raw = jar.get(CF_OAUTH_COOKIE)?.value;
  jar.delete(CF_OAUTH_COOKIE);
  let saved: { state?: string; verifier?: string; slug?: string; host?: string; returnPath?: string } = {};
  try {
    saved = raw ? JSON.parse(raw) : {};
  } catch {
    /* corrupt cookie → fail closed below */
  }

  const back = (status: CfStatus, reason?: string, extra: Record<string, string | undefined> = {}): Response => {
    const dest = new URL(safeReturnPath(saved.returnPath), base);
    dest.searchParams.set("cf", status);
    if (reason) dest.searchParams.set("cfreason", reason);
    for (const [k, v] of Object.entries(extra)) if (v) dest.searchParams.set(k, v);
    return NextResponse.redirect(dest);
  };

  if (editionOss()) return NextResponse.redirect(new URL("/dashboard", base));
  const user = await getCurrentUser();
  if (!user) return NextResponse.redirect(new URL("/signin", base));

  // access_denied = the owner pressed Cancel on Cloudflare — expected, not a failure. Any other error is
  // Cloudflare refusing the request itself (e.g. invalid_scope, 2026-11-30: the client stopped allowing
  // `openid`) — log it, and tell the owner it was refused, not that they cancelled.
  const oauthError = url.searchParams.get("error");
  if (oauthError === "access_denied") return back("declined");
  if (oauthError) {
    const code = oauthError.replace(/[^a-z0-9_]/gi, "").slice(0, 40) || "unknown";
    log.warn("cloudflare_oauth_error", {
      error: code,
      error_description: url.searchParams.get("error_description")?.slice(0, 200) ?? null,
      hostname: saved.host ?? null,
    });
    return back("cferror", code);
  }

  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  if (!code || !state || !saved.state || state !== saved.state || !saved.verifier || !saved.slug || !saved.host) {
    log.warn("cf_oauth_state_mismatch", { hasCode: !!code, hasState: !!state, hasCookie: !!saved.state });
    return back("badstate");
  }

  let token: string;
  try {
    const tokens = await exchangeCodeForToken({ code, redirectUri: `${base}${OAUTH_CALLBACK_PATH}`, verifier: saved.verifier });
    await storeCloudflareConnection(user.id, tokens);
    token = tokens.accessToken;
  } catch (e) {
    log.error("cf_oauth_exchange_failed", { userId: user.id, err: e });
    return back("error");
  }

  try {
    const svc = customDomainService();
    // Re-fetch the domain server-side (never trust the cookie's host as the record source): confirm it
    // still belongs to this pod and get the exact records we already show manually.
    const domains = await svc.listForPod(saved.slug);
    const domain = domains.find((d) => d.hostname === saved.host);
    if (!domain) return back("error");
    // The second name of a bare domain + www pair lives in the same zone: write its records too.
    const pairNames = domains.filter((d) => d.redirectTo === domain.hostname);
    const records = [domain, ...pairNames]
      .flatMap((d) => svc.dnsRecordsFor(d))
      .map((r) => ({ type: r.type, name: r.name, value: r.value }));

    const result = await writeCustomDomainRecords(token, domain.hostname, records);
    if (!result.ok) {
      log.warn("cf_oauth_write_failed", { userId: user.id, hostname: domain.hostname, reason: result.reason, message: result.message.slice(0, 300) });
      if (result.reason === "not_on_cloudflare") return back("notzone");
      if (result.reason === "scope") return back("scope");
      // What blocks the write travels as structured params; the wizard rebuilds the one line from them
      // (lib/cloudflare-dns-copy.ts) — never free text in the URL. A plain API error carries Cloudflare's
      // own message, shown after a fixed prefix.
      if (result.block) {
        const b = result.block;
        return back("blocked", b.reason, { cfname: b.names.join(","), cftype: b.type, cfworker: b.worker });
      }
      return back("error", "api_error", { cfmsg: result.message.replace(/[^\x20-\x7e]/g, "").slice(0, 160) });
    }

    // Records are in DNS now — kick verification so the wizard flips to "Verifying"/"Live" sooner.
    try {
      for (const d of [domain, ...pairNames]) {
        await svc.verify(d.id);
        await svc.refreshCert(d.id);
      }
    } catch {
      /* best-effort; the wizard's own poll will pick it up regardless */
    }
    return back("ok");
  } catch (e) {
    log.error("cf_oauth_write_error", { userId: user.id, err: e });
    return back("error");
  }
}
