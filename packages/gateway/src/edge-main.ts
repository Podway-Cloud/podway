/** Box edge entrypoint (per-box-edge): the gateway's preview proxy on an Incus box, behind Caddy.
 * Installed by scripts/incus/box/podway-edge/install.sh as one bundled file. */
import { GatewayServer } from "./server.js";
import { edgeClient } from "./edge.js";

const need = (k: string): string => {
  const v = process.env[k];
  if (!v) throw new Error(`podway-edge: ${k} is required`);
  return v;
};
const previewBase = need("PODWAY_PREVIEW_BASE");
const server = new GatewayServer({
  edge: true,
  previewBase,
  appOrigin: need("PODWAY_APP_ORIGIN"),
  host: process.env.PODWAY_EDGE_HOST ?? "127.0.0.1",
  port: Number(process.env.PODWAY_EDGE_PORT ?? 8090),
  ...edgeClient({ authorityUrl: need("PODWAY_EDGE_AUTHORITY_URL"), token: need("PODWAY_EDGE_TOKEN"), previewBase }),
  resolveAgentUrl: () => Promise.reject(new Error("terminals are served by the Fly gateway")),
});
const { host, port } = await server.listen();
console.log(`podway-edge ${need("PODWAY_EDGE_BOX")} listening on ${host}:${port} for *.${previewBase}`);
