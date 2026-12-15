import http from "node:http";
import zlib from "node:zlib";
import type { AddressInfo } from "node:net";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { PodService, InMemoryPodStore, type PodRecord } from "@podway/control-plane";
import type { PodInfo, SandboxProvider } from "@podway/provider";
import { GatewayServer, allowScriptInCsp, BADGE_MAX_HTML_BYTES } from "../src/server.js";

// "Made with Podway" badge: the preview proxy adds <script src=…/badge.js> to a PUBLIC pod's HTML
// page loads when the pod's badge is on, and leaves every other response byte-for-byte alone.

const running = (id: string): PodInfo => ({ id, status: "running", region: "fra", endpoint: null, keepAwake: false });
const provider = { getPod: async (id: string) => running(id) } as unknown as SandboxProvider;

const TAG = '<script src="https://app.test/badge.js" async></script>';
const PAGE = "<html><body><p>hi</p></BODY></html>";

/** What the stand-in pod app returns, by path. */
const routes: Record<string, { status?: number; type?: string; body: string | Buffer; headers?: Record<string, string> }> = {
  "/": { body: PAGE },
  "/nobody": { body: "<p>no body tag</p>" },
  "/two": { body: "<body><code></body></code></body>" },
  "/api": { type: "application/json", body: '{"ok":true}' },
  "/img.png": { type: "image/png", body: Buffer.from([137, 80, 78, 71]) },
  "/missing": { status: 404, body: PAGE },
  "/gz": { body: zlib.gzipSync(PAGE), headers: { "content-encoding": "gzip" } },
  "/big": { body: "<html><body>" + "x".repeat(BADGE_MAX_HTML_BYTES) + "</body></html>" },
  "/csp": { body: PAGE, headers: { "content-security-policy": "default-src 'self'; script-src 'self'; frame-ancestors 'none'" } },
  "/xfo": { type: "application/json", body: "{}", headers: { "x-frame-options": "DENY" } },
  "/open": { type: "application/json", body: "{}" },
};

let upstream: http.Server;
let gateway: GatewayServer;
let gwPort: number;
let store: InMemoryPodStore;
let badge: boolean;
let seenEncoding: Record<string, string | undefined>;

beforeEach(async () => {
  badge = true;
  seenEncoding = {};
  upstream = http.createServer((req, res) => {
    seenEncoding[req.url ?? ""] = req.headers["accept-encoding"];
    const r = routes[req.url ?? "/"] ?? routes["/"]!;
    res.writeHead(r.status ?? 200, { "content-type": r.type ?? "text/html; charset=utf-8", ...r.headers });
    res.end(r.body);
  });
  await new Promise<void>((r) => upstream.listen(0, "127.0.0.1", r));
  store = new InMemoryPodStore();
  gateway = new GatewayServer({
    control: new PodService(provider, store, { environmentsRoot: "/tmp" }),
    authenticate: async (req) => (req.headers["x-podway-user"] as string | undefined) ?? null,
    resolveAgentUrl: async () => "ws://127.0.0.1:1",
    previewBase: "preview.test",
    resolveCustomHost: async (h) => (h === "acme.example" ? "shop-pod-0001" : null),
    resolvePreviewOrigin: async () => `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`,
    host: "127.0.0.1",
    port: 0,
    tickMs: 60_000,
    provisionIntervalMs: 0,
    appOrigin: "https://app.test",
    badgeFor: async () => badge,
  });
  gwPort = (await gateway.listen()).port;
});

afterEach(async () => {
  await gateway.close();
  await new Promise<void>((r) => upstream.close(() => r()));
});

async function seed(id: string, over: Partial<PodRecord> = {}) {
  const now = new Date().toISOString();
  await store.create({
    id, ownerId: "u1", environmentName: "nextjs-starter", name: null, status: "running", region: "fra",
    keepAwake: false, previewPublic: true, previewAppAuth: false, authedAt: null, sessionUrl: null,
    provisionAttempts: 0, provisionLeaseUntil: null, provisionError: null, createdAt: now, lastActiveAt: now,
    ...over,
  } as PodRecord);
}

const DOC = { "sec-fetch-dest": "document", accept: "text/html" };

function get(path: string, headers: Record<string, string> = DOC, opts: { method?: string; host?: string } = {}) {
  return new Promise<{ status: number; body: Buffer; headers: http.IncomingHttpHeaders }>((resolve, reject) => {
    const req = http.request(
      { host: "127.0.0.1", port: gwPort, path, method: opts.method ?? "GET", headers: { host: opts.host ?? "shop-pod-0001.preview.test", "accept-encoding": "gzip", ...headers } },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks), headers: res.headers }));
      },
    );
    req.on("error", reject);
    req.end();
  });
}

describe("Made with Podway badge injection", () => {
  it("public preview page load: script right before the LAST </body>, correct content-length, identity upstream", async () => {
    await seed("shop-pod-0001");
    const r = await get("/");
    expect(r.status).toBe(200);
    expect(r.body.toString()).toBe(`<html><body><p>hi</p>${TAG}</BODY></html>`);
    expect(Number(r.headers["content-length"])).toBe(r.body.length);
    expect(seenEncoding["/"]).toBe("identity");
  });

  it("a client without fetch metadata (Accept: text/html) counts as a page load; no </body> → appended", async () => {
    await seed("shop-pod-0001");
    const r = await get("/nobody", { accept: "text/html,*/*" });
    expect(r.body.toString()).toBe(`<p>no body tag</p>${TAG}`);
    expect((await get("/two")).body.toString()).toBe(`<body><code></body></code>${TAG}</body>`);
  });

  it("also on a custom domain", async () => {
    await seed("shop-pod-0001");
    const r = await get("/", DOC, { host: "acme.example" });
    expect(r.body.toString()).toContain(TAG);
  });

  it("extends the page's CSP so the badge script may load", async () => {
    await seed("shop-pod-0001");
    const r = await get("/csp");
    expect(r.body.toString()).toContain(TAG);
    expect(r.headers["content-security-policy"]).toBe("default-src 'self'; script-src 'self' https://app.test; frame-ancestors 'self' https://app.test");
  });

  it("NOT on an owner-only preview (even for the owner)", async () => {
    await seed("shop-pod-0001", { previewPublic: false });
    const r = await get("/", { ...DOC, "x-podway-user": "u1" });
    expect(r.status).toBe(200);
    expect(r.body.toString()).toBe(PAGE);
    expect(seenEncoding["/"]).toBe("gzip");
  });

  it("NOT when the pod's badge is off", async () => {
    badge = false;
    await seed("shop-pod-0001");
    expect((await get("/")).body.toString()).toBe(PAGE);
    expect(seenEncoding["/"]).toBe("gzip");
  });

  it("NOT on assets / API calls — and their accept-encoding is passed through", async () => {
    await seed("shop-pod-0001");
    const api = await get("/api", { "sec-fetch-dest": "empty", accept: "application/json" });
    expect(api.body.toString()).toBe('{"ok":true}');
    expect(seenEncoding["/api"]).toBe("gzip");
    const img = await get("/img.png", { "sec-fetch-dest": "image", accept: "image/*" });
    expect([...img.body]).toEqual([137, 80, 78, 71]);
    expect(seenEncoding["/img.png"]).toBe("gzip");
  });

  it("NOT on a JSON response to a page load, a non-200, or a HEAD", async () => {
    await seed("shop-pod-0001");
    expect((await get("/api")).body.toString()).toBe('{"ok":true}');
    expect((await get("/missing")).body.toString()).toBe(PAGE);
    const head = await get("/", DOC, { method: "HEAD" });
    expect(head.body.length).toBe(0);
    expect(seenEncoding["/"]).toBe("gzip");
  });

  it("NOT when upstream compressed anyway (body passed through intact)", async () => {
    await seed("shop-pod-0001");
    const r = await get("/gz");
    expect(r.headers["content-encoding"]).toBe("gzip");
    expect(zlib.gunzipSync(r.body).toString()).toBe(PAGE);
  });

  it("NOT on an oversize page (streamed through untouched)", async () => {
    await seed("shop-pod-0001");
    const r = await get("/big");
    expect(r.body.length).toBe((routes["/big"]!.body as string).length);
    expect(r.body.toString().endsWith("</body></html>")).toBe(true);
    expect(r.body.includes(Buffer.from("badge.js"))).toBe(false);
  });
});

describe("allowScriptInCsp", () => {
  const O = "https://app.test";
  it("adds the origin to script-src and script-src-elem, replacing 'none'", () => {
    expect(allowScriptInCsp("script-src 'none'; script-src-elem 'self'", O)).toBe(`script-src ${O}; script-src-elem 'self' ${O}`);
  });
  it("falls back to default-src by adding a script-src copied from it", () => {
    expect(allowScriptInCsp("default-src 'self'; img-src *", O)).toBe(`default-src 'self'; img-src *; script-src 'self' ${O}`);
  });
  it("leaves a policy that already allows it, or has no script/default directive, alone", () => {
    expect(allowScriptInCsp("script-src https:", O)).toBe("script-src https:");
    expect(allowScriptInCsp("img-src 'self'", O)).toBe("img-src 'self'");
  });
});

// Report 2026-10-29: the proxy stripped X-Frame-Options + frame-ancestors on EVERY response, so a
// customer's own domain (www.ulpan-ivrit.de) could be framed by any site (clickjacking).
describe("framing guards", () => {
  it("custom domain: the app's X-Frame-Options and frame-ancestors pass through untouched", async () => {
    await seed("shop-pod-0001");
    const x = await get("/xfo", { accept: "application/json" }, { host: "acme.example" });
    expect(x.headers["x-frame-options"]).toBe("DENY");
    const c = await get("/csp", { accept: "application/json" }, { host: "acme.example" });
    expect(String(c.headers["content-security-policy"])).toContain("frame-ancestors 'none'");
  });

  it("preview host: a framing guard is narrowed to the app origin, never simply removed", async () => {
    await seed("shop-pod-0001");
    const x = await get("/xfo", { accept: "application/json" });
    expect(x.headers["x-frame-options"]).toBeUndefined();
    expect(x.headers["content-security-policy"]).toBe("frame-ancestors 'self' https://app.test");
    const c = await get("/csp", { accept: "application/json" });
    const csp = String(c.headers["content-security-policy"]);
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("frame-ancestors 'self' https://app.test");
    expect(csp).not.toContain("frame-ancestors 'none'");
  });

  it("preview host: an app with no framing guard gets none added", async () => {
    await seed("shop-pod-0001");
    const o = await get("/open", { accept: "application/json" });
    expect(o.headers["x-frame-options"]).toBeUndefined();
    expect(o.headers["content-security-policy"]).toBeUndefined();
  });
});
