import http from "node:http";
import net from "node:net";
import type { AddressInfo } from "node:net";
import { describe, it, expect, afterEach } from "vitest";
import { PodService, InMemoryPodStore, type PodRecord } from "@podway/control-plane";
import type { PodInfo, SandboxProvider } from "@podway/provider";
import { GatewayServer } from "../src/server.js";

// Prod, 2026-12-14: gateway→pod sockets sat ESTABLISHED with ~100 KB unread in Recv-Q after the
// browser went away, until TCP memory hit the kernel's pressure mark and every preview crawled.
// When ONE side of a proxied preview connection goes away, the OTHER side must be destroyed.

const running = (id: string): PodInfo => ({ id, status: "running", region: "fra", endpoint: null, keepAwake: false });
const provider = { getPod: async (id: string) => running(id) } as unknown as SandboxProvider;

let app: net.Server | http.Server;
let upstreamClosed: Promise<void>;
let upstreamGotRequest: Promise<void>;
let gateway: GatewayServer;
let gwPort: number;
let store: InMemoryPodStore;

/** Pod app that streams a body and never finishes it; resolves `upstreamClosed` when its socket dies. */
async function startSlowApp(type: string) {
  let gotReq!: () => void, closed!: () => void;
  upstreamGotRequest = new Promise((r) => (gotReq = r));
  upstreamClosed = new Promise((r) => (closed = r));
  app = http.createServer((req, res) => {
    req.socket.on("close", closed);
    res.writeHead(200, { "content-type": type });
    res.write("x".repeat(64 * 1024));
    gotReq();
  });
  await new Promise<void>((r) => app.listen(0, "127.0.0.1", r));
}

/** Raw TCP pod app for the upgrade path: answers 101 then streams forever. */
async function startRawApp() {
  let gotReq!: () => void, closed!: () => void;
  upstreamGotRequest = new Promise((r) => (gotReq = r));
  upstreamClosed = new Promise((r) => (closed = r));
  app = net.createServer((c) => {
    c.on("error", () => {});
    c.on("close", closed);
    c.once("data", () => {
      c.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n");
      gotReq();
    });
  });
  await new Promise<void>((r) => app.listen(0, "127.0.0.1", r));
}

async function startGateway(badge: boolean) {
  store = new InMemoryPodStore();
  const now = new Date().toISOString();
  await store.create({
    id: "shop-pod-0001", ownerId: "u1", environmentName: "nextjs-starter", name: null, status: "running", region: "fra",
    keepAwake: false, previewPublic: true, previewAppAuth: false, authedAt: null, sessionUrl: null,
    provisionAttempts: 0, provisionLeaseUntil: null, provisionError: null, createdAt: now, lastActiveAt: now,
  } as PodRecord);
  gateway = new GatewayServer({
    control: new PodService(provider, store, { environmentsRoot: "/tmp" }),
    authenticate: async () => null,
    resolveAgentUrl: async () => "ws://127.0.0.1:1",
    previewBase: "preview.test",
    resolvePreviewOrigin: async () => `http://127.0.0.1:${(app.address() as AddressInfo).port}`,
    host: "127.0.0.1",
    port: 0,
    tickMs: 60_000,
    provisionIntervalMs: 0,
    appOrigin: "https://app.test",
    badgeFor: async () => badge,
  });
  gwPort = (await gateway.listen()).port;
}

const within = (p: Promise<void>, ms = 2000) =>
  Promise.race([p.then(() => "closed"), new Promise((r) => setTimeout(() => r("leaked"), ms))]);

/** Open a preview request, wait until the pod app is streaming, then abort the client. */
async function abortMidResponse(headers: Record<string, string>) {
  const req = http.request({ host: "127.0.0.1", port: gwPort, path: "/", headers: { host: "shop-pod-0001.preview.test", ...headers } });
  req.on("error", () => {});
  req.end();
  await upstreamGotRequest;
  await new Promise((r) => setTimeout(r, 100));
  req.destroy();
}

afterEach(async () => {
  await gateway.close();
  (app as { closeAllConnections?: () => void }).closeAllConnections?.();
  await new Promise<void>((r) => app.close(() => r()));
});

describe("preview proxy: one side gone ⇒ the other is destroyed", () => {
  it("streamed response: client aborts ⇒ upstream socket closed", async () => {
    await startSlowApp("application/octet-stream");
    await startGateway(false);
    await abortMidResponse({});
    expect(await within(upstreamClosed)).toBe("closed");
  });

  it("badge-buffered HTML: client aborts ⇒ upstream socket closed", async () => {
    await startSlowApp("text/html");
    await startGateway(true);
    await abortMidResponse({ "sec-fetch-dest": "document", accept: "text/html" });
    expect(await within(upstreamClosed)).toBe("closed");
  });

  it("raw upgrade pipe: client resets ⇒ upstream socket closed", async () => {
    await startRawApp();
    await startGateway(false);
    const c = net.connect(gwPort, "127.0.0.1");
    c.on("error", () => {});
    c.write("GET /live HTTP/1.1\r\nHost: shop-pod-0001.preview.test\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n");
    await upstreamGotRequest;
    await new Promise((r) => setTimeout(r, 100));
    c.resetAndDestroy(); // RST: the gateway sees an error, not a clean FIN
    expect(await within(upstreamClosed)).toBe("closed");
  });
});
