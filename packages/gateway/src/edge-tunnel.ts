import type http from "node:http";
import type { Duplex } from "node:stream";
import { timingSafeEqual } from "node:crypto";
import { WebSocket, WebSocketServer, type RawData } from "ws";
import { attachHeartbeat, type HeartbeatSocket } from "@podway/shared/heartbeat";
import { TunnelRouter, TUNNEL_BIN_CAP, decodeTunnelData, type TunnelRelayLink } from "./relay-tunnel-router.js";

/**
 * Per-box edge, relay tunnel (openspec/changes/per-box-edge E8). The owner's relay links straight to the
 * box edge, and the Fly gateway dials a box pod's control link THROUGH the edge, which passes every frame
 * through unchanged except tunnel streams it can serve itself. Those bytes go relay ↔ box ↔ pod and never
 * cross Fly. Anything the edge cannot serve (no relay link here) falls through to Fly as before.
 */
export interface EdgeTunnelDeps {
  /** This box's name (pods.provider) — prefixes stream ids. */
  box: string;
  /** This box's edge token. The Fly gateway presents it to splice a control link through here. */
  token: string;
  /** Who owns a relay reconnect token — asked of the Fly gateway (POST /edge/relay). */
  relayOwner(token: string): Promise<string | null>;
  log?(event: string, detail?: Record<string, unknown>): void;
  /** Dial a pod's control socket (tests point the 10.x address at loopback). */
  connect?(url: string): WebSocket;
  /** How often a live relay link's token is re-checked (an owner's Disconnect revokes it). */
  recheckMs?: number;
}

type RelayLink = TunnelRelayLink & { close(code?: number, reason?: string): void };

const asData = (d: RawData, isBinary: boolean): string | Buffer =>
  isBinary ? (Array.isArray(d) ? Buffer.concat(d) : Buffer.from(d as Buffer)) : String(d);

const refuseSocket = (socket: Duplex, code: number, msg: string) => {
  socket.end(`HTTP/1.1 ${code} ${msg}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
};

export class EdgeTunnel {
  private readonly wss = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 });
  private readonly relays = new Map<string, RelayLink>();
  /** Spliced pods: owner, name, the pod's socket, and the stream ids served HERE (not by Fly). */
  private readonly pods = new Map<string, { ownerId: string; name: string | null; pod: WebSocket; local: Set<string> }>();
  readonly router: TunnelRouter;

  constructor(private readonly d: EdgeTunnelDeps) {
    this.router = new TunnelRouter({
      ownerOf: async (podId) => this.pods.get(podId)?.ownerId ?? null,
      podName: async (podId) => this.pods.get(podId)?.name ?? null,
      relayLink: (ownerId) => this.relays.get(ownerId) ?? null,
      toPod: (podId, msg) => {
        const p = this.pods.get(podId);
        if (!p || p.pod.readyState !== WebSocket.OPEN) return false;
        if (msg.type === "tunnel-close" || msg.type === "tunnel-refused") p.local.delete(String(msg.id));
        p.pod.send(JSON.stringify(msg));
        return true;
      },
      log: d.log,
      idPrefix: `et-${d.box}`,
    });
  }

  private tokenOk(authorization: string | undefined): boolean {
    const a = Buffer.from(authorization ?? "");
    const b = Buffer.from(`Bearer ${this.d.token}`);
    return a.length === b.length && timingSafeEqual(a, b);
  }

  /** Has this owner's relay a live link to this edge? (Tests and the Fly-side fallback reason.) */
  hasRelay(ownerId: string): boolean {
    return this.relays.has(ownerId);
  }

  /**
   * Fly gateway → `/edge/control?pod&owner&name&agent`: dial the pod's control link and splice it. Served
   * only on the box's WireGuard listener, never behind Caddy, and only for this box's edge token.
   */
  handleControl(req: http.IncomingMessage, socket: Duplex, head: Buffer): void {
    const q = new URL(req.url ?? "/", "http://edge").searchParams;
    const podId = q.get("pod") ?? "";
    const ownerId = q.get("owner") ?? "";
    const agent = (q.get("agent") ?? "").replace(/\/$/, "");
    if (!this.tokenOk(req.headers.authorization)) return refuseSocket(socket, 401, "Unauthorized");
    // Only a pod on this box's private bridge — a leaked token must not turn the edge into a proxy.
    if (!podId || !ownerId || !/^ws:\/\/10\.\d{1,3}\.\d{1,3}\.\d{1,3}:\d{2,5}$/.test(agent)) {
      return refuseSocket(socket, 400, "Bad Request");
    }
    const pod = this.d.connect?.(`${agent}/control`) ?? new WebSocket(`${agent}/control`);
    const early: (string | Buffer)[] = [];
    let fly: WebSocket | null = null;
    pod.on("message", (d, bin) => {
      const m = asData(d, bin);
      if (fly) this.fromPod(podId, m, fly);
      else early.push(m);
    });
    pod.on("error", () => {});
    const t = setTimeout(() => pod.terminate(), 10_000);
    pod.once("error", () => {
      clearTimeout(t);
      refuseSocket(socket, 502, "Bad Gateway");
    });
    pod.once("open", () => {
      clearTimeout(t);
      this.wss.handleUpgrade(req, socket, head, (ws) => {
        fly = ws;
        const prev = this.pods.get(podId);
        if (prev) prev.pod.close();
        const entry = { ownerId, name: q.get("name") || null, pod, local: new Set<string>() };
        this.pods.set(podId, entry);
        ws.on("message", (d, bin) => {
          if (pod.readyState === WebSocket.OPEN) pod.send(asData(d, bin), { binary: bin });
        });
        const gone = () => {
          ws.close();
          pod.close();
          if (this.pods.get(podId) === entry) {
            this.pods.delete(podId);
            this.router.dropPod(podId);
          }
        };
        ws.on("close", gone);
        ws.on("error", gone);
        pod.on("close", gone);
        for (const m of early.splice(0)) this.fromPod(podId, m, ws);
        this.d.log?.("edge_control_spliced", { podId });
      });
    });
  }

  /** A frame from the pod: a tunnel frame for a stream served here goes to the router, the rest to Fly. */
  private fromPod(podId: string, m: string | Buffer, fly: WebSocket): void {
    const p = this.pods.get(podId);
    if (p && typeof m === "string" && m.startsWith('{"type":"tunnel-')) {
      try {
        const msg = JSON.parse(m) as { type: string; id?: string; host?: string; port?: number; b64?: string };
        const id = String(msg.id ?? "");
        if (msg.type === "tunnel-open" && id && this.relays.has(p.ownerId)) {
          p.local.add(id);
          void this.router.open(podId, id, String(msg.host ?? ""), Number(msg.port));
          return;
        }
        if (p.local.has(id)) {
          if (msg.type === "tunnel-data") this.router.fromPod(podId, id, { kind: "data", b64: String(msg.b64 ?? "") });
          else if (msg.type === "tunnel-close") {
            p.local.delete(id);
            this.router.fromPod(podId, id, { kind: "close" });
          }
          return;
        }
      } catch {
        /* not ours to judge — pass it on */
      }
    }
    if (fly.readyState === WebSocket.OPEN) fly.send(m, { binary: typeof m !== "string" });
  }

  /** The owner's relay → `/relay-tunnel?token=`: tunnel frames only, authenticated by the Fly gateway. */
  handleRelay(req: http.IncomingMessage, socket: Duplex, head: Buffer): void {
    const token = new URL(req.url ?? "/", "http://edge").searchParams.get("token") ?? "";
    if (!token) return refuseSocket(socket, 400, "Bad Request");
    this.wss.handleUpgrade(req, socket, head, (ws) => {
      let ownerId: string | null = null;
      const pending: (string | Buffer)[] = [];
      const link: RelayLink = {
        binary: false,
        send: (s) => ws.readyState === WebSocket.OPEN && (ws.send(s), true),
        sendBinary: (f) => ws.readyState === WebSocket.OPEN && (ws.send(f, { binary: true }), true),
        close: (code, reason) => ws.close(code, reason),
      };
      const onFrame = (m: string | Buffer) => {
        if (typeof m !== "string") {
          const f = decodeTunnelData(m);
          if (f) this.router.fromRelayData(ownerId!, f.id, f.chunk);
          return;
        }
        try {
          const msg = JSON.parse(m) as { type?: string; id?: string; caps?: unknown };
          if (msg.type === "relay-online") link.binary = Array.isArray(msg.caps) && msg.caps.includes(TUNNEL_BIN_CAP);
          else if (msg.type?.startsWith("tunnel-")) this.router.fromRelay(ownerId!, msg as { type: string; id?: string });
        } catch {
          /* junk frame */
        }
      };
      ws.on("message", (d, bin) => {
        const m = asData(d, bin);
        if (ownerId) onFrame(m);
        else pending.push(m);
      });
      ws.on("error", () => {});
      void this.d
        .relayOwner(token)
        .catch(() => null)
        .then((owner) => {
          if (!owner) return void ws.close(4401, "invalid relay token");
          if (ws.readyState !== WebSocket.OPEN) return;
          ownerId = owner;
          const prev = this.relays.get(owner);
          this.relays.set(owner, link);
          if (prev) prev.close(1000, "replaced");
          ws.send(JSON.stringify({ type: "relay-hello", caps: [TUNNEL_BIN_CAP] }));
          for (const m of pending.splice(0)) onFrame(m);
          const stopHb = attachHeartbeat(ws as unknown as HeartbeatSocket, { pingIntervalMs: 15_000, pongTimeoutMs: 10_000 });
          const recheck = setInterval(() => {
            void this.d.relayOwner(token).then((o) => o !== owner && ws.close(4401, "relay token revoked")).catch(() => undefined);
          }, this.d.recheckMs ?? 5 * 60_000);
          recheck.unref?.();
          ws.on("close", () => {
            stopHb();
            clearInterval(recheck);
            if (this.relays.get(owner) !== link) return;
            this.relays.delete(owner);
            this.router.dropOwner(owner);
          });
          this.d.log?.("edge_relay_connected", { ownerId: owner });
        });
    });
  }

  close(): void {
    this.router.close();
    for (const r of this.relays.values()) r.close(1001, "edge stopping");
    for (const p of this.pods.values()) p.pod.close();
  }
}
