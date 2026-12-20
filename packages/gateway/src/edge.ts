import { createHmac, timingSafeEqual } from "node:crypto";
import type http from "node:http";
import { mintBridgeToken, verifyBridgeToken, PREVIEW_SESSION_COOKIE } from "@podway/auth/bridge-token";
import type { CustomHostRoute, GatewayConfig, TokenCheck } from "./config.js";
import { cookieValue } from "./server.js";

/**
 * Per-box edge (openspec/changes/per-box-edge). A box runs the SAME GatewayServer in `edge` mode behind
 * Caddy, so preview / custom-domain bytes go visitor ↔ box and never cross Fly. Everything that needs the
 * database or BETTER_AUTH_SECRET stays on the Fly gateway and is asked over WireGuard:
 *   GET  /edge/route?host=<host>  → how to serve this host (pod, its state, its address), or a redirect
 *   POST /edge/token  {token}     → a verified bridge token (+ its successor when due), or null
 * A box authenticates with `Bearer <box>.<hmac(secret, "podway-edge:<box>")>` and is answered ONLY for
 * pods on that box, so a compromised box learns nothing about — and can mint nothing for — another box.
 */

/** What a box edge needs to serve one host. `origin` is set only while the pod can serve. */
export interface EdgeRoute {
  slug: string;
  podId: string;
  ownerId: string;
  previewPublic: boolean;
  previewAppAuth: boolean;
  status: string;
  origin: string | null;
  badge: boolean;
}
export type EdgeAnswer = { route: EdgeRoute } | { redirect: string } | { none: true };

/** The bearer a box presents. Derived from the gateway's secret, so it needs no new Fly secret. */
export function edgeToken(secret: string, box: string): string {
  return `${box}.${createHmac("sha256", secret).update(`podway-edge:${box}`).digest("base64url")}`;
}

/** The box a request authenticates as, or null. Constant-time. */
export function edgeBoxOf(authorization: string | undefined, secret: string): string | null {
  if (!secret || !authorization?.startsWith("Bearer ")) return null;
  const tok = authorization.slice(7);
  const box = tok.slice(0, tok.lastIndexOf("."));
  if (!/^[a-z0-9-]+$/.test(box)) return null;
  const a = Buffer.from(tok);
  const b = Buffer.from(edgeToken(secret, box));
  return a.length === b.length && timingSafeEqual(a, b) ? box : null;
}

export interface EdgeAuthorityDeps {
  secret: string;
  previewBase: string;
  lookup: (slug: string) => Promise<{ podId: string; ownerId: string; previewPublic: boolean; previewAppAuth: boolean } | null>;
  customHost?: (host: string) => Promise<CustomHostRoute>;
  /** The provider (box) a pod lives on: "incus", "incus-phx", … */
  boxOf: (podId: string) => Promise<string>;
  status: (ownerId: string, podId: string) => Promise<string>;
  origin: (podId: string) => Promise<string>;
  badge?: (pod: { podId: string; ownerId: string }) => Promise<boolean>;
  /** Owner of a relay reconnect token (non-consuming) — lets a box edge accept the owner's relay (E8). */
  relayOwner?: (token: string) => Promise<string | null>;
  now?: () => number;
}

const PREVIEW_SESSION_MS = 60 * 60_000;
const RENEW_UNDER_MS = 30 * 60_000;

/** Fly gateway side: answers a box edge. Pure over its deps, for tests. */
export async function edgeAnswer(d: EdgeAuthorityDeps, box: string, host: string): Promise<EdgeAnswer> {
  host = host.split(":")[0]!.toLowerCase();
  const suffix = "." + d.previewBase.toLowerCase();
  let slug: string | null = host.endsWith(suffix) ? host.slice(0, -suffix.length) : null;
  if (slug && !/^[a-z0-9][a-z0-9-]*$/.test(slug)) return { none: true };
  if (!slug) {
    const r = (await d.customHost?.(host)) ?? null;
    if (r && typeof r === "object") return { redirect: r.redirect };
    slug = r;
  }
  if (!slug) return { none: true };
  const pod = await d.lookup(slug);
  if (!pod || (await d.boxOf(pod.podId)) !== box) return { none: true };
  const status = await d.status(pod.ownerId, pod.podId).catch(() => "unavailable");
  const serving = status === "running" || status === "waking";
  return {
    route: {
      slug,
      ...pod,
      status,
      origin: serving ? await d.origin(pod.podId).catch(() => null) : null,
      badge: pod.previewPublic && (await (d.badge?.(pod) ?? Promise.resolve(false)).catch(() => false)), // shown on public pages only
    },
  };
}

/** Fly gateway side: verify a bridge token for a box, minting its successor when a preview session is due. */
export async function edgeTokenCheck(d: EdgeAuthorityDeps, box: string, token: string): Promise<TokenCheck | null> {
  const now = d.now?.() ?? Date.now();
  const v = verifyBridgeToken(token, { now, secret: d.secret });
  if (!v || (await d.boxOf(v.podId).catch(() => null)) !== box) return null;
  const renewed =
    v.purpose === "preview" && v.exp - now < RENEW_UNDER_MS
      ? mintBridgeToken({ userId: v.userId, podId: v.podId, purpose: "preview", now, ttlMs: PREVIEW_SESSION_MS, secret: d.secret })
      : undefined;
  return { ...v, ...(renewed ? { renewed } : {}) };
}

/** Fly gateway side: the `/edge/*` HTTP handler (GatewayConfig.edgeEndpoints). */
export function edgeAuthority(d: EdgeAuthorityDeps) {
  return async (req: http.IncomingMessage, res: http.ServerResponse): Promise<void> => {
    const send = (code: number, body?: unknown) => {
      res.writeHead(code, { "Content-Type": "application/json" });
      res.end(body === undefined ? "" : JSON.stringify(body));
    };
    const box = edgeBoxOf(req.headers.authorization, d.secret);
    if (!box) return send(401);
    const url = new URL(req.url ?? "/", "http://gw");
    try {
      if (url.pathname === "/edge/route" && req.method === "GET") {
        return send(200, await edgeAnswer(d, box, url.searchParams.get("host") ?? ""));
      }
      if (url.pathname === "/edge/token" && req.method === "POST") {
        let raw = "";
        for await (const c of req) {
          raw += c;
          if (raw.length > 4096) return send(413);
        }
        const token = (JSON.parse(raw || "{}") as { token?: unknown }).token;
        return send(200, typeof token === "string" ? await edgeTokenCheck(d, box, token) : null);
      }
      if (url.pathname === "/edge/relay" && req.method === "POST" && d.relayOwner) {
        let raw = "";
        for await (const c of req) {
          raw += c;
          if (raw.length > 4096) return send(413);
        }
        const token = (JSON.parse(raw || "{}") as { token?: unknown }).token;
        const ownerId = typeof token === "string" && token ? await d.relayOwner(token) : null;
        return send(200, { ownerId });
      }
      send(404);
    } catch {
      send(500);
    }
  };
}

/**
 * Box side: the GatewayConfig hooks of an edge, backed by the Fly gateway with short caches. A host's
 * route is cached 10 s while it serves (2 s otherwise, so a waking pod is seen soon); a token until it
 * expires (≤ 5 min). If the gateway is unreachable a cached route is served for up to 10 min more.
 */
export function edgeClient(o: {
  authorityUrl: string;
  token: string;
  previewBase: string;
  fetch?: typeof fetch;
  now?: () => number;
  /** This box's relay tunnel name (`edge-<box>.<base>`): Caddy may issue a cert for it (E8). */
  relayHost?: string;
}): Pick<
  GatewayConfig,
  "control" | "authenticate" | "resolveCustomHost" | "badgeFor" | "resolvePreviewOrigin" | "checkToken" | "edgeEndpoints"
> & { relayOwner: (token: string) => Promise<string | null> } {
  const f = o.fetch ?? fetch;
  const now = o.now ?? Date.now;
  const base = o.authorityUrl.replace(/\/$/, "");
  const auth = { authorization: `Bearer ${o.token}` };
  const routes = new Map<string, { a: EdgeAnswer; at: number }>();
  const byPod = new Map<string, EdgeRoute>();
  const tokens = new Map<string, { v: TokenCheck | null; until: number }>();
  const bounded = <K, V>(m: Map<K, V>) => m.size > 5_000 && m.clear(); // a stranger must not grow it forever

  const answer = async (host: string): Promise<EdgeAnswer> => {
    host = host.split(":")[0]!.toLowerCase();
    const hit = routes.get(host);
    const fresh = hit && "route" in hit.a && (hit.a.route.status === "running" ? 10_000 : 2_000);
    if (hit && now() - hit.at < (fresh || 10_000)) return hit.a;
    let a: EdgeAnswer;
    try {
      const r = await f(`${base}/edge/route?host=${encodeURIComponent(host)}`, { headers: auth, signal: AbortSignal.timeout(5_000) });
      if (!r.ok) throw new Error(`edge route ${r.status}`);
      a = (await r.json()) as EdgeAnswer;
    } catch (e) {
      if (hit && now() - hit.at < 10 * 60_000) return hit.a; // stale-if-error
      throw e;
    }
    bounded(routes);
    routes.set(host, { a, at: now() });
    if ("route" in a) {
      byPod.set(a.route.podId, a.route);
      routes.set(`${a.route.slug}.${o.previewBase}`.toLowerCase(), { a, at: now() }); // a custom host primes its preview name
    }
    bounded(byPod);
    return a;
  };
  const route = async (podId: string): Promise<EdgeRoute> => {
    const r = byPod.get(podId);
    if (!r) throw Object.assign(new Error("not found"), { code: "not_found" });
    const a = await answer(`${r.slug}.${o.previewBase}`);
    if (!("route" in a)) throw Object.assign(new Error("not found"), { code: "not_found" });
    return a.route;
  };
  const checkToken = async (token: string): Promise<TokenCheck | null> => {
    const hit = tokens.get(token);
    if (hit && now() < hit.until && !hit.v?.renewed) return hit.v;
    const r = await f(`${base}/edge/token`, {
      method: "POST",
      headers: { ...auth, "content-type": "application/json" },
      body: JSON.stringify({ token }),
      signal: AbortSignal.timeout(5_000),
    });
    if (!r.ok) throw new Error(`edge token ${r.status}`);
    const v = (await r.json()) as TokenCheck | null;
    bounded(tokens);
    tokens.set(token, { v, until: Math.min(v?.exp ?? now() + 60_000, now() + 5 * 60_000) });
    return v;
  };

  return {
    // Edge mode calls only these two (preview access); everything else is the Fly gateway's.
    control: {
      lookupForPreview: async (slug: string) => {
        const a = await answer(`${slug}.${o.previewBase}`);
        return "route" in a ? a.route : null;
      },
      podStatus: async (_ownerId: string, podId: string) => ({ status: (await route(podId)).status }),
    } as unknown as GatewayConfig["control"],
    // Preview access rides the host-only pw_preview cookie only; an app's own Authorization header is
    // never sent to the Fly gateway.
    authenticate: async (req, expect) => {
      const t = cookieValue(req.headers.cookie, PREVIEW_SESSION_COOKIE);
      const v = t ? await checkToken(t).catch(() => null) : null;
      return v && (!expect?.podId || v.podId === expect.podId) && (!expect?.purpose || v.purpose === expect.purpose)
        ? v.userId
        : null;
    },
    resolveCustomHost: async (host) => {
      const a = await answer(host).catch(() => ({ none: true }) as EdgeAnswer);
      return "redirect" in a ? { redirect: a.redirect } : "route" in a ? a.route.slug : null;
    },
    badgeFor: async (pod) => byPod.get(pod.podId)?.badge ?? false,
    resolvePreviewOrigin: async (podId) => {
      const origin = (await route(podId)).origin;
      if (!origin) throw new Error("pod not serving");
      return origin;
    },
    checkToken,
    // Caddy's on-demand TLS `ask`: issue a certificate only for a host this box serves.
    edgeEndpoints: async (req, res) => {
      const url = new URL(req.url ?? "/", "http://edge");
      if (url.pathname !== "/edge/tls-ask") return void res.writeHead(404).end();
      const domain = (url.searchParams.get("domain") ?? "").toLowerCase();
      if (o.relayHost && domain === o.relayHost.toLowerCase()) return void res.writeHead(200).end();
      const a = await answer(domain).catch(() => null);
      res.writeHead(a && !("none" in a) ? 200 : 404).end();
    },
    relayOwner: async (token) => {
      const r = await f(`${base}/edge/relay`, {
        method: "POST",
        headers: { ...auth, "content-type": "application/json" },
        body: JSON.stringify({ token }),
        signal: AbortSignal.timeout(5_000),
      });
      if (!r.ok) throw new Error(`edge relay ${r.status}`);
      return ((await r.json()) as { ownerId?: string | null }).ownerId ?? null;
    },
  };
}
