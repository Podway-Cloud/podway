import { describe, it, expect, afterEach } from "vitest";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { WebSocketServer, WebSocket } from "ws";
import { GatewayServer } from "../src/server.js";
import { RelayRegistry } from "../src/relay-registry.js";
import { EdgeTunnel } from "../src/edge-tunnel.js";
import { decodeTunnelData, encodeTunnelData } from "../src/relay-tunnel-router.js";
import { FakeRelayAuthority } from "./fake-relay-authority.js";
import type { PodService } from "@podway/control-plane";

/**
 * Per-box edge relay tunnel (per-box-edge E8): the Fly-role gateway dials the pod's control link through
 * the box edge; a relay linked to the edge gets the pod's tunnel served there, and no tunnel byte crosses
 * the Fly-role gateway. A relay NOT linked to the edge is served by the Fly-role gateway as before.
 */
let cleanup: Array<() => void> = [];
afterEach(() => { cleanup.forEach((f) => f()); cleanup = []; });
const until = async (ok: () => boolean, ms = 8000) => {
  const end = Date.now() + ms;
  while (!ok() && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
  return ok();
};
const EDGE_TOKEN = "incus-phx.secret";

async function setup(opts: { edgeDown?: boolean } = {}) {
  // Fake pod-agent: hello, a non-tunnel frame, then one tunnel stream once asked.
  const pod = { got: Buffer.alloc(0), events: [] as string[], ws: null as WebSocket | null };
  const podAgent = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  podAgent.on("connection", (ws) => {
    pod.ws = ws;
    ws.send(JSON.stringify({ type: "control-hello" }));
    ws.on("message", (d) => {
      const m = JSON.parse(String(d));
      pod.events.push(m.type);
      if (m.type === "tunnel-ready") ws.send(JSON.stringify({ type: "tunnel-data", id: "p1", b64: Buffer.from("GET /").toString("base64") }));
      if (m.type === "tunnel-data") pod.got = Buffer.concat([pod.got, Buffer.from(m.b64, "base64")]);
    });
  });
  cleanup.push(() => podAgent.close());
  await new Promise((r) => podAgent.once("listening", r));
  const podPort = (podAgent.address() as AddressInfo).port;

  // The box edge: control splice + relay endpoint on one test server.
  // The edge dials only ws://10.x agents; the test pod is on loopback.
  const tunnel = new EdgeTunnel({
    box: "incus-phx",
    token: EDGE_TOKEN,
    relayOwner: async (t) => (t === "TOK" ? "owner-a" : null),
    connect: (url) => new WebSocket(url.replace("10.0.0.1", "127.0.0.1")),
  });
  const edgeHttp = http.createServer();
  edgeHttp.on("upgrade", (req, socket, head) => {
    if (req.url?.startsWith("/edge/control")) tunnel.handleControl(req, socket, head);
    else tunnel.handleRelay(req, socket, head);
  });
  await new Promise<void>((r) => edgeHttp.listen(0, "127.0.0.1", r));
  cleanup.push(() => { tunnel.close(); edgeHttp.close(); });
  const edgePort = opts.edgeDown ? 1 : (edgeHttp.address() as AddressInfo).port;

  const authority = new FakeRelayAuthority();
  const gateway = new GatewayServer({
    control: { listRunningIds: async () => ["pod-1"], ownerOf: async () => "owner-a" } as unknown as PodService,
    authenticate: async () => null,
    resolveAgentUrl: async () => `ws://127.0.0.1:${podPort}`,
    controlVia: async (podId) => ({
      url: `ws://127.0.0.1:${edgePort}/edge/control?pod=${podId}&owner=owner-a&agent=${encodeURIComponent(`ws://10.0.0.1:${podPort}`)}`,
      headers: { authorization: `Bearer ${EDGE_TOKEN}` },
    }),
    relayEdges: [`ws://127.0.0.1:${edgePort}/relay-tunnel`],
    host: "127.0.0.1",
    port: 0,
    tickMs: 60_000,
    relays: new RelayRegistry(),
    relayAuthority: authority,
  });
  const { port } = await gateway.listen();
  cleanup.push(() => void gateway.close());
  authority.put("PAIR", "owner-a");
  return { pod, tunnel, gateway, port, edgePort, authority };
}

/** A relay that answers tunnel-open, sends `down` bytes, and records uploads — on whichever link. */
function fakeRelay(url: string, down: Buffer, seen: { opens: string[]; up: Buffer; flyHello?: Record<string, unknown> }) {
  const ws = new WebSocket(url);
  ws.on("open", () => ws.send(JSON.stringify({ type: "relay-online", loginDomains: [], caps: ["bin1"] })));
  ws.on("message", (d, bin) => {
    if (bin) {
      seen.up = Buffer.concat([seen.up, decodeTunnelData(d as Buffer)!.chunk]);
      return;
    }
    const m = JSON.parse(String(d));
    if (m.type === "relay-hello" && m.ownerId) seen.flyHello = m;
    if (m.type === "tunnel-open") {
      seen.opens.push(`${url.includes("relay-tunnel") ? "edge" : "fly"}:${m.id}`);
      ws.send(JSON.stringify({ type: "tunnel-ready", id: m.id }));
      ws.send(encodeTunnelData(m.id, down), { binary: true });
    }
  });
  cleanup.push(() => ws.close());
  return ws;
}

describe("per-box edge relay tunnel", () => {
  it("serves a box pod's tunnel at the edge when the relay is linked there; Fly carries no tunnel byte", async () => {
    const s = await setup();
    const down = Buffer.alloc(100_000, 3);
    const seen = { opens: [] as string[], up: Buffer.alloc(0) } as { opens: string[]; up: Buffer; flyHello?: Record<string, unknown> };
    fakeRelay(`ws://127.0.0.1:${s.port}/relay?code=PAIR`, down, seen);
    expect(await until(() => Boolean(seen.flyHello))).toBe(true);
    expect(seen.flyHello!.edges).toEqual([`ws://127.0.0.1:${s.edgePort}/relay-tunnel`]);
    fakeRelay(`ws://127.0.0.1:${s.edgePort}/relay-tunnel?token=TOK`, down, seen);
    expect(await until(() => s.tunnel.hasRelay("owner-a"))).toBe(true);
    expect(await until(() => s.pod.ws !== null)).toBe(true);

    s.pod.ws!.send(JSON.stringify({ type: "tunnel-open", id: "p1", host: "example.com", port: 443 }));
    expect(await until(() => s.pod.got.length === down.length)).toBe(true);
    expect(await until(() => seen.up.toString() === "GET /")).toBe(true);
    expect(seen.opens).toEqual(["edge:et-incus-phx-1"]);
    // The Fly-role gateway routed nothing: no stream, no byte.
    const flyUsage = (s.gateway as unknown as { tunnels: { usageSnapshot(): { domains: unknown[]; owners: { connections: number; bytesUp: number; bytesDown: number }[] } } }).tunnels.usageSnapshot();
    expect(flyUsage.domains).toEqual([]);
    expect(flyUsage.owners.map((o) => o.connections + o.bytesUp + o.bytesDown)).toEqual([0]);
  });

  it("falls back to the Fly gateway when the relay has no edge link", async () => {
    const s = await setup();
    const down = Buffer.from("via fly");
    const seen = { opens: [] as string[], up: Buffer.alloc(0) };
    fakeRelay(`ws://127.0.0.1:${s.port}/relay?code=PAIR`, down, seen);
    expect(await until(() => s.pod.ws !== null)).toBe(true);
    await new Promise((r) => setTimeout(r, 200));
    s.pod.ws!.send(JSON.stringify({ type: "tunnel-open", id: "p1", host: "example.com", port: 443 }));
    expect(await until(() => s.pod.got.toString() === "via fly")).toBe(true);
    expect(seen.opens).toEqual(["fly:tn-1"]);
  });

  it("dials the pod directly when the edge is unreachable", async () => {
    const s = await setup({ edgeDown: true });
    const seen = { opens: [] as string[], up: Buffer.alloc(0) };
    fakeRelay(`ws://127.0.0.1:${s.port}/relay?code=PAIR`, Buffer.from("direct"), seen);
    expect(await until(() => s.pod.ws !== null)).toBe(true);
    await new Promise((r) => setTimeout(r, 200));
    s.pod.ws!.send(JSON.stringify({ type: "tunnel-open", id: "p1", host: "example.com", port: 443 }));
    expect(await until(() => s.pod.got.toString() === "direct")).toBe(true);
  });

  it("refuses a control splice without the box token or to a non-bridge address, and a bad relay token", async () => {
    const s = await setup();
    const status = (url: string, headers?: Record<string, string>) =>
      new Promise<number>((r) => {
        const ws = new WebSocket(url, { headers });
        ws.on("unexpected-response", (_q, res) => r(res.statusCode ?? 0));
        ws.on("open", () => (ws.close(), r(101)));
        ws.on("error", () => r(-1));
      });
    const base = `ws://127.0.0.1:${s.edgePort}/edge/control?pod=p&owner=o&agent=`;
    expect(await status(`${base}ws://10.0.0.9:8080`, { authorization: "Bearer wrong" })).toBe(401);
    expect(await status(`${base}${encodeURIComponent("ws://example.com:80")}`, { authorization: `Bearer ${EDGE_TOKEN}` })).toBe(400);
    const code = await new Promise<number>((r) => {
      const ws = new WebSocket(`ws://127.0.0.1:${s.edgePort}/relay-tunnel?token=NOPE`);
      ws.on("close", (c) => r(c));
    });
    expect(code).toBe(4401);
  });
});
