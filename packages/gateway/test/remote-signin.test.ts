import { describe, it, expect, beforeEach, afterEach } from "vitest";
import type { AddressInfo } from "node:net";
import { WebSocket, WebSocketServer } from "ws";
import { PodService, InMemoryPodStore } from "@podway/control-plane";
import type { SandboxProvider } from "@podway/provider";
import { GatewayServer, remoteSigninUpstream } from "../src/server.js";

/** The gateway only needs the pod's status from the provider here. */
const provider = new Proxy({} as SandboxProvider, {
  get: (_t, k) => (k === "then" ? undefined : async (id: string) => ({ id, status: "running", region: "fra", endpoint: null, keepAwake: false })),
});

let fakeAgent: WebSocketServer;
let seenPaths: string[];
let gateway: GatewayServer;
let gwPort: number;
let store: InMemoryPodStore;
const clients: WebSocket[] = [];

beforeEach(async () => {
  seenPaths = [];
  // A stand-in pod-agent: records the path it was dialled on and echoes binary frames.
  fakeAgent = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  await new Promise((r) => fakeAgent.once("listening", r));
  fakeAgent.on("connection", (ws, req) => {
    seenPaths.push(req.url ?? "");
    ws.on("message", (d, binary) => ws.send(d, { binary }));
  });
  store = new InMemoryPodStore();
  const now = new Date().toISOString();
  await store.create({
    id: "pod1", ownerId: "u1", environmentName: "nextjs-starter", name: null, status: "running", region: "fra",
    keepAwake: false, previewPublic: false, previewAppAuth: false, authedAt: null, sessionUrl: null,
    provisionAttempts: 0, provisionLeaseUntil: null, provisionError: null, createdAt: now, lastActiveAt: now,
  });
  gateway = new GatewayServer({
    control: new PodService(provider, store, { environmentsRoot: "/tmp" }),
    authenticate: async (req) => {
      const u = req.headers["x-podway-user"];
      return typeof u === "string" ? u : null;
    },
    resolveAgentUrl: async () => `ws://127.0.0.1:${(fakeAgent.address() as AddressInfo).port}`,
    host: "127.0.0.1",
    port: 0,
    tickMs: 60_000,
    provisionIntervalMs: 0,
  });
  gwPort = (await gateway.listen()).port;
});

afterEach(async () => {
  for (const c of clients.splice(0)) c.terminate();
  await gateway.close();
  await new Promise((r) => fakeAgent.close(r));
});

function open(path: string, user?: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${gwPort}${path}`, user ? { headers: { "x-podway-user": user } } : undefined);
    clients.push(ws);
    ws.on("open", () => resolve(ws));
    ws.on("error", reject);
    ws.on("unexpected-response", (_q, res) => reject(new Error(`http ${res.statusCode}`)));
  });
}

describe("remote sign-in WebSocket route", () => {
  it("routes the owner to the pod-agent's /remote-signin with only the screen params, binary both ways", async () => {
    const ws = await open("/pods/pod1/remote-signin?w=780&h=1400&s=2&__pw_t=secret&x=../evil", "u1");
    const echo = new Promise<{ d: Buffer; binary: boolean }>((r) => ws.once("message", (d, binary) => r({ d: d as Buffer, binary })));
    ws.send(Buffer.from([0x52, 0x46, 0x42]));
    const m = await echo;
    expect(m.binary).toBe(true);
    expect([...m.d]).toEqual([0x52, 0x46, 0x42]);
    expect(seenPaths).toEqual(["/remote-signin?w=780&h=1400&s=2"]);
  });

  it("refuses an unauthenticated viewer (401) and a non-owner (404)", async () => {
    await expect(open("/pods/pod1/remote-signin?w=800&h=600")).rejects.toThrow(/401/);
    await expect(open("/pods/pod1/remote-signin?w=800&h=600", "u2")).rejects.toThrow(/404/);
    expect(seenPaths).toEqual([]);
  });

  it("forwards the viewer's Close (stop=1) and nothing else", () => {
    expect(remoteSigninUpstream("ws://pod:8080", "/pods/p1/remote-signin?stop=1&x=evil")).toBe("ws://pod:8080/remote-signin?stop=1");
  });

  it("forwards the viewer's time zone and language only when they are a valid IANA zone / BCP-47 tag", () => {
    expect(remoteSigninUpstream("ws://pod:8080", "/pods/p1/remote-signin?w=800&h=600&s=1&tz=Europe%2FBerlin&lang=de-DE")).toBe(
      "ws://pod:8080/remote-signin?w=800&h=600&s=1&tz=Europe%2FBerlin&lang=de-DE",
    );
    expect(remoteSigninUpstream("ws://pod:8080", "/pods/p1/remote-signin?w=800&tz=..%2F..%2Fetc&lang=en%27%3Brm")).toBe("ws://pod:8080/remote-signin?w=800");
  });

  it("leaves the terminal path untouched", () => {
    expect(remoteSigninUpstream("ws://pod:8080", "/pods/p1?__pw_t=x")).toBe("ws://pod:8080");
    expect(remoteSigninUpstream("ws://pod:8080", "/pods/p1/other")).toBe("ws://pod:8080");
  });
});
