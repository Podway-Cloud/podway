/** Box edge entrypoint (per-box-edge): the gateway's preview proxy on an Incus box, behind Caddy.
 * Installed by scripts/incus/box/podway-edge/install.sh as one bundled file. */
import http from "node:http";
import { GatewayServer } from "./server.js";
import { edgeClient } from "./edge.js";
import { EdgeTunnel } from "./edge-tunnel.js";

const need = (k: string): string => {
  const v = process.env[k];
  if (!v) throw new Error(`podway-edge: ${k} is required`);
  return v;
};
const previewBase = need("PODWAY_PREVIEW_BASE");
const box = need("PODWAY_EDGE_BOX");
const token = need("PODWAY_EDGE_TOKEN");
// The owner's relay links here for tunnel bytes (E8): edge-<box>.<base>/relay-tunnel.
const relayHost = `edge-${box}.${previewBase}`.toLowerCase();
const client = edgeClient({ authorityUrl: need("PODWAY_EDGE_AUTHORITY_URL"), token, previewBase, relayHost });
const log = (event: string, detail?: Record<string, unknown>) => console.log(JSON.stringify({ event, ...detail }));
const tunnel = new EdgeTunnel({ box, token, relayOwner: client.relayOwner, log });
const server = new GatewayServer({
  edge: true,
  previewBase,
  appOrigin: need("PODWAY_APP_ORIGIN"),
  host: process.env.PODWAY_EDGE_HOST ?? "127.0.0.1",
  port: Number(process.env.PODWAY_EDGE_PORT ?? 8090),
  ...client,
  edgeUpgrade: (req, socket, head) => {
    const host = (req.headers.host ?? "").split(":")[0]!.toLowerCase();
    if (host !== relayHost || !(req.url ?? "").startsWith("/relay-tunnel")) return false;
    tunnel.handleRelay(req, socket, head);
    return true;
  },
  resolveAgentUrl: () => Promise.reject(new Error("terminals are served by the Fly gateway")),
});
const { host, port } = await server.listen();
console.log(`podway-edge ${box} listening on ${host}:${port} for *.${previewBase}`);

// The Fly gateway splices box pods' control links through here — on the WireGuard address ONLY (never
// behind Caddy), authenticated with this box's edge token. Unset → off (Fly dials pods directly).
const controlListen = process.env.PODWAY_EDGE_CONTROL_LISTEN;
if (controlListen) {
  const i = controlListen.lastIndexOf(":");
  const ctl = http.createServer((_req, res) => void res.writeHead(404).end());
  ctl.on("upgrade", (req, socket, head) => {
    if ((req.url ?? "").startsWith("/edge/control")) tunnel.handleControl(req, socket, head);
    else socket.destroy();
  });
  ctl.listen(Number(controlListen.slice(i + 1)), controlListen.slice(0, i), () =>
    console.log(`podway-edge ${box} control splice on ${controlListen}`),
  );
}
