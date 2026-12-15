import http from "node:http";
import net from "node:net";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { WebSocket } from "ws";
import { AgentServer } from "@podway/pod-agent";
import { PodService, InMemoryPodStore, type PodRecord } from "@podway/control-plane";
import type {
  CreatePodInput,
  ExecResult,
  PodInfo,
  PodStatus,
  SandboxProvider,
} from "@podway/provider";
import { GatewayServer, clientIp, forwardedHeaders } from "../src/server.js";
import { createLogger } from "@podway/shared/log";
import { mintBridgeToken, verifyBridgeToken } from "@podway/auth/bridge-token";

const info = (id: string, status: PodStatus): PodInfo => ({
  id,
  status,
  region: "fra",
  endpoint: null,
  keepAwake: false,
});

/** Minimal provider: gateway only exercises wake/sleep via the control plane. */
const provider: SandboxProvider = {
  async createPod(i: CreatePodInput) {
    return info(i.id, "running");
  },
  async getPod(id) {
    // Simulated far box (Phoenix from Frankfurt): every live Incus read costs providerDelayMs.
    if (providerDelayMs) await new Promise((r) => setTimeout(r, providerDelayMs));
    return info(id, "running");
  },
  async listPods() {
    return [];
  },
  async exec(): Promise<ExecResult> {
    return { exitCode: 0, stdout: "", stderr: "" };
  },
  async sleep(id) {
    return info(id, "suspended");
  },
  async wake(id) {
    return info(id, "running");
  },
  async setKeepAwake(id) {
    return info(id, "running");
  },
  async snapshot() {
    return { snapshotId: "s" };
  },
  async destroy() {},
  async endpoint() {
    return "";
  },
  async podAddress() {
    return previewOrigin;
  },
  async agentReady(id) {
    return info(id, "running").status === "running";
  },
  async agentIdleMs() {
    return null;
  },
  async agentSessionUrl() {
    return null;
  },
  async agentStatus() {
    return null;
  },
  async updateImage(id) {
    return info(id, "running");
  },
  async resize(id) {
    return info(id, "running");
  },
  async fetchMetrics() {
    return null;
  },
  async injectSecrets() {},
  async githubStatus() {
    return { connected: false, login: null };
  },
  async setGithubToken() {
    return { login: "octocat" };
  },
};

let providerDelayMs = 0;
let agent: AgentServer;
let agentPort: number;
let store: InMemoryPodStore;
let gateway: GatewayServer;
let gwPort: number;
let previewTarget: http.Server;
let previewOrigin: string;
let previewSaw: http.IncomingHttpHeaders = {};
const clients: WebSocket[] = [];

beforeEach(async () => {
  agent = new AgentServer({ sessionName: `gw_${Date.now()}`, bootCommand: "bash --norc", host: "127.0.0.1", port: 0, tickMs: 1000 });
  agentPort = (await agent.listen()).port;

  // A stand-in for the pod's app on port 3000; the gateway proxies previews here.
  previewTarget = http.createServer((req, res) => {
    previewSaw = req.headers;
    res.writeHead(200, { "content-type": "text/plain" });
    res.end(`PREVIEW_OK ${req.url}`);
  });
  await new Promise<void>((r) => previewTarget.listen(0, "127.0.0.1", r));
  previewOrigin = `http://127.0.0.1:${(previewTarget.address() as import("node:net").AddressInfo).port}`;

  store = new InMemoryPodStore();
  const control = new PodService(provider, store, { environmentsRoot: "/tmp" });

  gateway = new GatewayServer({
    control,
    authenticate: async (req) => {
      const u = req.headers["x-podway-user"];
      return typeof u === "string" ? u : null;
    },
    resolveAgentUrl: async () => `ws://127.0.0.1:${agentPort}`,
    previewBase: "preview.test",
    resolvePreviewOrigin: async () => previewOrigin,
    host: "127.0.0.1",
    port: 0,
    tickMs: 60_000,
    provisionIntervalMs: 0, // provisioner tested at the control-plane level
    appOrigin: "https://app.test",
  });
  gwPort = (await gateway.listen()).port;
});

afterEach(async () => {
  providerDelayMs = 0;
  for (const c of clients.splice(0)) c.terminate();
  await gateway.close();
  await agent.close();
  await new Promise<void>((r) => previewTarget.close(() => r()));
});

async function seed(id: string, ownerId: string, over: Partial<PodRecord> = {}) {
  const now = new Date().toISOString();
  await store.create({
    id,
    ownerId,
    environmentName: "nextjs-starter",
    name: null,
    status: "running",
    region: "fra",
    keepAwake: false,
    previewPublic: false,
    previewAppAuth: false,
    authedAt: null,
    sessionUrl: null,
    provisionAttempts: 0,
    provisionLeaseUntil: null,
    provisionError: null,
    createdAt: now,
    lastActiveAt: now,
    ...over,
  });
}

/** HTTP request to the gateway with a preview Host header. */
function previewGet(
  slug: string,
  opts: { path?: string; user?: string; accept?: string; cookie?: string } = {},
): Promise<{ status: number; body: string; location?: string; contentType?: string; retryAfter?: string; setCookie?: string[] }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: "127.0.0.1",
        port: gwPort,
        path: opts.path ?? "/",
        headers: {
          host: `${slug}.preview.test`,
          ...(opts.user ? { "x-podway-user": opts.user } : {}),
          ...(opts.accept ? { accept: opts.accept } : {}),
          ...(opts.cookie ? { cookie: opts.cookie } : {}),
        },
      },
      (res) => {
        let body = "";
        res.on("data", (d) => (body += d));
        res.on("end", () =>
          resolve({
            status: res.statusCode ?? 0,
            body,
            location: res.headers.location as string | undefined,
            contentType: res.headers["content-type"] as string | undefined,
            retryAfter: res.headers["retry-after"] as string | undefined,
            setCookie: res.headers["set-cookie"],
          }),
        );
      },
    );
    req.on("error", reject);
    req.end();
  });
}

function connect(podId: string, user?: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(
      `ws://127.0.0.1:${gwPort}/pods/${podId}`,
      user ? { headers: { "x-podway-user": user } } : undefined,
    );
    clients.push(ws);
    ws.on("open", () => resolve(ws));
    ws.on("error", reject);
    ws.on("unexpected-response", (_req, res) => reject(new Error(`http ${res.statusCode}`)));
  });
}

function waitOutput(ws: WebSocket, needle: string, ms = 8000): Promise<void> {
  return new Promise((resolve, reject) => {
    let buf = "";
    ws.on("message", (raw) => {
      const m = JSON.parse(raw.toString());
      if (m.type === "output") {
        buf += m.data;
        if (buf.includes(needle)) resolve();
      }
    });
    setTimeout(() => reject(new Error(`timeout for ${needle}`)), ms);
  });
}

describe("terminal gateway", () => {
  it("refuses an unauthenticated connection (5.1)", async () => {
    await seed("pod1", "u1");
    await expect(connect("pod1")).rejects.toThrow(/401/);
  });

  it("refuses a cross-owner connection as not-found (5.2)", async () => {
    await seed("pod1", "u1");
    await expect(connect("pod1", "u2")).rejects.toThrow(/404/);
  });

  it("proxies terminal I/O for the owner to a real pod-agent (5.3)", async () => {
    // no-expect-ok: waitOutput rejects on timeout, so reaching the end IS the assertion — the
    // round-trip string came back through the gateway proxy.
    await seed("pod1", "u1");
    const ws = await connect("pod1", "u1");
    await new Promise((r) => setTimeout(r, 500));
    ws.send(JSON.stringify({ type: "input", data: "echo gw_round_trip_777\n" }));
    await waitOutput(ws, "gw_round_trip_777");
  });

  it("does NOT wake a suspended pod on connect — rejects 409 (explicit resume, 5.4)", async () => {
    await seed("pod1", "u1", { status: "suspended" });
    // Explicit suspend/resume: a suspended pod stays down until the owner clicks
    // Resume. The terminal WS is rejected and the pod is NEVER auto-woken.
    await expect(connect("pod1", "u1")).rejects.toThrow("http 409");
    expect((await store.get("pod1"))?.status).toBe("suspended");
  });

});

describe("preview proxy", () => {
  it("proxies to the app port for the owner and passes the path", async () => {
    await seed("brave-otter-4f2a", "u1");
    const res = await previewGet("brave-otter-4f2a", { path: "/foo?bar=1", user: "u1" });
    expect(res.status).toBe(200);
    expect(res.body).toBe("PREVIEW_OK /foo?bar=1");
  });

  it("tells the app the public address it was asked for (X-Forwarded-*), keeping the pod's own Host", async () => {
    await seed("brave-otter-4f2a", "u1");
    expect((await previewGet("brave-otter-4f2a", { user: "u1" })).status).toBe(200);
    expect(previewSaw.host).toBe(new URL(previewOrigin).host);
    expect(previewSaw["x-forwarded-host"]).toBe("brave-otter-4f2a.preview.test");
    expect(previewSaw["x-forwarded-proto"]).toBe("https");
    expect(previewSaw["x-forwarded-for"]).toBe("127.0.0.1");
    expect(previewSaw["x-real-ip"]).toBe("127.0.0.1");
  });

  it("never passes a client-sent X-Forwarded-For / X-Real-IP / Forwarded / Fly-Client-IP to the app", async () => {
    await seed("brave-otter-4f2a", "u1", { previewPublic: true });
    const res = await new Promise<http.IncomingMessage>((resolve, reject) => {
      const r = http.request(
        {
          host: "127.0.0.1",
          port: gwPort,
          path: "/",
          headers: {
            host: "brave-otter-4f2a.preview.test",
            "x-forwarded-for": "6.6.6.6",
            "x-real-ip": "6.6.6.6",
            forwarded: "for=6.6.6.6",
            "fly-client-ip": "6.6.6.6", // not from Fly's proxy (the peer is loopback), so not trusted
          },
        },
        resolve,
      );
      r.on("error", reject);
      r.end();
    });
    res.resume();
    expect(res.statusCode).toBe(200);
    expect(previewSaw["x-forwarded-for"]).toBe("127.0.0.1");
    expect(previewSaw["x-real-ip"]).toBe("127.0.0.1");
    expect(previewSaw.forwarded).toBeUndefined();
    expect(previewSaw["fly-client-ip"]).toBeUndefined();
  });

  it("does NOT treat the gateway's OWN host as a preview (gw.<base> vs <slug>.<base> collision)", async () => {
    // When the gateway host shares the preview base (gw.podway.site vs <slug>.podway.site), the
    // preview wildcard would otherwise match "gw" as a slug and proxy /healthz + WSS to a pod "gw".
    // The gateway's own public host is derived from the advertised relay-connect URL.
    const prev = process.env.PODWAY_RELAY_CONNECT_URL;
    process.env.PODWAY_RELAY_CONNECT_URL = "wss://gw.preview.test"; // sibling of the *.preview.test wildcard
    try {
      const res = await previewGet("gw", { path: "/healthz" });
      expect(res.status).toBe(200);
      expect(res.body).not.toContain("PREVIEW_OK"); // was proxied to the preview stand-in before the fix
    } finally {
      if (prev === undefined) delete process.env.PODWAY_RELAY_CONNECT_URL;
      else process.env.PODWAY_RELAY_CONNECT_URL = prev;
    }
  });

  it("rejects an unauthenticated API request to a private preview (401)", async () => {
    await seed("brave-otter-4f2a", "u1");
    expect((await previewGet("brave-otter-4f2a")).status).toBe(401);
  });

  it("redirects an unauthenticated BROWSER to the app's cross-domain preview-auth", async () => {
    await seed("brave-otter-4f2a", "u1");
    const res = await previewGet("brave-otter-4f2a", { accept: "text/html" });
    expect(res.status).toBe(302);
    // Post domain-split: the browser goes to the app's preview-auth on podway.io (which mints a bridge
    // token and bounces back to the handshake), not straight to /signin — the cookie is no longer shared.
    expect(res.location).toBe(
      "https://app.test/preview-auth?slug=brave-otter-4f2a&r=" + encodeURIComponent("/"),
    );
  });

  it("preview handshake: a valid ?__pw_t token sets the host-only pw_preview cookie and strips the token", async () => {
    const prev = process.env.BETTER_AUTH_SECRET;
    process.env.BETTER_AUTH_SECRET = "test-secret-for-handshake-000000000000";
    try {
      await seed("brave-otter-4f2a", "u1");
      const token = mintBridgeToken({
        userId: "u1",
        podId: "brave-otter-4f2a",
        purpose: "preview",
        now: Date.now(),
        secret: process.env.BETTER_AUTH_SECRET,
      });
      const res = await previewGet("brave-otter-4f2a", { path: `/?${"__pw_t"}=${encodeURIComponent(token)}`, accept: "text/html" });
      expect(res.status).toBe(302);
      expect(res.location).toBe("/"); // token stripped from the URL
      const cookie = (res.setCookie ?? []).join("; ");
      expect(cookie).toContain("pw_preview=");
      expect(cookie).toContain("HttpOnly");
      expect(cookie).not.toMatch(/Domain=/i); // host-only (PSL-safe)
      // The cockpit embeds the preview from a DIFFERENT registrable domain, so every request the
      // iframe makes is cross-site. SameSite=Lax is not sent there — the owner saw the preview work
      // in a tab and break in the cockpit (2026-09-06). None makes it cross-site capable and
      // Partitioned is what keeps it working now that browsers block third-party cookies by default;
      // without Partitioned, None alone is dropped and the bug comes straight back.
      expect(cookie).toMatch(/SameSite=None/i);
      expect(cookie).toMatch(/Partitioned/i);
      expect(cookie).not.toMatch(/SameSite=Lax/i);
      expect(cookie).toMatch(/Secure/i); // required for SameSite=None
    } finally {
      if (prev === undefined) delete process.env.BETTER_AUTH_SECRET;
      else process.env.BETTER_AUTH_SECRET = prev;
    }
  });

  it("sliding preview session: a near-expiry pw_preview gets a fresh hour; a fresh one is left alone", async () => {
    const prev = process.env.BETTER_AUTH_SECRET;
    const secret = (process.env.BETTER_AUTH_SECRET = "test-secret-for-sliding-0000000000000");
    try {
      await seed("brave-otter-4f2a", "u1");
      const tok = (ttlMs: number, podId = "brave-otter-4f2a") =>
        mintBridgeToken({ userId: "u1", podId, purpose: "preview", now: Date.now(), ttlMs, secret });
      const get = (t: string) => previewGet("brave-otter-4f2a", { user: "u1", cookie: `pw_preview=${encodeURIComponent(t)}` });

      // 10 min left → the proxied response carries a renewed cookie whose token lasts ~1 hour.
      const near = await get(tok(10 * 60_000));
      expect(near.status).toBe(200);
      const c = (near.setCookie ?? []).find((x) => x.startsWith("pw_preview="));
      expect(c, "near-expiry session was not renewed").toBeTruthy();
      expect(c).toMatch(/SameSite=None/i);
      expect(c).toMatch(/Partitioned/i);
      const v = verifyBridgeToken(decodeURIComponent(c!.split(";")[0]!.slice("pw_preview=".length)), { now: Date.now(), secret });
      expect(v?.podId).toBe("brave-otter-4f2a");
      expect(v!.exp - Date.now()).toBeGreaterThan(55 * 60_000);

      // 50 min left → no renewal (no cookie churn on every request).
      expect(((await get(tok(50 * 60_000))).setCookie ?? []).join(";")).not.toContain("pw_preview=");
      // A token for ANOTHER pod is never renewed here.
      expect(((await get(tok(10 * 60_000, "other-pod-0000"))).setCookie ?? []).join(";")).not.toContain("pw_preview=");
    } finally {
      if (prev === undefined) delete process.env.BETTER_AUTH_SECRET;
      else process.env.BETTER_AUTH_SECRET = prev;
    }
  });

  it("preview handshake: an INVALID token is stripped without setting a cookie", async () => {
    await seed("brave-otter-4f2a", "u1");
    const res = await previewGet("brave-otter-4f2a", { path: `/?${"__pw_t"}=garbage`, accept: "text/html" });
    expect(res.status).toBe(302);
    expect(res.location).toBe("/");
    expect((res.setCookie ?? []).join("; ")).not.toContain("pw_preview=");
  });

  it("hides a private preview from a non-owner as 404 (no enumeration, not 403)", async () => {
    await seed("brave-otter-4f2a", "u1");
    // 404 for both "no such pod" and "not yours" — a 403 would confirm the pod exists to a stranger.
    expect((await previewGet("brave-otter-4f2a", { user: "u2" })).status).toBe(404);
  });

  it("logs preview_ws_non_http when a pod answers a WebSocket upgrade with non-HTTP bytes", async () => {
    const lines: string[] = [];
    let upgrade = "";
    const raw = net.createServer((c) => c.once("data", (d) => ((upgrade = d.toString()), c.end("\x00\x01garbage"))));
    await new Promise<void>((r) => raw.listen(0, "127.0.0.1", r));
    await gateway.close();
    gateway = new GatewayServer({
      control: new PodService(provider, store, { environmentsRoot: "/tmp" }),
      authenticate: async () => null,
      resolveAgentUrl: async () => `ws://127.0.0.1:${agentPort}`,
      previewBase: "preview.test",
      resolvePreviewOrigin: async () => `http://127.0.0.1:${(raw.address() as net.AddressInfo).port}`,
      host: "127.0.0.1",
      port: 0,
      tickMs: 60_000,
      provisionIntervalMs: 0,
      appOrigin: "https://app.test",
      logger: createLogger("gateway", (l) => lines.push(l)),
    });
    gwPort = (await gateway.listen()).port;
    await seed("brave-otter-4f2a", "u1", { previewPublic: true });
    const sock = net.connect(gwPort, "127.0.0.1");
    sock.write(
      "GET /_next/webpack-hmr?x=1 HTTP/1.1\r\nHost: brave-otter-4f2a.preview.test\r\nConnection: Upgrade\r\n" +
        "Upgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n" +
        "X-Forwarded-For: 6.6.6.6\r\nX-Real-IP: 6.6.6.6\r\nForwarded: for=6.6.6.6\r\nFly-Client-IP: 6.6.6.6\r\n\r\n",
    );
    await new Promise((r) => setTimeout(r, 500));
    sock.destroy();
    raw.close();
    const hit = lines.map((l) => JSON.parse(l)).find((e) => e.event === "preview_ws_non_http");
    expect(hit).toMatchObject({ slug: "brave-otter-4f2a", path: "/_next/webpack-hmr" });
    // the WebSocket path carries the public address too
    expect(upgrade).toMatch(/\r\nx-forwarded-host: brave-otter-4f2a\.preview\.test\r\n/i);
    expect(upgrade).toMatch(/\r\nx-forwarded-proto: https\r\n/i);
    expect(upgrade).toMatch(/\r\nx-forwarded-for: 127\.0\.0\.1\r\n/i);
    expect(upgrade).toMatch(/\r\nx-real-ip: 127\.0\.0\.1\r\n/i);
    expect(upgrade).not.toContain("6.6.6.6"); // client-sent address headers never reach the app
  });

  it("allows anonymous access when the pod is public", async () => {
    await seed("brave-otter-4f2a", "u1", { previewPublic: true });
    const res = await previewGet("brave-otter-4f2a");
    expect(res.status).toBe(200);
    expect(res.body).toContain("PREVIEW_OK");
  });

  it("delegated-auth (previewAppAuth): forwards without a podway cookie so a third-party app can reach it", async () => {
    // The pod runs an agent-harness backend (e.g. T3 Code) that guards its own endpoint with a
    // pairing token; a podway cookie would block the app, which only carries its own token. Not public.
    await seed("brave-otter-4f2a", "u1", { previewPublic: false, previewAppAuth: true });
    const res = await previewGet("brave-otter-4f2a"); // no user/cookie
    expect(res.status).toBe(200);
    expect(res.body).toContain("PREVIEW_OK");
  });

  it("404s an unknown slug", async () => {
    expect((await previewGet("ghost-pod-0000", { user: "u1" })).status).toBe(404);
  });

  it("does NOT wake a suspended pod on preview request — 503 (explicit resume)", async () => {
    await seed("brave-otter-4f2a", "u1", { status: "suspended" });
    const res = await previewGet("brave-otter-4f2a", { user: "u1" });
    // Explicit suspend/resume: a preview hit never auto-wakes a suspended pod; the owner resumes it.
    // Suspended is a temporarily-unavailable service → 503, uniform with the other not-ready states.
    expect(res.status).toBe(503);
    expect((await store.get("brave-otter-4f2a"))?.status).toBe("suspended");
  });

  it("serves a preview error UTF-8, content-negotiated: HTML card for browsers, text for API", async () => {
    await seed("brave-otter-4f2a", "u1", { status: "suspended" });
    // Browser → a real HTML card, always charset=utf-8 (the em-dash used to mojibake to "â€"").
    const html = await previewGet("brave-otter-4f2a", { user: "u1", accept: "text/html" });
    expect(html.status).toBe(503);
    expect(html.contentType).toBe("text/html; charset=utf-8");
    expect(html.body).toContain("<!doctype html>");
    expect(html.body).toContain("This pod is suspended");
    // API / fetch → plain UTF-8 text (not HTML), so a program isn't handed a page.
    const api = await previewGet("brave-otter-4f2a", { user: "u1" });
    expect(api.status).toBe(503);
    expect(api.contentType).toBe("text/plain; charset=utf-8");
    expect(api.body).not.toContain("<!doctype");
    expect(api.body).toContain("Resume it");
  });
});

describe("status reconcile sweep", () => {
  it("covers every pod in one pass, at most 6 at a time, and never runs two passes at once", async () => {
    // The ONE timed reconcile (main.ts used to run a second full pass on its own timer, 2026-12-04).
    const ids = Array.from({ length: 14 }, (_, i) => `p${i}`);
    const seen: string[] = [];
    let inFlight = 0;
    let peak = 0;
    const fakeControl = {
      listReconcilableIds: async () => ids,
      reconcile: async (id: string) => {
        inFlight++;
        peak = Math.max(peak, inFlight);
        await new Promise((r) => setTimeout(r, 5));
        seen.push(id);
        inFlight--;
        return {} as never;
      },
    } as unknown as PodService;
    const gw = new GatewayServer({
      control: fakeControl,
      authenticate: async () => null,
      resolveAgentUrl: async () => "ws://127.0.0.1:1",
      host: "127.0.0.1",
      port: 0,
    });

    const [first, overlapping] = await Promise.all([gw.sweepReconcile(), gw.sweepReconcile()]);
    expect(first).toEqual(ids);
    expect(overlapping).toEqual([]); // a pass already running → this tick is skipped
    expect([...seen].sort()).toEqual([...ids].sort());
    expect(peak).toBeLessThanOrEqual(6);
    // And the next tick runs normally once the first pass is done.
    expect(await gw.sweepReconcile()).toEqual(ids);
  });

  it("does nothing, quietly, when there is nothing to reconcile", async () => {
    const gw = new GatewayServer({
      control: { listReconcilableIds: async () => [] } as unknown as PodService,
      authenticate: async () => null,
      resolveAgentUrl: async () => "ws://127.0.0.1:1",
      host: "127.0.0.1",
      port: 0,
    });
    expect(await gw.sweepReconcile()).toEqual([]);
  });

  it("survives a pod whose reconcile throws — one bad pod must not stop the sweep", async () => {
    const gw = new GatewayServer({
      control: {
        listReconcilableIds: async () => ["bad", "good"],
        reconcile: async (id: string) => {
          if (id === "bad") throw new Error("provider down");
          return {} as never;
        },
      } as unknown as PodService,
      authenticate: async () => null,
      resolveAgentUrl: async () => "ws://127.0.0.1:1",
      host: "127.0.0.1",
      port: 0,
    });
    await expect(gw.sweepReconcile()).resolves.toEqual(["bad", "good"]);
  });
});

// Bare domain + www on one pod (2026-10-18): the second name redirects to the main one, path kept.
describe("custom domain: the app sees the public address", () => {
  it("forwards X-Forwarded-Host/Proto/For for a custom host (the trusted client only, never the client's X-Forwarded-For)", async () => {
    await seed("brave-otter-4f2a", "u1", { previewPublic: true });
    const gw = new GatewayServer({
      control: new PodService(provider, store, { environmentsRoot: "/tmp" }),
      authenticate: async () => null,
      resolveAgentUrl: async () => `ws://127.0.0.1:${agentPort}`,
      previewBase: "preview.test",
      resolvePreviewOrigin: async () => previewOrigin,
      resolveCustomHost: async (h) => (h === "observatory.example.net" ? "brave-otter-4f2a" : null),
      host: "127.0.0.1",
      port: 0,
      tickMs: 60_000,
      provisionIntervalMs: 0,
      appOrigin: "https://app.test",
    });
    const port = (await gw.listen()).port;
    try {
      const res = await new Promise<http.IncomingMessage>((resolve, reject) => {
        const r = http.request(
          { host: "127.0.0.1", port, path: "/", headers: { host: "observatory.example.net", "x-forwarded-for": "203.0.113.7", "x-real-ip": "203.0.113.7", "x-forwarded-proto": "https" } },
          resolve,
        );
        r.on("error", reject);
        r.end();
      });
      res.resume();
      expect(res.statusCode).toBe(200);
      expect(previewSaw.host).toBe(new URL(previewOrigin).host);
      expect(previewSaw["x-forwarded-host"]).toBe("observatory.example.net");
      expect(previewSaw["x-forwarded-proto"]).toBe("https");
      expect(previewSaw["x-forwarded-for"]).toBe("127.0.0.1");
      expect(previewSaw["x-real-ip"]).toBe("127.0.0.1");
    } finally {
      await gw.close();
    }
  });
});

describe("custom domain: the second name of a pair redirects", () => {
  it("answers 308 to the main hostname, keeping the path", async () => {
    const control = new PodService(provider, store, { environmentsRoot: "/tmp" });
    const gw = new GatewayServer({
      control,
      authenticate: async () => null,
      resolveAgentUrl: async () => `ws://127.0.0.1:${agentPort}`,
      previewBase: "preview.test",
      resolvePreviewOrigin: async () => previewOrigin,
      resolveCustomHost: async (h) => (h === "acme.com" ? { redirect: "www.acme.com" } : null),
      host: "127.0.0.1",
      port: 0,
      tickMs: 60_000,
      provisionIntervalMs: 0,
      appOrigin: "https://app.test",
    });
    const port = (await gw.listen()).port;
    try {
      const res = await new Promise<http.IncomingMessage>((resolve, reject) => {
        const r = http.request({ host: "127.0.0.1", port, path: "/pricing?x=1", headers: { host: "acme.com" } }, resolve);
        r.on("error", reject);
        r.end();
      });
      res.resume();
      expect(res.statusCode).toBe(308);
      expect(res.headers.location).toBe("https://www.acme.com/pricing?x=1");
    } finally {
      await gw.close();
    }
  });
});

describe("clientIp: the visitor address comes only from a source a client cannot forge", () => {
  const req = (peer: string, headers: http.IncomingHttpHeaders) =>
    ({ socket: { remoteAddress: peer }, headers }) as unknown as http.IncomingMessage;
  const spoof = { "x-forwarded-for": "6.6.6.6", "x-real-ip": "6.6.6.6" };

  it("on Fly, trusts Fly-Client-IP only when the peer is Fly's proxy", () => {
    const viaFly = req("::ffff:172.16.26.50", { ...spoof, "fly-client-ip": "198.51.100.9" });
    expect(clientIp(viaFly, true)).toBe("198.51.100.9");
    expect(forwardedHeaders(viaFly, true)).toMatchObject({ "x-forwarded-for": "198.51.100.9", "x-real-ip": "198.51.100.9" });
  });

  it("on Fly, a direct connection (WireGuard / private network) cannot forge Fly-Client-IP", () => {
    expect(clientIp(req("10.77.0.5", { ...spoof, "fly-client-ip": "198.51.100.9" }), true)).toBe("10.77.0.5");
    expect(clientIp(req("fdaa:0:1::3", { "fly-client-ip": "198.51.100.9" }), true)).toBe("fdaa:0:1::3");
    expect(clientIp(req("::ffff:172.16.26.50", { "fly-client-ip": "not-an-ip" }), true)).toBe("172.16.26.50");
  });

  it("off Fly (self-host), uses the socket peer and ignores every client header", () => {
    expect(clientIp(req("::ffff:192.0.2.4", { ...spoof, "fly-client-ip": "198.51.100.9" }), false)).toBe("192.0.2.4");
  });
});

describe("hot paths never await a live Incus check (Phoenix latency)", () => {
  // A running pod whose owner hasn't signed in to Claude (sessionUrl null) used to be
  // re-verified against Incus on EVERY preview request and terminal connect — 7-12 s on a far box.
  const SLOW = 3_000;

  it("a preview answers from the DB status without awaiting the provider", async () => {
    await seed("slow-app-1234", "u1", { sessionUrl: null });
    providerDelayMs = SLOW;
    const t0 = Date.now();
    const res = await previewGet("slow-app-1234", { user: "u1" });
    expect(res.status).toBe(200);
    expect(Date.now() - t0).toBeLessThan(1_000);
  });

  it("a terminal connect opens without awaiting the provider", async () => {
    await seed("slow-pod-1234", "u1", { sessionUrl: null });
    providerDelayMs = SLOW;
    const t0 = Date.now();
    await connect("slow-pod-1234", "u1");
    expect(Date.now() - t0).toBeLessThan(1_000);
  });
});
