import http from "node:http";
import type { AddressInfo } from "node:net";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mintBridgeToken } from "@podway/auth/bridge-token";
import { GatewayServer, clientIp } from "../src/server.js";
import { edgeAuthority, edgeAnswer, edgeBoxOf, edgeClient, edgeToken, edgeTokenCheck, type EdgeAuthorityDeps } from "../src/edge.js";

// per-box-edge: the Fly gateway answers a box edge (/edge/route, /edge/token) ONLY for pods on that box,
// and the box runs the same GatewayServer in edge mode against those answers.

const SECRET = "test-secret";
const PODS: Record<string, { podId: string; ownerId: string; previewPublic: boolean; previewAppAuth: boolean; box: string; status: string }> = {
  pub: { podId: "pub", ownerId: "u1", previewPublic: true, previewAppAuth: false, box: "incus-phx", status: "running" },
  priv: { podId: "priv", ownerId: "u1", previewPublic: false, previewAppAuth: false, box: "incus-phx", status: "running" },
  sleepy: { podId: "sleepy", ownerId: "u1", previewPublic: true, previewAppAuth: false, box: "incus-phx", status: "suspended" },
  away: { podId: "away", ownerId: "u2", previewPublic: true, previewAppAuth: false, box: "incus", status: "running" },
};

let app: http.Server;
let fly: http.Server;
let edge: GatewayServer;
let edgePort: number;
let deps: EdgeAuthorityDeps;

const listen = (s: http.Server) => new Promise<number>((r) => s.listen(0, "127.0.0.1", () => r((s.address() as AddressInfo).port)));

beforeAll(async () => {
  app = http.createServer((req, res) => {
    res.writeHead(200, { "content-type": "text/html" });
    res.end(`<html><body>app ${req.url} xff=${req.headers["x-forwarded-for"]}</body></html>`);
  });
  const appPort = await listen(app);
  deps = {
    secret: SECRET,
    previewBase: "preview.test",
    lookup: async (slug) => {
      const p = PODS[slug];
      return p ? { podId: p.podId, ownerId: p.ownerId, previewPublic: p.previewPublic, previewAppAuth: p.previewAppAuth } : null;
    },
    customHost: async (h) => (h === "www.acme.test" ? { redirect: "acme.test" } : h === "acme.test" ? "pub" : null),
    boxOf: async (id) => PODS[id]!.box,
    status: async (_o, id) => PODS[id]!.status,
    origin: async () => `http://127.0.0.1:${appPort}`,
    badge: async () => true,
    relayOwner: async (t) => (t === "RELAYTOK" ? "owner-r" : null),
  };
  fly = http.createServer((req, res) => void edgeAuthority(deps)(req, res));
  const flyPort = await listen(fly);
  edge = new GatewayServer({
    edge: true,
    previewBase: "preview.test",
    appOrigin: "https://app.test",
    host: "127.0.0.1",
    port: 0,
    ...edgeClient({ authorityUrl: `http://127.0.0.1:${flyPort}`, token: edgeToken(SECRET, "incus-phx"), previewBase: "preview.test", relayHost: "edge-incus-phx.preview.test" }),
    resolveAgentUrl: () => Promise.reject(new Error("no terminals")),
  });
  edgePort = (await edge.listen()).port;
});
afterAll(async () => {
  await edge.close();
  app.close();
  fly.close();
});

function get(host: string, path = "/", headers: Record<string, string> = {}) {
  return new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }>((resolve, reject) => {
    const r = http.request({ host: "127.0.0.1", port: edgePort, path, headers: { host, ...headers } }, (res) => {
      let body = "";
      res.on("data", (c) => (body += c));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
    });
    r.on("error", reject);
    r.end();
  });
}

describe("edge authority (Fly side)", () => {
  it("authenticates a box by its derived token only", () => {
    expect(edgeBoxOf(`Bearer ${edgeToken(SECRET, "incus-phx")}`, SECRET)).toBe("incus-phx");
    expect(edgeBoxOf(`Bearer ${edgeToken("other", "incus-phx")}`, SECRET)).toBeNull();
    expect(edgeBoxOf(`Bearer incus.${edgeToken(SECRET, "incus-phx").split(".")[1]}`, SECRET)).toBeNull();
    expect(edgeBoxOf(undefined, SECRET)).toBeNull();
  });

  it("answers only for pods on the asking box", async () => {
    expect(await edgeAnswer(deps, "incus-phx", "pub.preview.test")).toMatchObject({ route: { podId: "pub", status: "running", badge: true } });
    expect(await edgeAnswer(deps, "incus-phx", "away.preview.test")).toEqual({ none: true });
    expect(await edgeAnswer(deps, "incus", "pub.preview.test")).toEqual({ none: true });
    expect(await edgeAnswer(deps, "incus-phx", "sleepy.preview.test")).toMatchObject({ route: { origin: null } });
    expect(await edgeAnswer(deps, "incus-phx", "www.acme.test")).toEqual({ redirect: "acme.test" });
  });

  it("verifies a token for its own box only, and mints the successor when due", async () => {
    const now = Date.now();
    const t = mintBridgeToken({ userId: "u1", podId: "priv", purpose: "preview", now, ttlMs: 10 * 60_000, secret: SECRET });
    const v = await edgeTokenCheck(deps, "incus-phx", t);
    expect(v).toMatchObject({ userId: "u1", podId: "priv" });
    expect(v?.renewed).toBeTruthy();
    expect(await edgeTokenCheck(deps, "incus", t)).toBeNull();
    const fresh = mintBridgeToken({ userId: "u1", podId: "priv", purpose: "preview", now, ttlMs: 60 * 60_000, secret: SECRET });
    expect((await edgeTokenCheck(deps, "incus-phx", fresh))?.renewed).toBeUndefined();
  });

  it("tells a box who owns a relay token (E8), only with a box token", async () => {
    const port = (fly.address() as AddressInfo).port;
    const ask = (token: string, auth = `Bearer ${edgeToken(SECRET, "incus-phx")}`) =>
      fetch(`http://127.0.0.1:${port}/edge/relay`, { method: "POST", headers: { authorization: auth }, body: JSON.stringify({ token }) });
    expect(await (await ask("RELAYTOK")).json()).toEqual({ ownerId: "owner-r" });
    expect(await (await ask("nope")).json()).toEqual({ ownerId: null });
    expect((await ask("RELAYTOK", "Bearer x.y")).status).toBe(401);
  });

  it("refuses a request without a box token", async () => {
    const port = (fly.address() as AddressInfo).port;
    expect((await fetch(`http://127.0.0.1:${port}/edge/route?host=pub.preview.test`)).status).toBe(401);
  });
});

describe("box edge (GatewayServer in edge mode)", () => {
  it("serves a public preview from the box with the badge", async () => {
    const r = await get("pub.preview.test", "/", { accept: "text/html" });
    expect(r.status).toBe(200);
    expect(r.body).toContain("app /");
    expect(r.body).toContain("https://app.test/badge.js");
  });

  it("sends a signed-out visitor of an owner-only preview to sign in", async () => {
    const r = await get("priv.preview.test", "/x", { accept: "text/html" });
    expect(r.status).toBe(302);
    expect(r.headers.location).toBe("https://app.test/preview-auth?slug=priv&r=%2Fx");
  });

  it("turns the handshake token into the session cookie, then serves the owner", async () => {
    const t = mintBridgeToken({ userId: "u1", podId: "priv", purpose: "preview", now: Date.now(), ttlMs: 60 * 60_000, secret: SECRET });
    const h = await get("priv.preview.test", `/p?__pw_t=${encodeURIComponent(t)}`);
    expect(h.status).toBe(302);
    expect(h.headers.location).toBe("/p");
    const cookie = String(h.headers["set-cookie"]).split(";")[0]!;
    expect(cookie).toMatch(/^pw_preview=/);
    const r = await get("priv.preview.test", "/p", { cookie });
    expect(r.status).toBe(200);
    expect(r.body).toContain("app /p");
  });

  it("refuses an owner token for another pod, and a forged one", async () => {
    const other = mintBridgeToken({ userId: "u1", podId: "pub", purpose: "preview", now: Date.now(), ttlMs: 60 * 60_000, secret: SECRET });
    expect((await get("priv.preview.test", "/", { cookie: `pw_preview=${other}` })).status).toBe(401);
    const forged = mintBridgeToken({ userId: "u1", podId: "priv", purpose: "preview", now: Date.now(), secret: "wrong" });
    expect((await get("priv.preview.test", "/", { cookie: `pw_preview=${forged}` })).status).toBe(401);
  });

  it("slides an owner session close to expiry", async () => {
    const t = mintBridgeToken({ userId: "u1", podId: "priv", purpose: "preview", now: Date.now(), ttlMs: 5 * 60_000, secret: SECRET });
    const r = await get("priv.preview.test", "/", { cookie: `pw_preview=${t}` });
    expect(r.status).toBe(200);
    expect(String(r.headers["set-cookie"])).toMatch(/pw_preview=/);
  });

  it("serves a custom domain and redirects its second name", async () => {
    expect((await get("acme.test")).body).toContain("app /");
    const w = await get("www.acme.test", "/a");
    expect(w.status).toBe(308);
    expect(w.headers.location).toBe("https://acme.test/a");
  });

  it("does not serve a pod that lives on another box, nor a suspended one", async () => {
    expect((await get("away.preview.test")).status).toBe(404);
    expect((await get("sleepy.preview.test")).status).toBe(503);
  });

  it("answers Caddy's TLS ask only for hosts it serves", async () => {
    expect((await get("localhost", "/edge/tls-ask?domain=acme.test")).status).toBe(200);
    expect((await get("localhost", "/edge/tls-ask?domain=evil.test")).status).toBe(404);
    expect((await get("localhost", "/edge/tls-ask?domain=away.preview.test")).status).toBe(404);
    expect((await get("localhost", "/edge/tls-ask?domain=edge-incus-phx.preview.test")).status).toBe(200); // its relay name (E8)
    expect((await get("localhost", "/edge/tls-ask?domain=edge-incus.preview.test")).status).toBe(404);
  });

  it("refuses terminal websockets (they stay on the Fly gateway)", async () => {
    const status = await new Promise<number>((resolve) => {
      const r = http.request({ host: "127.0.0.1", port: edgePort, path: "/pods/pub", headers: { host: "localhost", connection: "Upgrade", upgrade: "websocket" } });
      r.on("response", (res) => resolve(res.statusCode ?? 0));
      r.on("upgrade", () => resolve(101));
      r.on("error", () => resolve(-1));
      r.end();
    });
    expect(status).toBe(404);
  });
});

describe("clientIp behind the box's own TLS proxy", () => {
  const req = (peer: string, xff?: string) =>
    ({ socket: { remoteAddress: peer }, headers: xff ? { "x-forwarded-for": xff } : {} }) as unknown as http.IncomingMessage;
  it("takes the last X-Forwarded-For hop from loopback only", () => {
    expect(clientIp(req("127.0.0.1", "6.6.6.6, 203.0.113.7"), false, true)).toBe("203.0.113.7");
    expect(clientIp(req("10.201.0.5", "203.0.113.7"), false, true)).toBe("10.201.0.5");
    expect(clientIp(req("127.0.0.1", "203.0.113.7"), false, false)).toBe("127.0.0.1");
  });
});
