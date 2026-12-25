import path from "node:path";
import type { IncomingMessage } from "node:http";
import { createAuth, getSessionUserId, notifyOps, sendDunningEmail, sendEmail, type AuthEnv } from "@podway/auth";
import { verifyBridgeToken, PREVIEW_SESSION_COOKIE, BRIDGE_TOKEN_PARAM } from "@podway/auth/bridge-token";
import { PodService, DrizzlePodStore, FetchMemory, AgentMessages, AgentsChat, RelayService, SecretVault, DrizzleSecretStore, CustomDomainService, FlyCertIssuer, BillingService, DunningService, LoginReminderService, drizzleReminderDeps, StallReminderService, drizzleStallDeps, AppWatchService, AppAutoUpdateService, FleetHealthService, PodOpsAlerts, opsText, NightUpdateService, IDLE_UPDATE_DWELL_MS, DomainCertWatch, DomainUptimeWatch, type UptimeState, type NightRunOpts, PodReports, SYSTEM_SENDER, notifyDomainLive, stripeConfigured, loadBadgeOn, bundleBehind } from "@podway/control-plane";
import { RelayRegistry } from "./relay-registry.js";
import {
  IncusProvider,
  IncusApi,
  isIncusConfigured,
  loadIncusBoxes,
  type SandboxProvider,
} from "@podway/provider";
import { createAppDb, user, eq, and, or, ne, lt, isNull, isNotNull, inArray, pods, customDomains as customDomainsTable, appBundles, podBaseImages } from "@podway/db";
import tls from "node:tls";
import { credKeyFromEnv } from "@podway/shared/crypto";
import { offerRamGb } from "@podway/shared";
import { dropSuspendedConfig } from "./config.js";
import { GatewayServer } from "./server.js";
import { eventLoopWatch } from "./event-loop-watch.js";
import { incusWatchdog } from "./incus-watchdog.js";
import { edgeAuthority, edgeToken } from "./edge.js";
import { parseEdgeBoxes, syncEdgeDns } from "./edge-dns.js";

/** Production wiring: real better-auth sessions, Fly (+ optional Incus)
 * providers, Neon-backed pods. Incus joins only when PODWAY_INCUS_URL is set
 * (infra-strategy.md M1); PODWAY_DEFAULT_PROVIDER flips where NEW pods land. */
async function main(): Promise<void> {
  const auth = createAuth(process.env as AuthEnv);

  // Incus is the only provider in cloud. The Fly provider was deleted on 2026-09-04: its app and
  // registry no longer exist and no pod has ever been provider=fly since the Incus pivot.
  const providers: Record<string, SandboxProvider> = {};
  // One provider per Incus box: "incus" (box 1) plus "incus-<id>" per PODWAY_INCUS_BOXES (multi-box-us).
  // The gateway reaches every box's pod subnet over its one wg0 (a [Peer] per box in PODWAY_WG_CONF).
  const boxes = loadIncusBoxes();
  const apis = boxes.map((b) => new IncusApi(b.client));
  boxes.forEach((b, i) => (providers[b.name] = new IncusProvider(apis[i]!, b.config)));
  const defaultProviderName = process.env.PODWAY_DEFAULT_PROVIDER ?? "incus";
  const provider = providers[defaultProviderName];
  if (!provider) throw new Error(`no provider "${defaultProviderName}" — set PODWAY_INCUS_URL`);
  // createAppDb (not createNeonDb) so PODWAY_DB selects the driver — the web app
  // already did this, and the mismatch broke prod when the DB moved off Neon
  // 2026-07-27: the gateway kept using the neon-http driver against a plain
  // Postgres URL, so EVERY query failed ("NeonDbError: fetch failed") — terminal
  // WS rejected with 500 and the reconcile sweep died, while web looked fine.
  const db = createAppDb();
  // Routing lookups AND the background poller live here. The poller must be able to ask Fly about
  // certs, so unlike a pure routing lookup it gets a real issuer — falling back to the no-op without
  // FLY_API_TOKEN so a misconfigured deploy still cannot report a domain live.
  const customDomains = new CustomDomainService(
    db,
    {
      cnameTarget: process.env.PODWAY_DOMAIN_CNAME_TARGET ?? "",
      anycastIp: process.env.PODWAY_DOMAIN_ANYCAST_IP ?? "",
      anycastIp6: process.env.PODWAY_DOMAIN_ANYCAST_IP6 || undefined,
    },
    undefined,
    process.env.FLY_API_TOKEN
      ? new FlyCertIssuer(process.env.PODWAY_DOMAIN_EDGE_APP ?? "podway-gateway", process.env.FLY_API_TOKEN)
      : undefined,
  );
  const fetchMemory = new FetchMemory(db);
  const agentMessages = new AgentMessages(db);
  // The daily note also goes by email when a mail sender is set up (self-host without one: channel only).
  const agentsChat = new AgentsChat(db, { mail: (to, subject, content) => sendEmail(to, subject, content) });
  const relays = new RelayRegistry();
  const relayService = new RelayService(db);
  // Login-expiry reminders (login-expiry-reminders): pod message at 7/3/2/1 days + expiry, email from
  // 3 days, at most once per (pod, agent, expiry, threshold) via the auth_notices primary key.
  const reminderAppUrl = (process.env.BETTER_AUTH_URL || "https://podway.io").replace(/\/+$/, "");
  const loginReminders = new LoginReminderService({
    ...drizzleReminderDeps(db),
    sendPodMessage: async (podId, ownerId, body) => {
      await agentMessages.route({ id: crypto.randomUUID(), ownerId, fromPod: SYSTEM_SENDER, toPod: podId, body });
    },
    sendEmail: (to, subject, content) => sendEmail(to, subject, content),
    appUrl: reminderAppUrl,
  });
  // Platform bug reports (pod-bug-reports): stored + grouped; a NEW / reopened bug wakes the triage pod
  // (the same pod crash alerts wake). Unset → reports are still stored, nobody is woken.
  const triagePod = process.env.PODWAY_BUG_REPORT_POD ?? process.env.PODWAY_CRASH_ALERT_POD;
  if (!triagePod) console.warn("podway-gateway: no PODWAY_BUG_REPORT_POD / PODWAY_CRASH_ALERT_POD — bug reports are stored but no triage pod is woken");
  const podReports = new PodReports(db, {
    wakeTriage: async (body) => {
      if (!triagePod) return;
      const owner = (await db.select({ o: pods.ownerId }).from(pods).where(eq(pods.id, triagePod)))[0]?.o;
      if (owner) await agentMessages.route({ id: crypto.randomUUID(), ownerId: owner, fromPod: SYSTEM_SENDER, toPod: triagePod, body });
    },
  });
  const podStore = new DrizzlePodStore(db);
  // The current app bundle a pod on its new image should take (same rule as bundleStep below). An image
  // update applies it right after the recreate, so the night run's image updates end fully current too.
  const latestBundleFor = async (p: { imageDigest: string | null; bundleId?: string | null }) => {
    const base = process.env.PODWAY_BUNDLE_BASE_URL;
    if (!base || process.env.PODWAY_EDITION === "oss") return null;
    const cur = (await db.select().from(appBundles).where(eq(appBundles.status, "current")))[0];
    if (!cur) return null;
    const short = (d: string) => (d.startsWith("sha256:") ? d.slice(7, 19) : d.slice(0, 12));
    const img = p.imageDigest
      ? (await db.select({ digest: podBaseImages.digest, version: podBaseImages.version, bundleId: podBaseImages.bundleId }).from(podBaseImages))
          .find((i) => short(i.digest) === short(p.imageDigest!)) ?? null
      : null;
    const runs = p.bundleId ? (await db.select({ version: appBundles.version }).from(appBundles).where(eq(appBundles.id, p.bundleId)))[0] : undefined;
    if (!bundleBehind(p, img, cur, runs?.version)) return null;
    return { id: cur.id, baseUrl: base, coreSha256: cur.coreSha256, parts: cur.parts.map((x) => ({ name: x.name, sha256: x.sha256 })) };
  };
  const ABUSE_ALERT_SKIP = new Set(["nursing-gull-2e54"]);
  // ops-alert-noise (2026-12-02): one alert per pod per problem per 24 h, auto-fixed problems silent, each with
  // one "What to do:" line. `control` is assigned just below; the alerts only fire once it runs.
  const podAlerts = new PodOpsAlerts({ notify: (t) => notifyOps(t), once: (id, key) => control.opsAlertOnce(id, key) });
  const control: PodService = new PodService(provider, podStore, {
    latestBundleFor,
    podReports,
    // This one small machine also carries every preview and terminal: no automatic update starts while it lags.
    autoHold: eventLoopWatch(Number(process.env.PODWAY_UPDATE_MAX_LOOP_DELAY_MS ?? 200)),
    // Frozen guest (VM running, agent silent 10 min) — the 2026-09-29 "resuming…" forever. Ops alert only where
    // Podway cannot restart it itself (onPodFrozen covers the rest).
    onPodUnresponsive: (p, i) => podAlerts.unresponsive(p, i),
    // Frozen-pod recovery: a restart that worked is silent (daily digest); still frozen or not restarted → ops;
    // still frozen → one owner email a day.
    onPodFrozen: async (p, i) => {
      const podName = p.name?.trim() || p.id;
      await podAlerts.frozen(p, i);
      if (i.stage !== "still-frozen") return;
      const o = (await db.select({ email: user.email, name: user.name }).from(user).where(eq(user.id, p.ownerId)))[0];
      if (!o?.email) return;
      const heading = `${podName} stopped answering`;
      await sendEmail(o.email, heading, {
        name: o.name,
        heading,
        paragraphs: ["Your pod stopped answering. Podway restarted it. It still does not answer.", "We are looking at it."],
        button: { label: "Open the pod", url: `${reminderAppUrl}/dashboard/pods/${p.id}` },
        footer: "Podway watches your pods and restarts a pod that stops answering. You get at most one email a day about the same problem.",
      });
    },
    onPodCrashed: (p, i) => podAlerts.crashed(p, i),
    // Abuse watch (open sign-up): host-measured CPU / egress that looks like mining or spam. Alert-only.
    onPodUsageAlert: async (p, a) => {
      // Owner's own heavy pods: their traffic is expected (ogo.co.il prod pulls ~3 GB builds nightly). Owner, 2026-11-26.
      // ponytail: hard-coded ids; move to a per-pod flag if the list grows.
      if (ABUSE_ALERT_SKIP.has(p.id)) return;
      const owner = (await db.select({ email: user.email }).from(user).where(eq(user.id, p.ownerId)))[0]?.email ?? p.ownerId;
      await podAlerts.usage(p, a, owner, p.size);
    },
    // `podway secrets push` (pod-secrets): every pod-to-pod secret copy is visible to ops. Names only, never the value.
    onSecretPushed: ({ from, to, key, replaced }) =>
      notifyOps(opsText(`🔑 Secret ${key} pushed from ${from.name ?? from.id} to ${to.name ?? to.id}${replaced ? " (replaced its value)" : ""}`, "Nothing — for the record.")),
    onClaudeRenewed: (p, oldExp, newExp) =>
      loginReminders.notifyRenewed({ id: p.id, name: p.name, ownerId: p.ownerId, agentAuth: p.agentAuth, claudeLoginExpiresAt: newExp }, oldExp, newExp),
    // Stuck agent the pod could not fix itself (agent-unstick): one plain email, straight to the terminal.
    onAgentStuck: async (p, issue) => {
      const o = (await db.select({ email: user.email, name: user.name }).from(user).where(eq(user.id, p.ownerId)))[0];
      if (!o?.email) return;
      const podName = p.name?.trim() || p.id;
      const todo = issue.id.endsWith(":stalled")
        ? "Open the pod's terminal and press Esc to stop the frozen turn, then send your message again."
        : issue.id.endsWith(":menu-loop")
          ? "Open the pod's terminal and press Esc to close the menu."
          : "Open the pod's terminal and answer the screen, or press Esc to close it.";
      await sendEmail(o.email, `${issue.title} (${podName})`, {
        name: o.name,
        heading: issue.title,
        paragraphs: [issue.detail, `Podway tried to fix this on its own and could not. ${todo}`, `Pod: ${podName}.`],
        button: { label: "Open the terminal", url: `${reminderAppUrl}/pods/${p.id}` },
        footer: "Podway watches your pod's AI agent and fixes what it safely can. You get at most one email a day about the same problem.",
      });
    },
    // An update problem Podway could not fix itself (3 failed nights, or the pod left off): one plain email.
    onUpdateNeedsOwner: async (p, info) => {
      const o = (await db.select({ email: user.email, name: user.name }).from(user).where(eq(user.id, p.ownerId)))[0];
      if (!o?.email) return;
      const podName = p.name?.trim() || p.id;
      const off = info.issue === "update-left-pod-off";
      const heading = off ? `${podName} did not start after an update` : `${podName} did not update`;
      await sendEmail(o.email, heading, {
        name: o.name,
        heading,
        paragraphs: off
          ? ["An update of your pod did not finish. The pod did not start again.", "Open the pod and click Resume."]
          : [
              "Podway tried to update your pod on 3 nights. Each time, the update did not finish.",
              ...(info.oldVersion ? ["Your pod still runs the old version. It works as before."] : []),
              "To update it now, open the pod and click Update.",
            ],
        button: { label: "Open the pod", url: `${reminderAppUrl}/dashboard/pods/${p.id}` },
        footer: "Podway updates your pods at night and tries again when an update does not finish. You get at most one email a day about the same problem.",
      });
    },
    onClaudeSignedOut: (p) =>
      loginReminders.notifySignedOut({ id: p.id, name: p.name, ownerId: p.ownerId, agentAuth: p.agentAuth, claudeLoginExpiresAt: p.claudeLoginExpiresAt }),
    environmentsRoot: process.env.PODWAY_ENVIRONMENTS_ROOT ?? path.resolve("environments"),
    providers,
    defaultProviderName,
    // The HTTP exchange floor also runs from the gateway's reconcile, so a pod on an
    // older image (no control socket) still syncs.
    fetchMemory,
    // The per-pod secret vault. The gateway needs it because the RECONCILE SWEEP lives here, and
    // the sweep is what notices a pod whose /etc/podway/secrets.env was destroyed by a recreate and
    // puts it back. Without this the self-heal returned instantly and silently on every sweep, and
    // the ops pod sat with no secrets even after the fix shipped (observed 2026-09-07 — the fix was
    // deployed and correct, and simply never had a vault to restore FROM).
    secretVault: process.env.PODWAY_CRED_KEY
      ? new SecretVault(new DrizzleSecretStore(db), credKeyFromEnv())
      : undefined,
    // Owner-scoped pod↔pod messaging drains + routes on the same reconcile sweep.
    agentMessages,
    agentsChat,
    // Critical unplanned incidents (agent OOM, wedged pod, failed provision) page the
    // ops Telegram — deduped per pod+type inside the service. Runs here because the
    // reconcile (which detects them) lives in the gateway.
    onIncident: async (info) => {
      // The owner-chosen name with the slug in brackets; once per pod per incident per 24 h.
      const name = await control.nameOf(info.podId).catch(() => null);
      await podAlerts.incident({ id: info.podId, name }, info.title).catch(() => undefined);
    },
  });

  const resolveCustomHost =
    process.env.PODWAY_DOMAIN_CNAME_TARGET && process.env.PODWAY_DOMAIN_ANYCAST_IP
      ? async (hostname: string) => {
          const r = await customDomains.routeFor(hostname);
          return r ? ("redirect" in r ? r : r.podId) : null;
        }
      : undefined;
  const previewOrigin = async (podId: string) =>
    (await control.providerForPod(podId)).podAddress(podId, Number(process.env.PODWAY_PREVIEW_PORT ?? 3000));
  const badgeFor =
    process.env.PODWAY_EDITION === "oss"
      ? undefined
      : (pod: { podId: string; ownerId: string }) => loadBadgeOn(db, (o) => podStore.listByOwner(o), pod);
  // Per-box edge relay tunnel (per-box-edge E8): `PODWAY_EDGE_TUNNEL="incus-phx=10.77.0.11:8091"` → that
  // box's pods get their control link spliced through the box edge (WireGuard), and owners' relays are told
  // to link to `edge-<box>.<base>` for tunnel bytes. Unset → everything as before.
  const boxOf = async (podId: string) => (await db.select({ p: pods.provider }).from(pods).where(eq(pods.id, podId)))[0]?.p ?? "";
  const edgeTunnel: Record<string, string> = {};
  for (const part of (process.env.PODWAY_EDGE_TUNNEL ?? "").split(",")) {
    const [box, addr] = part.split("=").map((x) => x.trim());
    if (box && addr && /^[\d.]+:\d+$/.test(addr)) edgeTunnel[box] = addr;
  }
  const edgeSecret = process.env.BETTER_AUTH_SECRET;
  const edgeBase = process.env.PODWAY_PREVIEW_BASE;
  const tunnelBoxes = edgeSecret && edgeBase ? Object.keys(edgeTunnel) : [];
  const server = new GatewayServer({
    control,
    // Adapt owner-scoped FetchMemory to the hub's FetchMemorySink (M1): the hub knows
    // only podId, so resolve the owner here for attribution, and broadcast the TRUSTED
    // global baseline (owner "") — a pod's own-owner verdicts ride the reconcile push.
    fetchMemory: {
      record: async (podId, domain, rung, outcome) => {
        const owner = await control.ownerOf(podId).catch(() => null);
        if (owner != null) await fetchMemory.record(owner, domain, rung as never, outcome as never);
      },
      fleetPlan: () => fetchMemory.fleetPlan(""),
    },
    relays,
    relayAuthority: relayService,
    // Public wss:// this gateway is reachable at, for the pod→owner pairing command.
    // Derived from the preview base if unset (gateway.<root>), so a standard deploy
    // needs no extra config; PODWAY_RELAY_CONNECT_URL overrides.
    relayConnectUrl: relayConnectUrl(),
    authenticate: async (req: IncomingMessage, expect) => {
      // Cross-domain bridge (domain split, docs/plans/domain-split-podway-io.md): the app on
      // podway.io mints a short-lived HMAC token; we verify it here with the SAME BETTER_AUTH_SECRET,
      // so a terminal/preview on podway.site no longer needs to read the app's login cookie. Two
      // carriers: the terminal WS `?t=`/Bearer, and the host-only `pw_preview` cookie set by the
      // preview handshake. Both are pod- + purpose-scoped, so we check they match this request.
      const now = Date.now();
      const secret = process.env.BETTER_AUTH_SECRET ?? "";
      for (const t of [bridgeTokenFromRequest(req), previewCookieToken(req)]) {
        if (!t) continue;
        const v = verifyBridgeToken(t, { now, secret });
        if (
          v &&
          (!expect?.podId || v.podId === expect.podId) &&
          (!expect?.purpose || v.purpose === expect.purpose)
        ) {
          return v.userId;
        }
        // A present-but-invalid token falls through (transition-safe): a stale token must not lock
        // out a still-valid shared cookie while both auth paths coexist.
      }
      // Legacy shared cookie (pre-split; works only while COOKIE_DOMAIN still spans app+gateway).
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) {
        if (typeof v === "string") headers.set(k, v);
        else if (Array.isArray(v)) headers.set(k, v.join(", "));
      }
      return getSessionUserId(auth, headers);
    },
    // Route by each pod's recorded provider, so a terminal/preview to a pod on
    // ANY backend resolves to the right address (Fly 6PN or Incus-over-WG).
    resolveAgentUrl: async (podId) => {
      const endpoint = await (await control.providerForPod(podId)).endpoint(podId);
      return endpoint.replace(/^http/, "ws");
    },
    controlVia: tunnelBoxes.length
      ? async (podId, agentUrl) => {
          const box = await boxOf(podId);
          if (!tunnelBoxes.includes(box)) return null;
          const owner = await control.ownerOf(podId);
          if (!owner) return null;
          const name = await control.nameOf(podId).catch(() => null);
          const q = new URLSearchParams({ pod: podId, owner, agent: agentUrl, ...(name ? { name } : {}) });
          return { url: `ws://${edgeTunnel[box]}/edge/control?${q}`, headers: { authorization: `Bearer ${edgeToken(edgeSecret!, box)}` } };
        }
      : undefined,
    relayEdges: tunnelBoxes.map((b) => `wss://edge-${b}.${edgeBase}/relay-tunnel`),
    // Preview URLs: served on `<slug>.<PODWAY_PREVIEW_BASE>` when configured.
    previewBase: process.env.PODWAY_PREVIEW_BASE || undefined,
    // Custom domains (cloud only). Left UNSET unless the edge is provisioned, so an unconfigured
    // deploy — and self-host, which has no custom domains — never does the lookup at all.
    resolveCustomHost,
    previewPort: Number(process.env.PODWAY_PREVIEW_PORT ?? 3000),
    resolvePreviewOrigin: previewOrigin,
    // Box edges (per-box-edge) ask here, over WireGuard, how to serve a host and whether a token is good.
    // Inert until a box presents its derived token; answers only about that box's own pods.
    edgeEndpoints:
      process.env.PODWAY_PREVIEW_BASE && process.env.BETTER_AUTH_SECRET
        ? edgeAuthority({
            secret: process.env.BETTER_AUTH_SECRET,
            previewBase: process.env.PODWAY_PREVIEW_BASE,
            lookup: (slug) => control.lookupForPreview(slug),
            customHost: resolveCustomHost,
            boxOf,
            relayOwner: (token) => relayService.validateReconnectToken(token),
            status: async (ownerId, podId) => (await control.podStatus(ownerId, podId)).status,
            origin: previewOrigin,
            badge: badgeFor,
          })
        : undefined,
    host: process.env.PODWAY_GATEWAY_HOST ?? "::",
    port: Number(process.env.PODWAY_GATEWAY_PORT ?? 8090),
    // Where to send a signed-out browser that hit a private preview. Explicit
    // PODWAY_APP_ORIGIN, else the first trusted origin, else derived from the
    // preview base (preview.podway.cloud → https://podway.cloud).
    appOrigin: appOrigin(),
    // "Made with Podway" badge on public pod sites — cloud only (self-host has no Podway plan).
    badgeFor,
    // The one timed reconcile pass (GatewayServer.sweepReconcile). Set PODWAY_RECONCILE_SWEEP_MS=0 to disable.
    reconcileSweepMs: Number(process.env.PODWAY_RECONCILE_SWEEP_MS ?? 90_000),
    // Maintenance wake is opt-in: set PODWAY_MAINTENANCE_DORMANT_DAYS to enable
    // (keeps dormant pods' logins alive; costs a short wake per dormant pod).
    maintenanceDormantMs: process.env.PODWAY_MAINTENANCE_DORMANT_DAYS
      ? Number(process.env.PODWAY_MAINTENANCE_DORMANT_DAYS) * 24 * 60 * 60 * 1000
      : undefined,
  });

  // Suspend-archive step 1: remove the machine of a long-suspended pod, keep its home volume. OFF unless
  // PODWAY_DROP_SUSPENDED=1 (config.ts). One pod at a time, a few per run.
  const drop = dropSuspendedConfig(process.env);
  if (drop) {
    let dropping = false;
    setInterval(() => {
      if (dropping) return;
      dropping = true;
      void control
        .dropSuspendedMachines(drop)
        .catch((e) => console.error("[drop-suspended] failed:", e instanceof Error ? e.message : e))
        .finally(() => (dropping = false));
    }, 10 * 60_000).unref();
  }

  const { host, port } = await server.listen();
  console.log(`podway-gateway listening on ${host}:${port}`);
  // Per-box edge DNS: `<slug>.<preview base>` → the box, for pods on boxes in PODWAY_EDGE_BOXES (the
  // per-box cut-over flag). Runs whenever the zone + token are set, so taking a box OUT of the list
  // deletes its records on the next pass and its pods fall back to the Fly wildcard (TTL 60 s).
  const edgeZone = process.env.PODWAY_EDGE_DNS_ZONE_ID;
  const edgeDnsToken = process.env.PODWAY_EDGE_DNS_TOKEN;
  if (edgeZone && edgeDnsToken && process.env.PODWAY_PREVIEW_BASE) {
    let syncing = false;
    const sync = () => {
      if (syncing) return;
      syncing = true;
      void syncEdgeDns({
        zoneId: edgeZone,
        token: edgeDnsToken,
        base: process.env.PODWAY_PREVIEW_BASE!,
        boxes: parseEdgeBoxes(process.env.PODWAY_EDGE_BOXES),
        budget: Number(process.env.PODWAY_EDGE_DNS_BUDGET) || undefined,
        // Each relay-tunnel box's own name (edge-<box>) first, through the same cert gate as pod names; then the
        // pods that run. A suspended pod needs no record: Fly answers for it, and its record is back a pass after it wakes.
        pods: async () => [
          ...tunnelBoxes.map((b) => ({ id: `edge-${b}`, provider: b })),
          ...(await db.select({ id: pods.id, provider: pods.provider }).from(pods).where(inArray(pods.status, ["running", "waking", "provisioning"])).orderBy(pods.createdAt)),
        ],
      })
        .then((r) => (r.created.length || r.updated.length || r.deleted.length || r.gated.length || r.overBudget) && console.log("edge_dns_sync", JSON.stringify(r)))
        .catch((e) => console.error("edge_dns_sync_failed", e))
        .finally(() => (syncing = false));
    };
    sync();
    setInterval(sync, Number(process.env.PODWAY_EDGE_DNS_SYNC_MS ?? 60_000)).unref();
  }

  // Custom-domain poller. Without it a domain only advances while the owner is LOOKING at it (the
  // wizard poll / re-check button), so closing the tab while Let's Encrypt is still issuing (~6 min
  // on the live test) leaves it on "Verifying" forever. Runs only where the edge is configured, and
  // only in the gateway — the process guaranteed up whether or not a dashboard is open.
  const domainPollMs = Number(process.env.PODWAY_DOMAIN_POLL_MS ?? 60_000);
  if (domainPollMs > 0 && process.env.PODWAY_DOMAIN_CNAME_TARGET && process.env.PODWAY_DOMAIN_ANYCAST_IP) {
    let polling = false;
    setInterval(() => {
      if (polling) return;             // skip, never stack a slow sweep behind itself
      polling = true;
      void (async () => {
        try {
          const r = await customDomains.pollPending();
          if (r.nowActive.length) console.log(`custom_domain_active ${r.nowActive.join(",")}`);
          // Went live in THIS pass (never repeats): email the owner + tell the pod's agent. Best-effort.
          for (const d of r.activated) {
            await notifyDomainLive(d, {
              owner: async (ownerId) => (await db.select({ name: user.name, email: user.email }).from(user).where(eq(user.id, ownerId)))[0] ?? null,
              podName: async (podId) => (await db.select({ name: pods.name }).from(pods).where(eq(pods.id, podId)))[0]?.name ?? null,
              sendEmail: (to, subject, content) => sendEmail(to, subject, content),
              sendPodMessage: async (podId, ownerId, body) => {
                await agentMessages.route({ id: crypto.randomUUID(), ownerId, fromPod: SYSTEM_SENDER, toPod: podId, body });
              },
              appUrl: reminderAppUrl,
            }).catch((e) => console.error("custom_domain_live_notify_failed", d.hostname, e));
          }
        } catch (e) {
          console.error("custom_domain_poll_failed", e);
        } finally {
          polling = false;
        }
      })();
    }, domainPollMs).unref();
    console.log(`podway-gateway custom-domain poll every ${domainPollMs}ms`);
  }

  // Daily WARNINGS digest (§7), at 08:00 UTC (ops-alert-noise): criticals page immediately (onIncident above);
  // warnings and the problems Podway fixed by itself (frozen → restarted, crashed → started) batch into one
  // summary of the last 24 h. A gateway restart re-arms the timer for the next 08:00, so it never doubles.
  const digestMs = Number(process.env.PODWAY_WARN_DIGEST_MS ?? 24 * 60 * 60_000);
  if (digestMs > 0) {
    const sendDigest = async () => {
      try {
        const text = await control.buildWarnDigest(Date.now() - digestMs);
        if (text) await notifyOps(text);
      } catch (e) {
        console.error("warn_digest_failed", e);
      }
    };
    const next8 = new Date();
    next8.setUTCHours(8, 0, 0, 0);
    if (next8.getTime() <= Date.now()) next8.setUTCDate(next8.getUTCDate() + 1);
    setTimeout(() => {
      void sendDigest();
      setInterval(() => void sendDigest(), digestMs).unref();
    }, next8.getTime() - Date.now()).unref();
    console.log(`podway-gateway warn digest daily at 08:00 UTC (next ${next8.toISOString()})`);
  }

  // Non-payment safety net (cloud only): a daily sweep opens/advances each delinquent account's
  // 7-day grace clock, emails the user daily, and suspends ONLY that account's pods once grace
  // elapses. Gated on stripeConfigured() so it never runs in dev/test or self-host (no Stripe).
  // HOURLY, and once shortly after start. It used to run only after 24 h of UPTIME, and the gateway
  // is redeployed more often than that, so it had never run until 2026-09-29. The sweep is idempotent
  // per grace day (lastNotifiedDay) and suspends once, so running it often changes nothing else.
  const dunningMs = Number(process.env.PODWAY_DUNNING_SWEEP_MS ?? 60 * 60_000);
  if (stripeConfigured() && dunningMs > 0) {
    const billing = new BillingService(db);
    const appUrl = (process.env.BETTER_AUTH_URL || "https://podway.io").replace(/\/+$/, "");
    const dunning = new DunningService(db, billing, control, {
      sendEmail: async ({ ownerId, daysLeft, amountDueCents, suspended }) => {
        const rows = await db.select().from(user).where(eq(user.id, ownerId));
        const u = rows[0];
        if (!u?.email) return;
        const hasCard = (await billing.getAccount(ownerId).catch(() => null))?.hasCard ?? false;
        await sendDunningEmail(
          { name: u.name, email: u.email },
          { daysLeft, amountDueCents, suspended, hasCard },
          { billingUrl: `${appUrl}/dashboard/billing` },
        );
      },
    });
    // Free-pod offers ride the same daily sweep: an offer's free pod idle 60 days is suspended (the
    // owner resumes it on request). Only that one free pod; paid pods are never touched.
    const runOfferIdle = async () => {
      const holders = await db.select({ id: user.id, offer: user.freeOffer }).from(user).where(isNotNull(user.freeOffer));
      for (const { id, offer } of holders) {
        const podId = await control.suspendIdleFreePod(id, offerRamGb(offer)).catch((e) => (console.error("free_pod_idle_failed", e), null));
        if (podId) console.log("free_pod_idle_suspended", JSON.stringify({ ownerId: id, podId }));
      }
    };
    const runDunning = () =>
      void dunning
        .sweep()
        .then((r) => console.log("dunning_sweep", JSON.stringify(r)))
        .then(runOfferIdle)
        .catch((e) => console.error("dunning_sweep_failed", e));
    setTimeout(runDunning, 60_000).unref();
    setInterval(runDunning, dunningMs).unref();
    console.log(`podway-gateway dunning sweep every ${dunningMs}ms`);
  }

  // App watch (owner, 2026-10-12): Podway checks every running app pod; 2 failed checks in a row →
  // safe restart, one email to the owner, and the agent is woken to find the cause. See app-watch.ts.
  const appWatchMs = Number(process.env.PODWAY_APP_WATCH_MS ?? 5 * 60_000);
  let appWatch: AppWatchService | null = null;
  let appAutoUpdate: AppAutoUpdateService | null = null;
  if (appWatchMs > 0) {
    appWatch = new AppWatchService({
      // A pod mid automatic-update is skipped: a restart would fight the upgrade's own health check.
      listPods: async () => {
        const ps = (await control.listWatchedAppPods()).filter((p) => !appAutoUpdate?.upgrading.has(p.id));
        if (!ps.length) return [];
        // What the last gateway persisted (open incident, last disk warning) — a deploy never repeats it.
        const saved = new Map(
          (
            await db
              .select({ id: pods.id, downSince: pods.appDownSince, diskWarnedAt: pods.appDiskWarnedAt, authedAt: pods.authedAt })
              .from(pods)
              .where(inArray(pods.id, ps.map((p) => p.id)))
          ).map((r) => [r.id, r]),
        );
        return ps.map((p) => ({ ...p, downSince: saved.get(p.id)?.downSince ?? null, diskWarnedAt: saved.get(p.id)?.diskWarnedAt ?? null, agentSignedIn: !!saved.get(p.id)?.authedAt }));
      },
      markDown: async (id, since) => void (await db.update(pods).set({ appDownSince: since }).where(eq(pods.id, id))),
      // Claim today's disk warning atomically: only one writer wins per 24 h (two overlapping machines).
      claimDiskWarn: async (id, at) =>
        (
          await db
            .update(pods)
            .set({ appDiskWarnedAt: at })
            .where(and(eq(pods.id, id), or(isNull(pods.appDiskWarnedAt), lt(pods.appDiskWarnedAt, new Date(at.getTime() - 86_400_000)))))
            .returning({ id: pods.id })
        ).length > 0,
      check: (id) => control.appHealth(id),
      restart: (id) => control.restartApp(id),
      sendPodMessage: async (podId, ownerId, body) => {
        await agentMessages.route({ id: crypto.randomUUID(), ownerId, fromPod: SYSTEM_SENDER, toPod: podId, body });
      },
      owner: async (ownerId) => (await db.select({ name: user.name, email: user.email }).from(user).where(eq(user.id, ownerId)))[0] ?? null,
      sendEmail: (to, subject, content) => sendEmail(to, subject, content),
      appUrl: reminderAppUrl,
    });
    let watching = false;
    setInterval(() => {
      if (watching) return; // a slow sweep (restart + settle) never stacks
      watching = true;
      void appWatch!
        .sweep()
        .then((r) => r.restarted.length && console.log("app_watch_restarted", JSON.stringify(r)))
        .catch((e) => console.error("app_watch_sweep_failed", e))
        .finally(() => (watching = false));
    }, appWatchMs).unref();
    console.log(`podway-gateway app watch every ${appWatchMs}ms`);
  }

  // Automatic app updates (owner, 2026-11-15): once a week, 01:00–02:00 in the owner's timezone, Podway
  // runs the app engine's check-upgrade and applies only a SAFE version (snapshot + auto-rollback); one
  // email per action. See app-auto-update.ts. PODWAY_APP_AUTO_UPDATE_MS=0 turns it off.
  const appAutoUpdateMs = Number(process.env.PODWAY_APP_AUTO_UPDATE_MS ?? 15 * 60_000);
  if (appAutoUpdateMs > 0) {
    const auto = new AppAutoUpdateService({
      listPods: async () => {
        const ps = await control.listAutoUpdateAppPods();
        if (!ps.length) return [];
        const tz = new Map(
          (await db.select({ id: user.id, tz: user.nightUpdateTz }).from(user)).map((u) => [u.id, u.tz ?? "UTC"]),
        );
        return ps.map((p) => ({ ...p, tz: tz.get(p.ownerId) ?? "UTC" }));
      },
      appDown: async (id) => {
        if (appWatch?.isDown(id)) return true;
        const h = await control.appHealth(id);
        return h.down !== null || !!h.settingUp;
      },
      markChecked: (id, at) => control.markAppUpdateChecked(id, at),
      checkUpgrade: async (id) => (await control.appAdmin(id, ["check-upgrade"])).stdout,
      // Pull + health wait + a possible rollback: give it 30 minutes before we stop waiting.
      safeUpgrade: async (id, image) => (await control.appAdmin(id, ["safe-upgrade", image, "weekly automatic update"], 30 * 60)).exitCode,
      recordEvent: (pod, meta) => control.recordAppAutoUpdate(pod, meta),
      failedVersions: (podId) => control.failedAppVersions(podId),
      sendPodMessage: async (podId, ownerId, body) => {
        await agentMessages.route({ id: crypto.randomUUID(), ownerId, fromPod: SYSTEM_SENDER, toPod: podId, body });
      },
      notifyOps: (text) => notifyOps(text),
      owner: async (ownerId) => (await db.select({ name: user.name, email: user.email }).from(user).where(eq(user.id, ownerId)))[0] ?? null,
      sendEmail: (to, subject, content) => sendEmail(to, subject, content),
      appUrl: reminderAppUrl,
    });
    appAutoUpdate = auto;
    let autoUpdating = false;
    setInterval(() => {
      if (autoUpdating) return; // an upgrade can take minutes; never stack sweeps
      autoUpdating = true;
      void auto
        .sweep()
        .then((r) => r.length && console.log("app_auto_update", JSON.stringify(r)))
        .catch((e) => console.error("app_auto_update_sweep_failed", e))
        .finally(() => (autoUpdating = false));
    }, appAutoUpdateMs).unref();
    console.log(`podway-gateway app auto-update every ${appAutoUpdateMs}ms`);
  }

  // Fleet health alerts (owner, 2026-10-13): every running pod's /healthz every 15 min → ops Telegram
  // once per new problem, once when it clears (fleet-health.ts). notifyOps is a no-op unless TELEGRAM_OPS_*
  // is set, so self-host stays silent unless configured.
  const fleetHealthMs = Number(process.env.PODWAY_FLEET_HEALTH_MS ?? 15 * 60_000);
  if (fleetHealthMs > 0 && process.env.TELEGRAM_OPS_BOT_TOKEN && process.env.TELEGRAM_OPS_CHAT_ID) {
    const fleetHealth = new FleetHealthService({
      listPods: () => control.fleetHealthSnapshot(),
      notify: (text) => notifyOps(text),
      once: (id, problem) => control.opsAlertOnce(id, `health:${problem}`),
    });
    let sweepingHealth = false;
    setInterval(() => {
      if (sweepingHealth) return;
      sweepingHealth = true;
      void fleetHealth
        .sweep()
        .then((r) => r.alerts && console.log("fleet_health_alerts", JSON.stringify(r)))
        .catch((e) => console.error("fleet_health_sweep_failed", e))
        .finally(() => (sweepingHealth = false));
    }, fleetHealthMs).unref();
    console.log(`podway-gateway fleet health every ${fleetHealthMs}ms`);
  }

  // Custom-domain certificates (owner, 2026-10-12): a real TLS handshake per active domain, daily; under
  // 14 days left means Fly's auto-renewal failed — email the owner (domain-cert-watch.ts).
  const certWatchMs = Number(process.env.PODWAY_DOMAIN_CERT_WATCH_MS ?? 24 * 60 * 60_000);
  if (certWatchMs > 0) {
    const certWatch = new DomainCertWatch({
      listActive: () =>
        db.select({ id: customDomainsTable.id, hostname: customDomainsTable.hostname, podId: customDomainsTable.podId, ownerId: customDomainsTable.ownerId, warnedAt: customDomainsTable.certWarnedAt })
          .from(customDomainsTable).where(eq(customDomainsTable.status, "active")),
      // Claim today's warning atomically (once a day per domain, across deploys and overlapping machines).
      claimWarn: async (id, at) =>
        (
          await db
            .update(customDomainsTable)
            .set({ certWarnedAt: at })
            .where(and(eq(customDomainsTable.id, id), or(isNull(customDomainsTable.certWarnedAt), lt(customDomainsTable.certWarnedAt, new Date(at.getTime() - 86_400_000)))))
            .returning({ id: customDomainsTable.id })
        ).length > 0,
      clearWarn: async (id) => void (await db.update(customDomainsTable).set({ certWarnedAt: null }).where(eq(customDomainsTable.id, id))),
      probe: (hostname) =>
        new Promise((resolve) => {
          const sock = tls.connect({ host: hostname, port: 443, servername: hostname, timeout: 15_000 }, () => {
            const cert = sock.getPeerCertificate();
            const ok = sock.authorized;
            sock.end();
            resolve(ok && cert?.valid_to ? { validTo: new Date(cert.valid_to) } : { error: String(sock.authorizationError ?? "no certificate") });
          });
          sock.on("error", (e) => resolve({ error: e.message }));
          sock.on("timeout", () => (sock.destroy(), resolve({ error: "no answer on port 443" })));
        }),
      owner: async (ownerId) => (await db.select({ name: user.name, email: user.email }).from(user).where(eq(user.id, ownerId)))[0] ?? null,
      sendEmail: (to, subject, content) => sendEmail(to, subject, content),
      appUrl: reminderAppUrl,
    });
    const runCertWatch = () =>
      void certWatch.sweep()
        .then((r) => r.warned.length && console.log("domain_cert_warned", JSON.stringify(r)))
        .catch((e) => console.error("domain_cert_watch_failed", e));
    setTimeout(runCertWatch, 5 * 60_000).unref();
    setInterval(runCertWatch, certWatchMs).unref();
    console.log(`podway-gateway domain cert watch every ${certWatchMs}ms`);
  }

  // Custom-domain uptime (owner, 2026-12-03): every live main domain is opened from outside every 5 min —
  // 2 bad checks (no answer in 10 s, an error status, or > 5 s) → one owner email a day; many sites failing in
  // the same round → one ops alert and no owner email (domain-uptime.ts). Cloud only: self-host has no
  // custom domains. PODWAY_DOMAIN_UPTIME_MS=0 turns it off.
  const uptimeMs = Number(process.env.PODWAY_DOMAIN_UPTIME_MS ?? 5 * 60_000);
  if (uptimeMs > 0 && process.env.PODWAY_EDITION !== "oss") {
    const uptime = new DomainUptimeWatch({
      listDomains: async () =>
        (
          await db
            .select({
              id: customDomainsTable.id,
              hostname: customDomainsTable.hostname,
              podId: customDomainsTable.podId,
              podName: pods.name,
              ownerId: customDomainsTable.ownerId,
              path: customDomainsTable.uptimePath,
              expectStatus: customDomainsTable.uptimeExpectStatus,
              state: customDomainsTable.uptime,
            })
            .from(customDomainsTable)
            .innerJoin(pods, eq(pods.id, customDomainsTable.podId))
            // A suspended pod is down on purpose: not an incident.
            .where(and(eq(customDomainsTable.status, "active"), isNull(customDomainsTable.redirectTo), eq(pods.status, "running")))
        ).map((r) => ({ ...r, state: r.state as UptimeState | null })),
      // GET with a 10 s budget for the WHOLE answer (headers + body): a site crawling at 2.5 KB/s is down.
      // Redirects are not followed (a 3xx is healthy). The body is read and dropped, never kept.
      probe: async (url) => {
        const t0 = performance.now();
        try {
          const res = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(10_000), headers: { "user-agent": "Podway-Uptime/1.0 (+https://podway.io)" } });
          if (res.body) for await (const _ of res.body) void _;
          return { status: res.status, ms: performance.now() - t0, error: null };
        } catch (e) {
          const name = (e as Error)?.name;
          const cause = (e as { cause?: { code?: string } })?.cause?.code;
          return { status: null, ms: performance.now() - t0, error: name === "TimeoutError" || name === "AbortError" ? "timeout" : (cause ?? (e as Error)?.message ?? "error") };
        }
      },
      save: async (id, state) => void (await db.update(customDomainsTable).set({ uptime: state }).where(eq(customDomainsTable.id, id))),
      event: (podId, type, meta) => control.uptimeEvent(podId, type, meta),
      owner: async (ownerId) =>
        (await db.select({ name: user.name, email: user.email, tz: user.nightUpdateTz }).from(user).where(eq(user.id, ownerId)))[0] ?? null,
      sendEmail: (to, subject, content) => sendEmail(to, subject, content),
      notifyOps: (text) => notifyOps(text),
      appUrl: reminderAppUrl,
      concurrency: 4,
    });
    setInterval(() => {
      // sweep() returns null while the previous round still runs: rounds never stack.
      void uptime
        .sweep()
        .then((r) => r && (r.opened.length || r.closed.length || r.platform) && console.log("domain_uptime", JSON.stringify(r)))
        .catch((e) => console.error("domain_uptime_failed", e));
    }, uptimeMs).unref();
    console.log(`podway-gateway domain uptime every ${uptimeMs}ms`);
  }

  // Night auto-update (owner, 2026-10-13; ON by default 2026-10-15): every account not switched off gets the idle bulk
  // update once a night, 03:00–05:00 their time, and one summary email. Cloud only; see night-update.ts.
  const nightMs = Number(process.env.PODWAY_NIGHT_UPDATE_SWEEP_MS ?? 15 * 60_000);
  // "Update when ready" for busy pods (#487) — off by default since 2026-10-20 (see askReady below).
  const updateWhenReady = process.env.PODWAY_UPDATE_WHEN_READY === "1";
  // Try the night run on named pods alone (comma-separated pod ids): no other pod or account is touched, and
  // the update-when-idle / when-ready sweeps stay off. Empty = everyone.
  const nightOnly = new Set((process.env.PODWAY_NIGHT_UPDATE_ONLY ?? "").split(",").map((s) => s.trim()).filter(Boolean));
  const only = nightOnly.size ? nightOnly : undefined;
  const nightPin = process.env.PODWAY_INCUS_IMAGE_DIGEST ?? null;
  const nightImage = process.env.PODWAY_BASE_IMAGE;
  // App bundles (fast-ship-loop D4): after the image step, the current bundle goes to idle pods whose IMAGE
  // is current, under the same rules. Off until the box serves the archives (PODWAY_BUNDLE_BASE_URL).
  const bundleBase = process.env.PODWAY_BUNDLE_BASE_URL;
  // Its own switch, OFF unless PODWAY_BUNDLE_AUTO_APPLY=1 (2026-11-03): the base URL only says WHERE pods
  // fetch bundles; whether the night run pushes the current bundle to every idle pod is a separate call.
  const bundleAutoApply = process.env.PODWAY_BUNDLE_AUTO_APPLY === "1";
  const shortDigest = (d: string) => (d.startsWith("sha256:") ? d.slice(7, 19) : d.slice(0, 12));
  // The current bundle and who is behind it, or null when the box serves no bundles.
  const bundleTarget = async () => {
    if (!bundleBase) return null;
    const cur = (await db.select().from(appBundles).where(eq(appBundles.status, "current")))[0];
    if (!cur) return null;
    const imgs = await db
      .select({ digest: podBaseImages.digest, version: podBaseImages.version, bundleId: podBaseImages.bundleId })
      .from(podBaseImages);
    const byDigest = new Map(imgs.map((i) => [shortDigest(i.digest), i]));
    const bundleVersions = new Map((await db.select({ id: appBundles.id, version: appBundles.version }).from(appBundles)).map((b) => [b.id, b.version]));
    return {
      delivery: { id: cur.id, baseUrl: bundleBase, coreSha256: cur.coreSha256, parts: cur.parts.map((p) => ({ name: p.name, sha256: p.sha256 })) },
      behind: (p: { imageDigest: string | null; bundleId?: string | null }) =>
        bundleBehind(p, p.imageDigest ? (byDigest.get(shortDigest(p.imageDigest)) ?? null) : null, cur, p.bundleId ? bundleVersions.get(p.bundleId) : null),
    };
  };
  const bundleStep = async (ownerId: string, run: NightRunOpts): Promise<string[]> => {
    const t = bundleAutoApply ? await bundleTarget() : null;
    return t ? control.applyBundleToIdlePods(ownerId, nightPin, IDLE_UPDATE_DWELL_MS, t.delivery, t.behind, undefined, run) : [];
  };
  if (nightMs > 0 && nightPin && nightImage && process.env.PODWAY_EDITION !== "oss") {
    const night = new NightUpdateService({
      listOwners: async () =>
        (
          await db
            .select({ id: user.id, tz: user.nightUpdateTz, name: user.name, email: user.email, ranOn: user.nightUpdateRanOn })
            .from(user)
            .where(
              and(
                eq(user.nightUpdateOff, false),
                only ? inArray(user.id, db.select({ id: pods.ownerId }).from(pods).where(inArray(pods.id, [...only]))) : undefined,
              ),
            )
        ).map((o) => ({ ...o, tz: o.tz ?? "UTC" })), // tz not learned yet → UTC
      // Claim tonight atomically: only one writer flips the date, so a deploy (or two overlapping
      // machines) never runs the owner twice.
      markRan: async (ownerId, date) =>
        (
          await db
            .update(user)
            .set({ nightUpdateRanOn: date })
            .where(and(eq(user.id, ownerId), or(isNull(user.nightUpdateRanOn), ne(user.nightUpdateRanOn, date))))
            .returning({ id: user.id })
        ).length > 0,
      behindPods: async (ownerId) => {
        const behind = (await control.podsBehind(ownerId, nightPin)).filter((p) => !only || only.has(p.id));
        if (!behind.length) return []; // nothing behind: do not probe this owner's pods
        const held = await control.updateHolds(ownerId); // a running job holds the update (update-hold)
        return behind.map((p) => ({ ...p, hold: held.get(p.id)?.reason ?? null }));
      },
      updateIdle: async (ownerId, night) => {
        const run = { ...night, only };
        const image = await control.updateIdlePods(ownerId, nightPin, IDLE_UPDATE_DWELL_MS, nightImage, undefined, run);
        // Not awaited (it ends when its last switch ends): it reads the same owner's cached signals.
        const bundles = bundleStep(ownerId, run).catch((e) => {
          console.error("bundle_auto_apply_failed", e);
          return [] as string[];
        });
        return { ...image, done: Promise.all([image.done, bundles]).then((r) => r.flat()) };
      },
      // Busy pods: ask their agent to get ready (once per image); the sweep below updates them later.
      // OFF unless PODWAY_UPDATE_WHEN_READY=1 (owner, 2026-10-20): an agent said "ready" while a nightly
      // crawl ran inside its service, and the update killed the crawl two nights running.
      askReady: updateWhenReady && !only ? (ownerId, skip) => control.askBusyPodsToGetReady(ownerId, nightPin, skip) : undefined,
      readyUpdatedSince: (ownerId, sinceMs) => control.readyUpdatesSince(ownerId, sinceMs),
      sendEmail: (to, subject, content) => sendEmail(to, subject, content),
      appUrl: reminderAppUrl,
    });
    setInterval(() => {
      void night
        .sweep()
        .then((r) => r.length && console.log("night_update_ran", JSON.stringify(r)))
        .catch((e) => console.error("night_update_sweep_failed", e));
    }, nightMs).unref();
    console.log(`podway-gateway night auto-update sweep every ${nightMs}ms`);
    // Update when idle (owner, 2026-11-12): pods the owner's bulk "Update idle pods" skipped as busy update as
    // soon as they are idle — any time of day, same rules and handoff. Only owners with a marked pod are read.
    const whenIdleMs = Number(process.env.PODWAY_UPDATE_WHEN_IDLE_SWEEP_MS ?? 2 * 60_000);
    if (whenIdleMs > 0 && !only)
      setInterval(() => {
        void (async () => {
          const owners = await db.selectDistinct({ id: pods.ownerId }).from(pods).where(isNotNull(pods.updateWhenIdleSince));
          if (!owners.length) return;
          const bundle = (await bundleTarget().catch(() => null)) ?? undefined;
          for (const o of owners) {
            const started = await control
              .updatePendingWhenIdle(o.id, nightPin, IDLE_UPDATE_DWELL_MS, nightImage, bundle)
              .catch((e) => (console.error("update_when_idle_failed", e), [] as string[]));
            if (started.length) console.log("update_when_idle", JSON.stringify({ owner: o.id, started }));
          }
        })().catch((e) => console.error("update_when_idle_sweep_failed", e));
      }, whenIdleMs).unref();
    // All day: update the pods whose agent said it is ready (asked by the night run). Same owners,
    // same image; the agent picked its own safe point, so the time of day does not matter.
    if (updateWhenReady && !only) setInterval(() => {
      void (async () => {
        const owners = await db.select({ id: user.id }).from(user).where(eq(user.nightUpdateOff, false));
        for (const o of owners) {
          const started = await control.updateReadyPods(o.id, nightPin, nightImage).catch(() => [] as string[]);
          if (started.length) console.log("update_when_ready", JSON.stringify({ owner: o.id, started }));
        }
      })().catch((e) => console.error("update_when_ready_sweep_failed", e));
    }, nightMs).unref();
  }

  const reminderMs = Number(process.env.PODWAY_LOGIN_REMINDER_SWEEP_MS ?? 60 * 60_000);
  if (reminderMs > 0) {
    setInterval(() => {
      void loginReminders.sweep().catch((e) => console.error("login_reminder_sweep_failed", e));
    }, reminderMs).unref();
    console.log(`podway-gateway login-reminder sweep every ${reminderMs}ms`);
  }

  // Activation funnel: ONE "your pod is ready for you" email ~24 h after sign-up to an owner who stalled
  // (no agent signed in, no app opened). Cloud only; at most once per user (user.stall_reminder_at).
  const stallMs = Number(process.env.PODWAY_STALL_REMINDER_SWEEP_MS ?? 60 * 60_000);
  if (stallMs > 0 && process.env.PODWAY_EDITION !== "oss") {
    const stallReminders = new StallReminderService({
      ...drizzleStallDeps(db),
      sendEmail: (to, subject, content) => sendEmail(to, subject, content),
      appUrl: reminderAppUrl,
    });
    setInterval(() => {
      void stallReminders
        .sweep()
        .then((sent) => sent.length && console.log("stall_reminder_sent", JSON.stringify({ users: sent.length })))
        .catch((e) => console.error("stall_reminder_sweep_failed", e));
    }, stallMs).unref();
  }

  // Incus watchdog (incident 2026-12-11, incus-watchdog.ts): probe every minute; a gateway that reached Incus
  // and then lost it for 5 checks alerts ops and exits so Fly restarts it. PODWAY_INCUS_WATCHDOG_MS=0 turns it off.
  const watchdogMs = Number(process.env.PODWAY_INCUS_WATCHDOG_MS ?? 60_000);
  // One watchdog per box (multi-box-us D7): box 1 restarts the gateway as above; any other box only alerts — a
  // Phoenix outage must never restart the gateway that serves every Germany pod.
  if (watchdogMs > 0) {
    apis.forEach((api, i) => {
      const box = boxes[i]!.name;
      const tick = incusWatchdog({
        probe: () => api.serverConfig(10_000),
        reset: () => api.resetConnections(),
        alert: (text) => notifyOps(text),
        exit: () => process.exit(1),
        alertOnly: i > 0,
        box: i > 0 ? box.replace(/^incus-/, "") : undefined,
        log: (event, data) => console.error(JSON.stringify({ ts: new Date().toISOString(), level: "error", svc: "gateway", event, box, ...data })),
      });
      setInterval(() => void tick(), watchdogMs).unref();
    });
  }

  for (const sig of ["SIGTERM", "SIGINT"] as const) {
    process.on(sig, () => void server.close().finally(() => process.exit(0)));
  }
}

/** The main app origin for the private-preview sign-in redirect. */
/** The public wss:// a relay dials to reach this gateway. Explicit override, else the
 * gateway's own host under the preview root (gateway.podway.cloud), else off. */
function relayConnectUrl(): string | undefined {
  if (process.env.PODWAY_RELAY_CONNECT_URL) return process.env.PODWAY_RELAY_CONNECT_URL;
  const base = process.env.PODWAY_PREVIEW_BASE?.replace(/^\.+|\.+$/g, "");
  // Derivable ONLY from the legacy 3-label preview base (preview.podway.cloud → gateway.podway.cloud).
  // A 2-label base (podway.site) has no derivable gateway host — the gateway is gw.podway.site, not a
  // subdomain of the preview base — so DON'T guess a wrong host; prod sets PODWAY_RELAY_CONNECT_URL.
  if (base && base.split(".").length > 2) return `wss://gateway.${base.split(".").slice(1).join(".")}`;
  return undefined;
}

/** Pull a cross-domain bridge token from an upgrade/preview request: the `t` query param (on the WS
 * or preview handshake URL) or an `Authorization: Bearer <token>` header. Undefined when neither. */
function bridgeTokenFromRequest(req: IncomingMessage): string | undefined {
  const url = req.url ?? "";
  const q = url.indexOf("?");
  if (q >= 0) {
    const t = new URLSearchParams(url.slice(q + 1)).get(BRIDGE_TOKEN_PARAM);
    if (t) return t;
  }
  const header = req.headers["authorization"];
  if (typeof header === "string" && header.startsWith("Bearer ")) return header.slice(7);
  return undefined;
}

/** Read the host-only `pw_preview` session token from the request Cookie header (set by the preview
 * handshake). Returns undefined when absent. */
function previewCookieToken(req: IncomingMessage): string | undefined {
  const raw = req.headers["cookie"];
  if (typeof raw !== "string") return undefined;
  for (const part of raw.split(";")) {
    const eq = part.indexOf("=");
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() === PREVIEW_SESSION_COOKIE) {
      return decodeURIComponent(part.slice(eq + 1).trim());
    }
  }
  return undefined;
}

function appOrigin(): string | undefined {
  if (process.env.PODWAY_APP_ORIGIN) return process.env.PODWAY_APP_ORIGIN;
  const trusted = process.env.TRUSTED_ORIGINS?.split(",")[0]?.trim();
  if (trusted) return trusted;
  const base = process.env.PODWAY_PREVIEW_BASE?.replace(/^\.+|\.+$/g, "");
  // Strip the leading preview label: preview.podway.cloud → podway.cloud. Only the legacy 3-label
  // base derives the app host this way; a 2-label base (podway.site) is NOT the app host (podway.io),
  // so DON'T guess a wrong origin — prod sets PODWAY_APP_ORIGIN/TRUSTED_ORIGINS.
  if (base && base.split(".").length > 2) return `https://${base.split(".").slice(1).join(".")}`;
  return undefined;
}

main().catch((e) => {
  console.error("gateway failed to start:", e);
  process.exit(1);
});
