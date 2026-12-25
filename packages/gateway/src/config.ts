import type { IncomingMessage } from "node:http";
import type { PodService } from "@podway/control-plane";
import type { Logger } from "@podway/shared/log";

/** What an authenticated request is FOR — lets `authenticate` scope-check a cross-domain bridge
 * token (see the domain split, `docs/plans/domain-split-podway-io.md`). */
export interface AuthExpect {
  podId?: string;
  purpose?: "terminal" | "preview";
}

/**
 * The relay's control-plane surface, as the gateway needs it. Structural, so the real
 * `RelayService` (from @podway/control-plane) satisfies it and a fake stands in for
 * tests. Everything the gateway does to relay auth/state goes through here.
 */
export interface RelayAuthority {
  /** Spend a pairing code, returning the owner it belongs to, or null if unknown,
   * expired, or already used. Single-use is enforced here. */
  redeemPairingCode(code: string): Promise<string | null>;
  /** Mint a fresh pairing code for an owner (used when a pod asks its owner to bring
   * up a relay). */
  mintPairingCode(ownerId: string): Promise<{ code: string; expiresAt: number }>;
  /** Issue a durable, reusable reconnect token at pairing, handed to the relay so it
   * can reconnect after a restart/blip without re-pairing. */
  issueReconnectToken(ownerId: string): Promise<string>;
  /** Validate a reusable reconnect token (does NOT consume it), returning the owner or
   * null if unknown/expired. */
  validateReconnectToken(token: string): Promise<string | null>;
  /** Record (or refresh) that an owner's relay is connected. */
  markConnected(ownerId: string, loginDomains: string[]): Promise<void>;
  /** Keep-alive while the socket is up. */
  heartbeat(ownerId: string): Promise<void>;
  /** Store the relay's latest health report (an untrusted `relay-health` frame; sanitized here). */
  recordHealth?(ownerId: string, raw: unknown): Promise<void>;
  /** The socket closed and we know it. */
  markDisconnected(ownerId: string): Promise<void>;
  /** Reap connection rows disconnected longer than `olderThanMs`; returns how many were removed. */
  reapStaleConnections(olderThanMs: number): Promise<number>;
}

/** A verified bridge token (see @podway/auth/bridge-token), plus — for a preview token close to expiry —
 * its 1-hour successor, so a box edge can slide the session without holding the secret. */
export interface TokenCheck {
  userId: string;
  podId: string;
  purpose: "terminal" | "preview";
  exp: number;
  renewed?: string;
}

export interface GatewayConfig {
  /** Structured logger; defaults to a JSON-line logger on stdout. */
  logger?: Logger;
  /** The control plane (ownership, lifecycle, idle policy). */
  control: PodService;
  /** Fetch-memory sink for the pod control sockets. Optional: absent → the control
   * hub is not created and the gateway behaves exactly as before. */
  fetchMemory?: import("./pod-control-hub.js").FetchMemorySink;
  /** Relay registry. Absent → the /relay endpoint 404s and nothing else changes. */
  relays?: import("./relay-registry.js").RelayRegistry;
  /** Public wss:// base a relay dials to reach this gateway, e.g.
   * "wss://gw.podway.site". Used to build the copy-paste command a pod hands its
   * owner. Absent → the pod-pairing convenience is off (the dashboard still works). */
  relayConnectUrl?: string;
  /** Authority that validates relay pairing codes and records connection state,
   * backed by the shared database (RelayService satisfies this). Absent → a relay
   * cannot authenticate, so /relay closes every connection. Injected as an interface,
   * not a concrete service, so the socket path stays testable without a database. */
  relayAuthority?: RelayAuthority;
  /** Authenticate an upgrade/preview request to a user id, or null if unauthenticated. The optional
   * `expect` lets a caller supply the pod + purpose the request is FOR, so a cross-domain bridge
   * token (post podway.io split) can be scope-checked — a token minted for pod A / "terminal" is
   * rejected for pod B or a preview. The legacy shared cookie ignores `expect` (it only proves the
   * user is signed in; the caller's own ownership check scopes it, as before). */
  authenticate: (req: IncomingMessage, expect?: AuthExpect) => Promise<string | null>;
  /** Resolve a running pod's pod-agent WebSocket URL. */
  resolveAgentUrl: (podId: string) => Promise<string>;
  /**
   * Preview URL base host (e.g. "podway.site"). When set, the gateway
   * also serves `<slug>.<previewBase>` by proxying to the pod's app port. Unset
   * (local/dev) → previews disabled, terminal-only.
   */
  previewBase?: string;
  /**
   * Resolve a CUSTOM hostname (an owner's own domain, e.g. `app.acme.com`) to the pod slug it is
   * attached to, or null. Only `active` domains resolve — a domain whose certificate has not been
   * issued must not serve, or a visitor gets a TLS error instead of a page.
   *
   * A narrow port rather than widening `control`, so self-host (which has no custom domains) simply
   * leaves it unset and every custom-hostname request falls through to the normal 404. Consulted
   * ONLY for a host we do not otherwise recognise, so it costs nothing on the hot paths.
   */
  resolveCustomHost?: (hostname: string) => Promise<CustomHostRoute>;
  /** Pod app port the preview proxies to (default 3000). */
  previewPort?: number;
  /** The main app origin (e.g. "https://podway.io"). When set, an
   * unauthenticated BROWSER hitting a private preview is redirected here to sign
   * in (the session cookie is domain-shared, so the retry then works) instead of
   * a bare 401. */
  appOrigin?: string;
  /** "Made with Podway" badge on/off for a pod (cloud: control-plane loadBadgeOn). Absent (self-host,
   * tests) → no badge ever. Consulted only for a page load of a PUBLIC preview, cached 60 s per pod;
   * the script is served from `${appOrigin}/badge.js`, so it also needs appOrigin. */
  badgeFor?: (pod: { podId: string; ownerId: string }) => Promise<boolean>;
  /** Resolve a running pod's preview origin, e.g. `http://[ip]:3000`. */
  resolvePreviewOrigin?: (podId: string) => Promise<string>;
  /** Box edge mode (per-box-edge): serve previews + custom domains only — no terminals, relay or
   * sweeps. The control/auth hooks are then backed by the Fly gateway's /edge/* endpoints. */
  edge?: boolean;
  /** Verify a bridge token. Unset → locally with BETTER_AUTH_SECRET (the Fly gateway). A box edge sets
   * it to ask the Fly gateway, so no box holds the secret. */
  checkToken?: (token: string) => Promise<TokenCheck | null>;
  /** Handler for `/edge/*` on our own hosts: the Fly gateway's box-edge authority, or a box edge's
   * local endpoints (TLS ask). Unset → 404. */
  edgeEndpoints?: (req: IncomingMessage, res: import("node:http").ServerResponse) => void | Promise<void>;
  /** Box edge: take an upgrade before preview routing (the relay tunnel link). True = handled. */
  edgeUpgrade?: (req: IncomingMessage, socket: import("node:stream").Duplex, head: Buffer) => boolean;
  /** Fly gateway (per-box-edge E8): dial this pod's control link through its box edge instead of directly,
   * so the box can serve relay tunnel bytes itself. Null → direct. A failed edge dial falls back to direct. */
  controlVia?: (podId: string, agentUrl: string) => Promise<{ url: string; headers: Record<string, string> } | null>;
  /** Fly gateway: box edges the owner's relay should also link to for tunnel bytes (sent in relay-hello). */
  relayEdges?: string[];
  host?: string;
  port?: number;
  /** Idle threshold handed to the control-plane idle policy. */
  /** How often every non-terminal pod is reconciled (status + per-pod exchanges). 0 disables. */
  reconcileSweepMs?: number;
  /** How often the idle sweep runs. */
  tickMs?: number;
  /** How often the provisioner sweep runs (builds "provisioning" pods). Fast so
   * launches feel immediate. 0 disables the worker in this instance. */
  provisionIntervalMs?: number;
  /** Max time to wait for a woken pod to reach running. */
  wakeTimeoutMs?: number;
  /** Maintenance-wake dormancy threshold (ms). 0/undefined = disabled (opt-in). */
  maintenanceDormantMs?: number;
  /** Max pods to maintenance-wake per sweep (bounds cost). */
  maintenanceMaxPerSweep?: number;
  /** Running-but-idle token-refresh threshold (ms): a RUNNING pod whose agent has been idle beyond
   * this gets one trivial headless call so its rotating login refreshes before hard expiry (the
   * afisha class — the fleet never idle-sleeps, so nothing else renews it). undefined = default 7d;
   * 0 disables. */
  maintenanceRefreshIdleMs?: number;
}

/** A custom hostname serves a pod (its slug), redirects to its main name (bare domain + www), or is unknown. */
export type CustomHostRoute = string | { redirect: string } | null;

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Removing the machine of long-suspended pods (suspend-archive step 1). Null = off, which is the default and
 * always the case on self-host. `PODWAY_DROP_SUSPENDED=1` turns it on; `PODWAY_DROP_SUSPENDED_ONLY` (pod ids,
 * comma-separated) limits it to those pods. `PODWAY_DROP_SUSPENDED_DAYS` is for testing one pod without the
 * 3-day wait and counts only together with the list.
 */
export function dropSuspendedConfig(
  env: Record<string, string | undefined>,
): { minAgeMs: number; limit: number; only?: ReadonlySet<string> } | null {
  if (env.PODWAY_DROP_SUSPENDED !== "1" || env.PODWAY_EDITION === "oss") return null;
  const list = env.PODWAY_DROP_SUSPENDED_ONLY;
  // Set but empty means no pod, not every pod.
  const only = list === undefined ? undefined : new Set(list.split(",").map((s) => s.trim()).filter(Boolean));
  const days = only && env.PODWAY_DROP_SUSPENDED_DAYS ? Number(env.PODWAY_DROP_SUSPENDED_DAYS) : 3;
  return { minAgeMs: (days >= 0 ? days : 3) * DAY_MS, limit: 3, only };
}
