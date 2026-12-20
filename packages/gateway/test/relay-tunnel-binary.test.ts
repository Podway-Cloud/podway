import { describe, it, expect, afterEach } from "vitest";
import { WebSocketServer, WebSocket } from "ws";
import { GatewayServer } from "../src/server.js";
import { RelayRegistry } from "../src/relay-registry.js";
import { decodeTunnelData, encodeTunnelData } from "../src/relay-tunnel-router.js";
import { FakeRelayAuthority } from "./fake-relay-authority.js";
import type { PodService } from "@podway/control-plane";

/**
 * Tunnel bytes on the relay link: a relay that announces `caps: ["bin1"]` gets (and may send)
 * binary frames; an older relay keeps base64-in-JSON. Real gateway, fake pod-agent, fake relay.
 * Also measures what the relay link carries for the same transfer in each mode.
 */
let cleanup: Array<() => void> = [];
afterEach(() => { cleanup.forEach((f) => f()); cleanup = []; });

const CHUNK = 64 * 1024;
const DOWN_CHUNKS = 32; // 2 MiB relay → pod
const UP = Buffer.alloc(CHUNK, 7); // 64 KiB pod → relay

async function transfer(caps: string[] | undefined) {
  let podGot = 0;
  let podReady!: () => void;
  const ready = new Promise<void>((r) => (podReady = r));
  const podAgent = new WebSocketServer({ port: 0 });
  podAgent.on("connection", (ws) => {
    ws.send(JSON.stringify({ type: "control-hello" }));
    ws.send(JSON.stringify({ type: "tunnel-open", id: "p1", host: "example.com", port: 443 }));
    ws.on("message", (d) => {
      const m = JSON.parse(String(d));
      if (m.type === "tunnel-ready") ws.send(JSON.stringify({ type: "tunnel-data", id: "p1", b64: UP.toString("base64") }));
      if (m.type === "tunnel-data") {
        podGot += Buffer.from(m.b64, "base64").length;
        if (podGot >= CHUNK * DOWN_CHUNKS) podReady();
      }
    });
  });
  cleanup.push(() => podAgent.close());
  const podPort = (podAgent.address() as import("node:net").AddressInfo).port;

  const authority = new FakeRelayAuthority();
  const gateway = new GatewayServer({
    control: { listRunningIds: async () => ["pod-1"], ownerOf: async () => "owner-a" } as unknown as PodService,
    authenticate: async () => null,
    resolveAgentUrl: async () => `ws://127.0.0.1:${podPort}`,
    host: "127.0.0.1",
    port: 0,
    tickMs: 60_000,
    relays: new RelayRegistry(),
    relayAuthority: authority,
  });
  const { port } = await gateway.listen();
  cleanup.push(() => void gateway.close());

  authority.put("PAIR", "owner-a");
  const relay = new WebSocket(`ws://127.0.0.1:${port}/relay?code=PAIR`);
  cleanup.push(() => relay.close());
  let gwCaps: unknown;
  let upBytes = 0;
  let upWire = 0;
  let upBinary = false;
  let downWire = 0;
  const sendDown = (id: string) => {
    for (let i = 0; i < DOWN_CHUNKS; i++) {
      const chunk = Buffer.alloc(CHUNK, i);
      const useBin = Array.isArray(gwCaps) && gwCaps.includes("bin1") && caps?.includes("bin1");
      const frame = useBin ? encodeTunnelData(id, chunk) : JSON.stringify({ type: "tunnel-data", id, b64: chunk.toString("base64") });
      downWire += frame.length;
      relay.send(frame, { binary: Boolean(useBin) });
    }
  };
  relay.on("message", (d, isBinary) => {
    const buf = d as Buffer;
    if (isBinary) {
      upWire += buf.length;
      upBinary = true;
      upBytes += decodeTunnelData(buf)!.chunk.length;
      return;
    }
    const m = JSON.parse(String(d));
    if (m.type === "relay-hello") gwCaps = m.caps;
    if (m.type === "tunnel-open") {
      relay.send(JSON.stringify({ type: "tunnel-ready", id: m.id }));
      sendDown(m.id);
    }
    if (m.type === "tunnel-data") {
      upWire += String(d).length;
      upBytes += Buffer.from(m.b64, "base64").length;
    }
  });
  await new Promise((r) => relay.once("open", r));
  relay.send(JSON.stringify({ type: "relay-online", loginDomains: [], ...(caps ? { caps } : {}) }));

  await Promise.race([ready, new Promise((_, rej) => setTimeout(() => rej(new Error("transfer timed out")), 10_000))]);
  const deadline = Date.now() + 3000;
  while (upBytes < UP.length && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
  return { gwCaps, podGot, upBytes, upBinary, upWire, downWire };
}

describe("relay tunnel binary frames", () => {
  it("negotiates binary with a relay that announces bin1, both directions", async () => {
    const r = await transfer(["bin1"]);
    expect(r.gwCaps).toEqual(["bin1"]);
    expect(r.podGot).toBe(CHUNK * DOWN_CHUNKS); // relay → pod bytes intact
    expect(r.upBytes).toBe(UP.length); // pod → relay bytes intact
    expect(r.upBinary).toBe(true);
    // Binary frame overhead is the id header only.
    expect(r.upWire).toBeLessThan(UP.length + 64);
    expect(r.downWire).toBeLessThan(CHUNK * DOWN_CHUNKS + DOWN_CHUNKS * 64);
  });

  it("keeps base64 JSON for an older relay that announces nothing", async () => {
    const r = await transfer(undefined);
    expect(r.podGot).toBe(CHUNK * DOWN_CHUNKS);
    expect(r.upBytes).toBe(UP.length);
    expect(r.upBinary).toBe(false);
    expect(r.upWire).toBeGreaterThan(UP.length * 1.3);
  });

  it("measures the relay-link saving for the same transfer", async () => {
    const legacy = await transfer(undefined);
    cleanup.forEach((f) => f()); cleanup = [];
    const bin = await transfer(["bin1"]);
    const total = (x: { upWire: number; downWire: number }) => x.upWire + x.downWire;
    const saved = 1 - total(bin) / total(legacy);
    console.log(`relay link bytes: legacy ${total(legacy)}, binary ${total(bin)}, saved ${(saved * 100).toFixed(1)}%`);
    expect(saved).toBeGreaterThan(0.24);
  });

  it("codec round-trips and rejects junk", () => {
    const f = encodeTunnelData("tn-42", Buffer.from("hello"));
    expect(decodeTunnelData(f)).toEqual({ id: "tn-42", chunk: Buffer.from("hello") });
    expect(decodeTunnelData(Buffer.from([2, 0]))).toBeNull();
    expect(decodeTunnelData(Buffer.from([1, 9, 65]))).toBeNull();
  });
});
