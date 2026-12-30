import {
  pgTable,
  text,
  boolean,
  timestamp,
  integer,
  doublePrecision,
  bigint,
  index,
  uniqueIndex,
  primaryKey,
  jsonb,
  check,
  serial,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

/**
 * Schema for the tables better-auth requires (user, session, account,
 * verification). Kept to portable Postgres so it runs on Neon and pglite alike.
 */

export const user = pgTable("user", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: boolean("email_verified").notNull().default(false),
  image: text("image"),
  // Podway access gate (invite-only alpha). better-auth ignores this column; the
  // DB default covers its inserts.
  approved: boolean("approved").notNull().default(false),
  // Admin "Later": an access request the operator set aside to revisit, without approving or
  // rejecting it. Null = a normal pending request (or already approved). Approving clears it.
  deferredAt: timestamp("deferred_at"),
  // When the owner first finished (or skipped) the post-create "how it works"
  // walkthrough. Per-USER, not per-pod: once they've seen it on ANY pod it never
  // re-runs on a new one. Null = never seen. (Superseded pods.walkthroughSeenAt,
  // which re-showed the tour on every new pod — 2026-08-15.)
  walkthroughSeenAt: timestamp("walkthrough_seen_at"),
  // Login-expiry reminder EMAILS (login-expiry-reminders). On by default; the dashboard ribbon and
  // the pod message are not affected by it.
  reminderEmails: boolean("reminder_emails").notNull().default(true),
  // First-touch attribution source (deeplink-onboarding), e.g. `/start?ref=hn`. Set ONCE, at
  // account creation / first authed `/start` hit, and NEVER overwritten thereafter — first-touch
  // is the attribution model. Opaque, length-capped, charset-restricted text (see lib/ref.ts in
  // apps/web) — stored verbatim, never rendered as trusted markup. Null = no known source.
  ref: text("ref"),
  /** The /start link (app + ref) an unapproved account arrived with; approval sends them back to it. */
  pendingStart: text("pending_start"),
  // Free-pod offer (owner, 2026-10-08): the offer link this account claimed (a key of @podway/shared
  // FREE_POD_OFFERS, e.g. "selfhst-insider") and when — one pod up to the offer's size is never billed.
  freeOffer: text("free_offer"),
  freeOfferSince: timestamp("free_offer_since"),
  /** When the account's GitHub login was created (GitHub /user created_at), stamped at GitHub sign-up. Null =
   * unknown (older accounts, Google, or GitHub didn't say). A GitHub account < 7 days old gets no free pod. */
  githubCreatedAt: timestamp("github_created_at"),
  /** GitHub /user public_repos and followers at the same lookup; both 0 = no public activity, no free pod. */
  githubPublicRepos: integer("github_public_repos"),
  githubFollowers: integer("github_followers"),
  /** Unused: the sign-in bot check was removed on 2026-12-27. Kept so old web code still runs; drop it later. */
  signupBotCheck: text("signup_bot_check"),
  /** "Update idle pods automatically at night": the owner's IANA timezone when ON, null = off. */
  nightUpdateTz: text("night_update_tz"),
  /** Night auto-update is ON unless the owner switched it off (default on, owner 2026-10-15). */
  nightUpdateOff: boolean("night_update_off").notNull().default(false),
  /** The owner's local date (YYYY-MM-DD) the night update last ran — durable "once a night" (survives a deploy). */
  nightUpdateRanOn: text("night_update_ran_on"),
  /** First-touch utm_* tags ("utm_source=x&utm_campaign=y"), set once at sign-in from the pw_utm cookie. */
  firstTouchUtm: text("first_touch_utm"),
  /** First-touch referring page (origin + path, no query; null = direct or same-site), set once at sign-in from pw_ft. */
  firstTouchReferrer: text("first_touch_referrer"),
  /** First-touch landing path (path only), set once at sign-in from pw_ft; non-null = pw_ft already applied. */
  firstTouchPath: text("first_touch_path"),
  /** Activation funnel: the first dashboard/cockpit visit 20 h or more after sign-up (set once). */
  day2VisitAt: timestamp("day2_visit_at"),
  /** When the one "your pod is waiting" reminder email was claimed (set before sending → at most once). */
  stallReminderAt: timestamp("stall_reminder_at"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const session = pgTable("session", {
  id: text("id").primaryKey(),
  userId: text("user_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
  token: text("token").notNull().unique(),
  expiresAt: timestamp("expires_at").notNull(),
  ipAddress: text("ip_address"),
  userAgent: text("user_agent"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const account = pgTable("account", {
  id: text("id").primaryKey(),
  userId: text("user_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
  accountId: text("account_id").notNull(),
  providerId: text("provider_id").notNull(),
  accessToken: text("access_token"),
  refreshToken: text("refresh_token"),
  idToken: text("id_token"),
  accessTokenExpiresAt: timestamp("access_token_expires_at"),
  refreshTokenExpiresAt: timestamp("refresh_token_expires_at"),
  scope: text("scope"),
  password: text("password"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const verification = pgTable("verification", {
  id: text("id").primaryKey(),
  identifier: text("identifier").notNull(),
  value: text("value").notNull(),
  expiresAt: timestamp("expires_at").notNull(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

/** Passkeys for signing in to Podway (better-auth passkey plugin, passkey-signin 2026-11-04). The plugin's
 * own fields, plus `lastUsedAt`, which our sign-in callback sets (the plugin has none). Additive table. */
export const passkey = pgTable(
  "passkey",
  {
    id: text("id").primaryKey(),
    name: text("name"),
    publicKey: text("public_key").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    credentialID: text("credential_id").notNull(),
    counter: integer("counter").notNull(),
    deviceType: text("device_type").notNull(),
    backedUp: boolean("backed_up").notNull(),
    transports: text("transports"),
    createdAt: timestamp("created_at").defaultNow(),
    aaguid: text("aaguid"),
    lastUsedAt: timestamp("last_used_at"),
  },
  (t) => [index("passkey_user_id_idx").on(t.userId), index("passkey_credential_id_idx").on(t.credentialID)],
);

/**
 * Append-only pod lifecycle log — the source for uptime / sleep / cycles /
 * billable awake-seconds and the backoffice fleet view (docs/plans/observability-plan.md).
 *
 * Deliberately has **no FK to pods**: a cascade would delete a pod's history the
 * moment the pod is deleted, which is exactly when you still need it (cost
 * accounting, "what did this user actually burn"). `ownerId` is denormalized for
 * the same reason — after the pod row is gone, usage must still be attributable.
 * Written ONLY by the control plane, which is the only layer that observes a
 * transition and the only one that works while a pod is asleep.
 */
export const podEvents = pgTable(
  "pod_events",
  {
    id: text("id").primaryKey(),
    podId: text("pod_id").notNull(),
    ownerId: text("owner_id").notNull(),
    /** created | running | suspended | destroyed | updated | error */
    type: text("type").notNull(),
    at: timestamp("at").notNull().defaultNow(),
    /** Free-form context: {from,to} for an image update, an error message, etc. */
    meta: jsonb("meta"),
    /** When the owner dismissed this event's cockpit banner (server-side, so the
     * dismissal is durable + cross-device). Null = not dismissed. */
    dismissedAt: timestamp("dismissed_at"),
  },
  (t) => [index("pod_events_pod_at_idx").on(t.podId, t.at)],
);

/** Podway pods, owned by a user. Backs @podway/control-plane's PodStore. */
export const pods = pgTable(
  "pods",
  {
    id: text("id").primaryKey(),
    ownerId: text("owner_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    environmentName: text("environment_name").notNull(),
    // Optional display name; null falls back to the slug (the pod id).
    name: text("name"),
    status: text("status").notNull(),
    region: text("region").notNull(),
    /** Agents chat v2: the agent a post to `@pod-name` wakes (null = claude-code, else the first agent). */
    chatLead: text("chat_lead"),
    keepAwake: boolean("keep_awake").notNull().default(false),
    lifecycle: text("lifecycle").notNull().default("auto"),
    // Auto-update opt-out (fleet-updates): "inherit" = follow the account default / included in the
    // "update idle pods" bulk action; "off" = never auto-update and excluded from the bulk button
    // (for a pod running a service the owner updates deliberately). Nullable-safe: default covers
    // existing rows; old code ignores it. See docs/plans/fleet-updates.md.
    autoUpdate: text("auto_update").notNull().default("inherit"),
    // Preview URL access: false = owner-authed only, true = anyone with the URL.
    previewPublic: boolean("preview_public").notNull().default(false),
    // Delegated-auth preview (agent-harness backends like T3 Code): the gateway forwards :3000
    // as public transport, but access is gated by the UPSTREAM app's OWN auth (e.g. T3's pairing
    // token), not a podway cookie. Distinct from previewPublic so the UX can label it honestly
    // ("guarded by the app's own login") and a backend flavor can set it, not a manual toggle.
    previewAppAuth: boolean("preview_app_auth").notNull().default(false),
    // BYO-repo: a "owner/name" GitHub repo cloned into ~/work at first boot
    // (docs/plans/byo-repo-plan.md). Non-sensitive; the clone token rides as a reserved
    // encrypted pod-secret, never on this row.
    githubRepo: text("github_repo"),
    // The agent(s) this pod runs, chosen at launch (multi-agent-plan.md, "cheap-tabs"
    // slice 3). NULL = fall back to the environment's declared agents; a set value
    // (the user's launch pick, and later "Add agent" appends) OVERRIDES the env default.
    // One entry per agent type; a second CLAUDE is out of v1 (shared ~/.claude).
    agents: jsonb("agents").$type<string[]>(),
    // How this pod authenticates its agent: "subscription" (the user's /login) or
    // "api-key" (a BYO key, stored as the reserved PODWAY_AGENT_* secret). NULL = fall
    // back to the environment's default (api-key-pod-mode.md).
    agentAuth: text("agent_auth").$type<"subscription" | "api-key" | "setup-token">(),
    // Onboarding milestones — the DURABLE source of truth for the launch wizard's
    // login/remote-control sub-steps, so the page survives refresh/close/reopen
    // and even a sleep. Written by the gateway when it observes the agent's
    // signals (never a client). Null until reached.
    authedAt: timestamp("authed_at"),
    sessionUrl: text("session_url"),
    // The Claude sign-in (OAuth) URL captured from the pod's terminal during first
    // login, so the cockpit's "Sign in" step shows the link from the BACKEND and
    // survives a refresh mid-login (not client-only). Set by the gateway from the
    // links frame; cleared once the pod is authed (the URL is then spent).
    authUrl: text("auth_url"),
    // Codex remote-control devices the OWNER has confirmed pairing for. Self-reported
    // on purpose: pairing is recorded server-side by OpenAI and is NOT observable from
    // the pod (the daemon's enrollment row is identical paired or not), so the honest
    // options were "no completion state at all" or "let the user tell us". Each entry
    // is { name, at } — the name is whatever the owner calls that device, which also
    // gives the cockpit the "who connected" answer nothing else can supply.
    codexDevices: jsonb("codex_devices").$type<{ name: string; at: string }[]>(),
    // The pod's machine, recorded the instant the provider creates it. This is the
    // AUTHORITATIVE pod→machine link: Fly's listMachines is eventually consistent,
    // so a provision retry could not see a machine created moments earlier and
    // built another (one pod → 3 machines + 3 volumes, all billing — seen live
    // 2026-07-17). Consulting our own row instead removes that dependency; a
    // machine is looked up by ID (a consistent read) rather than found in a list.
    machineId: text("machine_id"),
    // The image digest the machine is running, written at create and at update.
    // Powers "update available" (compare against the pinned PODWAY_BASE_IMAGE)
    // without a live Fly call per dashboard render, and the backoffice's fleet
    // drift view. See docs/plans/pre-alpha-plan.md P2.5.
    imageDigest: text("image_digest"),
    // Hash of the `.claude`/skills/permissions config layer LAST DELIVERED to this pod
    // (set on create, image-update, and every live config-refresh). The reconcile sweep
    // compares it against the env's current resolved layer to auto-sync a running pod on
    // drift — no manual "Sync config" button. Null on legacy rows and until first delivery.
    configHash: text("config_hash"),
    // Image-update progress, DURABLE on the row so every surface (list card,
    // cockpit) reflects "updating" straight from the backend and survives a
    // navigate-away/refresh — never client-only state. `updatingSince` is set when
    // an update starts and cleared when it finishes or fails; while non-null the
    // pod is updating regardless of what imageDigest still says. `updateStage` is
    // the coarse phase for display (stopping → recreating → …). The event log
    // keeps the audit trail; these two are the render source of truth.
    updatingSince: timestamp("updating_since"),
    updateStage: text("update_stage"),
    // Set when this pod was auto-suspended by the non-payment safety net (NOT a manual/owner
    // suspend). Non-null means "suspended for non-payment" so the dunning sweep can auto-resume
    // exactly these when the account pays, and never touches a pod the owner suspended by hand.
    nonpaymentSuspendedAt: timestamp("nonpayment_suspended_at"),
    // Set when Podway removed a long-suspended pod's machine and kept its home volume (suspend-archive
    // step 1). Non-null = a resume rebuilds the machine; "no instance" is expected, not "gone".
    machineDroppedAt: timestamp("machine_dropped_at"),
    /** The pod's Claude login hard expiry, as last read from /healthz by reconcile
     * (login-expiry-reminders). Null = unknown / not a subscription login. */
    claudeLoginExpiresAt: timestamp("claude_login_expires_at"),
    /**
     * "Agentic behavior" — how much this pod does on its own while its owner is away.
     *
     * TWO flags, not one, because the halves cost differently: `hold` is the Stop hook, which only
     * ever REFUSES a stop and never starts a turn, so it is free; `wake` nudges an idle pod and
     * every nudge is a BILLED agent turn. A single flag would hide a bill behind what reads as a
     * behaviour setting.
     *
     * Both default FALSE: a pod must never inherit an enforcement wall, and nothing may start
     * spending on the owner's behalf unasked. Delivered to the pod via its spec file rather than set
     * on the pod — a flag written on the pod is wiped by the next config refresh, which is how the
     * wall went off silently for an hour on 2026-09-06.
     */
    relentlessHold: boolean("relentless_hold").notNull().default(false),
    relentlessWake: boolean("relentless_wake").notNull().default(false),
    relentlessAutopick: boolean("relentless_autopick").notNull().default(false),
    /** Wake schedule + unanswered-question handling ({ schedule, questions }, @podway/shared/wake-schedule).
     * NULL = never saved = the old fixed back-off, questions following relentless_wake/_autopick. */
    relentlessSettings: jsonb("relentless_settings").$type<{ schedule?: unknown; questions?: unknown }>(),
    /** App watch: Podway health-checks this app pod (control-plane/src/app-watch.ts). */
    appWatch: boolean("app_watch").notNull().default(true),
    /** Automatic app updates: once a week, at night, the gateway applies a SAFE app version itself
     * (control-plane/src/app-auto-update.ts). On by default; the owner switches it off in Settings. */
    appAutoUpdate: boolean("app_auto_update").notNull().default(true),
    /** When the weekly app update check last ran (null = never). Persisted so a gateway restart never
     * runs it twice in a week. */
    appUpdateCheckedAt: timestamp("app_update_checked_at"),
    /** App watch: an open incident (the restart did not fix it) since — durable, so a gateway deploy never
     * restarts the app again or re-sends "down" (app-watch.ts). Null = no open incident. */
    appDownSince: timestamp("app_down_since"),
    /** App watch: the last full-disk warning — at most one a day, across deploys. */
    appDiskWarnedAt: timestamp("app_disk_warned_at"),
    /** "Made with Podway" badge: null = default by plan (free → on, paid → off), else the owner's choice. */
    badge: boolean("badge"),
    /** App bundle the pod runs (fast-ship-loop D4): the content ID its pod-agent reports on /healthz.
     * Null = the bundle its image carries (an image from before bundles, or not reported yet). */
    bundleId: text("bundle_id"),

    /**
     * Set while a pod is QUEUED for a batch image update but has not started yet.
     *
     * Bulk updates recreate pods ONE AT A TIME, so the last pod in a 24-pod batch waits ~36
     * minutes. Without this the waiting pods looked completely normal and still offered
     * "Update available" — an owner could open the cockpit, start changing something, and have the
     * pod flip to "Updating" underneath them. It also makes a batch stranded by a web restart
     * visible instead of silent, because the queue is no longer just a loop variable.
     *
     * Cleared when this pod's own update starts (`updatingSince` takes over) or when the batch
     * abandons it. Queue POSITION is derived, not stored: it changes as the batch drains, and
     * rewriting every row per step is churn for a number that is one count() away.
     */
    updateQueuedSince: timestamp("update_queued_since"),
    /** The owner's bulk "Update idle pods" skipped this pod because it was busy: update it as soon as it is
     * idle (the gateway's update-when-idle sweep, same rules + handoff). Cleared when its update starts, when
     * it is no longer behind, or after a day. Cloud only; null = nothing pending. */
    updateWhenIdleSince: timestamp("update_when_idle_since"),
    /**
     * WHICH maintenance is in flight — an update or a resize. Both stop and restart
     * the pod and both use the two columns above, so without this the surfaces
     * cannot tell them apart and a resize reads as "Updating…", sending the owner
     * looking for an image change that isn't happening.
     *
     * This replaces encoding the kind as a `resize:` prefix on updateStage, which
     * worked but made a string a contract between the control plane and the cockpit.
     */
    maintenanceKind: text("maintenance_kind").$type<"update" | "resize" | "move" | "resume">(),
    /** The open (or last) update/resize/quick-update operation as an ordered, forward-only step log
     * (honest-pod-progress, 2026-11-04). One slot per pod = one open operation per pod. Nullable and
     * additive; `updatingSince`/`updateStage`/`maintenanceKind` stay in sync for older surfaces. */
    operation: jsonb("operation").$type<Record<string, unknown>>(),
    // T3 Code control (t3-code-first-class). `t3Control` is the steady-state flag —
    // true while an external harness (T3 Code) owns the pod's agents; it drives the
    // "in control" banner + hides the conflicting Podway controls, and is the render
    // source of truth (durable, refresh-safe). `t3Since`/`t3Stage` are the transient
    // enable/disable wizard progress (mirrors updatingSince/updateStage): t3Since set
    // while provisioning, t3Stage the coarse phase (preparing → downloading → …).
    t3Control: boolean("t3_control").notNull().default(false),
    t3Since: timestamp("t3_since"),
    t3Stage: text("t3_stage"),
    // t3Connected (t3-connect-account-wizard): the pod's t3 is signed into the OWNER's T3 cloud account
    // and this environment is linked, so it syncs to their devices + is remotely reachable. Distinct
    // from t3Control (agents handed to T3): a pod is "in control" before the owner connects their account.
    t3Connected: boolean("t3_connected").notNull().default(false),
    // Which SandboxProvider hosts this pod ('fly' | 'incus'). Written at launch
    // from the configured default; every provider call routes through it — the
    // seam for the self-hosted migration (docs/strategy/infra-strategy.md M1).
    // NO DEFAULT on purpose. It used to default to "fly" — a provider deleted on 2026-09-04 —
    // and no single default can be right for both editions anyway (cloud is incus, self-host is
    // local). Every insert path already sets it explicitly from the configured default provider;
    // a row that reaches here without one is a bug worth failing on, not silently mislabelling.
    provider: text("provider").notNull(),
    // Compute tier (docs/strategy/pricing-model.md, @podway/shared POD_TIERS). `size`
    // gives reserved CPU/RAM; `diskGb` is the hard quota and can only GROW —
    // a resize-down keeps the larger disk, so diskGb may exceed the size's
    // default. Default 's'/10 == the old fixed 2/4/10 (backfills existing pods).
    size: text("size").notNull().default("m"),
    diskGb: integer("disk_gb").notNull().default(10),
    // Self-host explicit sizing (self-host-pod-sizing): when set, these override the tier's
    // reserved CPU/RAM for a `local` pod and are applied as `docker run --cpus/--memory`. NULL =
    // no explicit limit (unlimited, the OSS default) / cloud tier pods use `size` instead.
    cpus: doublePrecision("cpus"),
    memoryMb: integer("memory_mb"),
    // Provisioning job bookkeeping (docs/runbooks/durable-provisioning-plan.md). The row
    // IS the job: a background worker in the gateway claims "provisioning" pods
    // by setting a lease, builds the machine, and flips the status. Durable and
    // retryable — survives a web/gateway restart.
    provisionAttempts: integer("provision_attempts").notNull().default(0),
    provisionLeaseUntil: timestamp("provision_lease_until"),
    provisionError: text("provision_error"),
    // When the owner has seen the post-create "how to connect" walkthrough. Null =
    // not yet; set once so it never re-runs (durable across devices).
    walkthroughSeenAt: timestamp("walkthrough_seen_at"),
    // Manual dashboard ordering (drag-to-reorder). Null = never hand-placed; the
    // list falls back to its default sort for null-position pods. Lower = earlier.
    position: integer("position"),
    // Attribution source active on the owner's session at create time (deeplink-onboarding),
    // copied from the account's first-touch `ref` (or a fresher `/start?ref=` on this session) by
    // launchPod. Same opaque/length-capped/charset-restricted text as user.ref. Null = no
    // attribution known for this pod.
    ref: text("ref"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    lastActiveAt: timestamp("last_active_at").notNull().defaultNow(),
  },
  (t) => [index("pods_owner_id_idx").on(t.ownerId)],
);

/**
 * Per-pod app secrets the USER supplies (BotFather token, API keys) for the app
 * the agent builds — distinct from the CLI-login vault above (opsx `pod-secrets`).
 * `blob` is AES-256-GCM ciphertext (@podway/shared/crypto) — never plaintext.
 * `key` is the env-var name; the value is injected into the pod at boot.
 */
export const podSecrets = pgTable(
  "pod_secrets",
  {
    podId: text("pod_id")
      .notNull()
      .references(() => pods.id, { onDelete: "cascade" }),
    key: text("key").notNull(),
    blob: text("blob").notNull(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.podId, t.key] })],
);

/**
 * The owner's durable, encrypted GitHub connection — the SINGLE source of truth every pod draws
 * from (docs/plans/byo-repo-plan.md; global-github-connection). One per user. `tokenEnc` is
 * AES-256-GCM ciphertext (@podway/shared/crypto, PODWAY_CRED_KEY) — never plaintext, never sent to
 * the client. Connect once (dashboard Settings); every pod (launch + add-to-existing) reuses it.
 * `expiresAt` NULL = durable (the go-forward default); a non-null value is the legacy 24h launch
 * buffer, still honored so old rows expire during a rollout. Disconnect deletes the row AND clears
 * the token from every owned pod; reconnect restores it to all.
 */
export const githubConnections = pgTable("github_connections", {
  userId: text("user_id")
    .primaryKey()
    .references(() => user.id, { onDelete: "cascade" }),
  tokenEnc: text("token_enc").notNull(),
  login: text("login").notNull(),
  connectedAt: timestamp("connected_at").notNull().defaultNow(),
  // NULL = a durable, owner-managed connection (the go-forward default): it does not expire on its
  // own and is the single source of truth every pod draws from. A non-null value is the legacy 24h
  // launch-buffer TTL, still honored so old rows expire as before during a rollout.
  expiresAt: timestamp("expires_at"),
});

/** The owner's Cloudflare OAuth tokens (cloudflare-stay-connected), ENCRYPTED like github_connections. One
 * per owner; reused to add, update and remove their custom-domain records. `refreshEnc` is null when
 * Cloudflare issued no refresh token: the connection then lasts until `accessExpiresAt`. */
export const cloudflareConnections = pgTable("cloudflare_connections", {
  userId: text("user_id")
    .primaryKey()
    .references(() => user.id, { onDelete: "cascade" }),
  accessEnc: text("access_enc").notNull(),
  refreshEnc: text("refresh_enc"),
  accessExpiresAt: timestamp("access_expires_at"),
  connectedAt: timestamp("connected_at").notNull().defaultNow(),
});

/**
 * Pod-base image manifest — one row per published image, so an image update is
 * legible (what each digest brings) and prunable (which are safe to delete).
 * docs/plans/image-manifest — the digest was a bare env string with no record.
 * `env` defaults to "pod-base" (the monolith); it generalizes if we ever split to
 * per-env images. Notes are auto-derived from the git commit range at record time.
 */
export const podBaseImages = pgTable("pod_base_images", {
  digest: text("digest").primaryKey(), // incus image fingerprint
  alias: text("alias"), // incus alias, e.g. pod-base-20260722-2010
  env: text("env").notNull().default("pod-base"),
  fromSha: text("from_sha"), // git range start (prev image's toSha)
  toSha: text("to_sha"), // git HEAD the image was built from
  notes: text("notes"), // auto-derived release notes (commit range)
  summary: text("summary"), // optional one-line human summary
  // Optional semantic-version LABEL for a release (release-versioning change). NULLABLE and additive:
  // the 64-char digest stays the image's identity for every boot/compare decision — version affects
  // presentation only, and every pre-versioning row is NULL and renders with the digest as before.
  // Stored per-row (not derived) so rollback shows the re-promoted image's OWN version going backwards.
  version: text("version"),
  sizeBytes: bigint("size_bytes", { mode: "number" }), // image bytes exceed int4 (2GB+)
  // current | superseded | rolled-back
  status: text("status").notNull().default("superseded"),
  builtAt: timestamp("built_at"),
  builtBy: text("built_by"),
  recordedAt: timestamp("recorded_at").notNull().defaultNow(),
  /** The app bundle this image carries (fast-ship-loop D4), so a fresh image never looks older than the
   * current bundle. Null for images built before bundles. */
  bundleId: text("bundle_id"),
});

/**
 * App bundles (fast-ship-loop D3/D4): the pod's often-changing app files, delivered to a running pod
 * without a new image. `id` is the content ID (a hash of the release's files, the pod's VERSION).
 * Exactly one row is `current`. The archives themselves live on the build box.
 */
export const appBundles = pgTable("app_bundles", {
  id: text("id").primaryKey(),
  version: text("version"), // owner-facing label, e.g. 0.8.77.2
  coreSha256: text("core_sha256").notNull(),
  /** CLI parts: [{ name, sha256, bytes }]. */
  parts: jsonb("parts").$type<{ name: string; sha256: string; bytes: number }[]>().notNull().default([]),
  /** Agent CLI versions inside, e.g. { claudeCode: "2.1.316", codex: "0.166.0" }; null = none bundled. */
  cli: jsonb("cli").$type<{ claudeCode: string; codex: string } | null>(),
  fromSha: text("from_sha"),
  toSha: text("to_sha"),
  summary: text("summary"),
  notes: text("notes"),
  /** Oldest image version whose OS layer this bundle works with; null = any image with bundle support. */
  requiresImageMin: text("requires_image_min"),
  sizeBytes: bigint("size_bytes", { mode: "number" }),
  status: text("status").notNull().default("superseded"), // current | superseded
  builtAt: timestamp("built_at"),
  recordedAt: timestamp("recorded_at").notNull().defaultNow(),
});

/** Runtime state for a code-defined landing experiment. Definitions and
 * allocation stay immutable in code; admins can only stop or pin a variant. */
export type LandingExperimentVariant = "outcomes" | "agent-computer" | "agent-home" | "selfhost" | "business";
export type LandingExperimentRuntimeStatus = "active" | "stopped";
export type LandingExperimentEventType =
  | "landing_exposure"
  | "landing_primary_cta"
  | "landing_example_select"
  | "landing_starter_select"
  | "landing_playbook_select"
  | "signin_completed"
  | "pod_created"
  | "agent_connected"
  | "first_project_opened";

export const landingExperimentRuns = pgTable(
  "landing_experiment_runs",
  {
    experimentId: text("experiment_id").primaryKey(),
    status: text("status").$type<LandingExperimentRuntimeStatus>().notNull().default("active"),
    pinnedVariant: text("pinned_variant").$type<LandingExperimentVariant>(),
    startedAt: timestamp("started_at").notNull().defaultNow(),
    stoppedAt: timestamp("stopped_at"),
    rejectedEvents: integer("rejected_events").notNull().default(0),
    duplicateEvents: integer("duplicate_events").notNull().default(0),
    ingestionFailures: integer("ingestion_failures").notNull().default(0),
    /** Runtime traffic split (variant → percent, sums to 100). NULL = the coded allocation. */
    weights: jsonb("weights").$type<Partial<Record<LandingExperimentVariant, number>>>(),
    /** Results period: bumped by every saved split, so numbers from different splits never mix. */
    period: integer("period").notNull().default(1),
    periodStartedAt: timestamp("period_started_at"),
    updatedBy: text("updated_by").references(() => user.id, { onDelete: "set null" }),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [
    check("landing_runs_status_check", sql`${t.status} in ('active', 'stopped')`),
    check(
      "landing_runs_pin_check",
      sql`${t.pinnedVariant} is null or ${t.pinnedVariant} in ('outcomes', 'agent-computer', 'agent-home', 'selfhost', 'business')`,
    ),
  ],
);

/** One stable anonymous assignment per experiment. No raw IP or arbitrary
 * metadata is retained; campaign fields are bounded by the web ingestion layer. */
export const landingExperimentAssignments = pgTable(
  "landing_experiment_assignments",
  {
    experimentId: text("experiment_id").notNull(),
    visitorId: text("visitor_id").notNull(),
    variant: text("variant").$type<LandingExperimentVariant>().notNull(),
    eligible: boolean("eligible").notNull().default(true),
    userId: text("user_id").references(() => user.id, { onDelete: "set null" }),
    referrer: text("referrer"),
    utmSource: text("utm_source"),
    utmMedium: text("utm_medium"),
    utmCampaign: text("utm_campaign"),
    firstSeenAt: timestamp("first_seen_at").notNull().defaultNow(),
    lastSeenAt: timestamp("last_seen_at").notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.experimentId, t.visitorId] }),
    check(
      "landing_assignments_variant_check",
      sql`${t.variant} in ('outcomes', 'agent-computer', 'agent-home', 'selfhost', 'business')`,
    ),
    index("landing_assignments_user_idx").on(t.userId),
    index("landing_assignments_variant_idx").on(t.experimentId, t.variant),
  ],
);

/** First-party landing funnel. The unique key intentionally records the first
 * occurrence of each funnel event per anonymous participant. */
export const landingExperimentEvents = pgTable(
  "landing_experiment_events",
  {
    id: text("id").primaryKey(),
    experimentId: text("experiment_id").notNull(),
    visitorId: text("visitor_id").notNull(),
    userId: text("user_id").references(() => user.id, { onDelete: "set null" }),
    variant: text("variant").$type<LandingExperimentVariant>().notNull(),
    type: text("type").$type<LandingExperimentEventType>().notNull(),
    item: text("item"),
    at: timestamp("at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("landing_events_funnel_once_idx").on(t.experimentId, t.visitorId, t.type),
    check("landing_events_variant_check", sql`${t.variant} in ('outcomes', 'agent-computer', 'agent-home', 'selfhost', 'business')`),
    check(
      "landing_events_type_check",
      sql`${t.type} in ('landing_exposure', 'landing_primary_cta', 'landing_example_select', 'landing_starter_select', 'landing_playbook_select', 'signin_completed', 'pod_created', 'agent_connected', 'first_project_opened')`,
    ),
    index("landing_events_experiment_at_idx").on(t.experimentId, t.at),
    index("landing_events_user_idx").on(t.userId),
  ],
);

/** The /business hero's employment agreements (landing-agreement spec, 2026-10-27): what a visitor
 * asked for, what we answered (a preset or an AI draft), and — once they sign — who they became.
 * Joined to landing events by visitor_id to see which agreements lead to sign-ups. Kept 90 days. */
export const landingAgreements = pgTable(
  "landing_agreements",
  {
    id: text("id").primaryKey(),
    visitorId: text("visitor_id").notNull(),
    ref: text("ref"),
    /** "preset" = an approved pill agreement, unchanged; "ai" = written from the visitor's own words. */
    source: text("source").$type<"preset" | "ai">().notNull(),
    prompt: text("prompt").notNull(),
    agreement: jsonb("agreement").$type<Record<string, unknown>>(),
    model: text("model"),
    fallback: boolean("fallback").notNull().default(false),
    ms: integer("ms"),
    costUsd: doublePrecision("cost_usd"),
    error: text("error"),
    userId: text("user_id").references(() => user.id, { onDelete: "set null" }),
    podId: text("pod_id"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    check("landing_agreements_source_check", sql`${t.source} in ('preset', 'ai')`),
    index("landing_agreements_visitor_idx").on(t.visitorId, t.createdAt),
    index("landing_agreements_created_idx").on(t.createdAt),
  ],
);

/** Immutable audit trail for the only two mutable experiment operations:
 * stopping enrollment and pinning a declared variant. */
export const landingExperimentAudit = pgTable(
  "landing_experiment_audit",
  {
    id: text("id").primaryKey(),
    experimentId: text("experiment_id").notNull(),
    actorUserId: text("actor_user_id")
      .notNull()
      .references(() => user.id, { onDelete: "restrict" }),
    action: text("action").$type<"stop" | "pin" | "unpin" | "traffic">().notNull(),
    previousStatus: text("previous_status")
      .$type<LandingExperimentRuntimeStatus>()
      .notNull(),
    previousPinnedVariant: text("previous_pinned_variant").$type<LandingExperimentVariant>(),
    nextStatus: text("next_status").$type<LandingExperimentRuntimeStatus>().notNull(),
    nextPinnedVariant: text("next_pinned_variant").$type<LandingExperimentVariant>(),
    previousWeights: jsonb("previous_weights").$type<Partial<Record<LandingExperimentVariant, number>>>(),
    nextWeights: jsonb("next_weights").$type<Partial<Record<LandingExperimentVariant, number>>>(),
    at: timestamp("at").notNull().defaultNow(),
  },
  (t) => [
    index("landing_audit_experiment_at_idx").on(t.experimentId, t.at),
    check("landing_audit_action_check", sql`${t.action} in ('stop', 'pin', 'unpin', 'traffic')`),
    check(
      "landing_audit_status_check",
      sql`${t.previousStatus} in ('active', 'stopped') and ${t.nextStatus} in ('active', 'stopped')`,
    ),
    check(
      "landing_audit_pin_check",
      sql`(${t.previousPinnedVariant} is null or ${t.previousPinnedVariant} in ('outcomes', 'agent-computer', 'agent-home', 'selfhost', 'business')) and (${t.nextPinnedVariant} is null or ${t.nextPinnedVariant} in ('outcomes', 'agent-computer', 'agent-home', 'selfhost', 'business'))`,
    ),
  ],
);

export const schema = {
  user,
  session,
  account,
  verification,
  passkey,
  pods,
  podEvents,
  podSecrets,
  githubConnections,
  cloudflareConnections,
  podBaseImages,
  appBundles,
  landingExperimentRuns,
  landingExperimentAssignments,
  landingExperimentEvents,
  landingExperimentAudit,
};
export type Schema = typeof schema;

/**
 * What we have learned about fetching a given domain.
 *
 * A capability map, deliberately NOT a research log. Storing a full URL here would
 * turn a fleet-wide table into a record of what every owner reads, which is the
 * thing that makes "shared" unacceptable. Domain, rung, outcome — nothing else, and
 * no pod or owner attribution.
 *
 * Expiry is derived from `lastVerified` rather than stored, so changing the TTL is a
 * config change instead of a migration.
 */
export const fetchMemory = pgTable(
  "fetch_memory",
  {
    /** Owner the verdict was learned by (pre-Alpha security M1). "" = the TRUSTED global
     * baseline (podway-seeded / pre-multi-tenant rows). A fetch report from an untrusted
     * tenant pod is attributed to THAT owner, so one pod can only steer its own owner's
     * fetch ladder — a plan pushed to a pod = the global baseline + its own owner's rows,
     * never another tenant's. */
    ownerId: text("owner_id").notNull().default(""),
    /** Registrable host, lowercased, no scheme/path/port/www. */
    domain: text("domain").notNull(),
    /** api | direct | browser | archive | reader | relay */
    rung: text("rung").notNull(),
    okCount: integer("ok_count").notNull().default(0),
    failCount: integer("fail_count").notNull().default(0),
    /** ok | blocked | challenged | login | empty */
    lastOutcome: text("last_outcome").notNull(),
    lastVerified: timestamp("last_verified").notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.ownerId, t.domain, t.rung] }),
    index("fetch_memory_owner_domain_idx").on(t.ownerId, t.domain),
  ],
);

/**
 * Durable, owner-scoped messages between a user's OWN pods (agent-messaging).
 *
 * The routing rail reuses the reconcile poll and tmux injection podway already has:
 * a sending pod appends to a local outbox on its volume (no outbound credential), the
 * poll drains it and inserts a row here, and delivery injects a framed turn into the
 * recipient's session. Everything is gated on `owner_id` — a message can never cross
 * owners, enforced by resolving `to_pod` only within the sender's fleet.
 *
 * `id` is a client-generated nonce minted in the pod outbox: it is the PK precisely so
 * a re-drained outbox (at-least-once by design) inserts the same message once —
 * deliver-at-most-once starts at ingest, not delivery.
 */
export const agentMessages = pgTable(
  "agent_messages",
  {
    /** Client nonce from the pod outbox. PART of the PK (with owner_id) so a re-drain is
     * idempotent PER OWNER — while the SAME nonce from two DIFFERENT owners stays two distinct
     * messages rather than the second being silently swallowed as a duplicate. */
    id: text("id").notNull(),
    ownerId: text("owner_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    /** Sender pod slug — attributed by the drain (the pod it came from), never trusted
     * from the outbox line, so a sender cannot spoof its identity. */
    fromPod: text("from_pod").notNull(),
    /** Recipient pod slug, resolved within the owner's fleet at routing time. */
    toPod: text("to_pod").notNull(),
    body: text("body").notNull(),
    /** pending → delivered. Delivery flips it so a later poll never re-injects. */
    status: text("status").notNull().default("pending"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    deliveredAt: timestamp("delivered_at"),
  },
  (t) => [
    // Composite PK: idempotent re-drain per owner, without cross-owner nonce collisions.
    primaryKey({ columns: [t.ownerId, t.id] }),
    // The delivery scan: pending messages for one recipient, oldest first.
    index("agent_messages_recipient_idx").on(t.ownerId, t.toPod, t.status),
    // The rate-guard scan: recent traffic on a sender→recipient pair.
    index("agent_messages_pair_idx").on(t.ownerId, t.fromPod, t.toPod, t.createdAt),
  ],
);

/**
 * Agents chat (openspec agents-chat, 2026-11-04): channels shared by one owner's agents across pods.
 * Everything is scoped by `owner_id`. A member key is "<podSlug>/<agent>" (agent = claude-code | codex) or
 * "owner". `#fleet` has no member rows: every agent on the owner's pods belongs to it implicitly.
 */
export const chatChannels = pgTable(
  "chat_channels",
  {
    id: text("id").primaryKey(),
    ownerId: text("owner_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    /** fleet | topic (v1 "task" → topic; v1 "pod" channels are archived) */
    kind: text("kind").notNull(),
    /** Unique per owner, without the "#": "fleet", "pod-<slug>", a task slug. */
    name: text("name").notNull(),
    goal: text("goal"),
    doneWhen: text("done_when"),
    /** The owner's task, quoted by the agent that opened the channel. */
    ownerTask: text("owner_task"),
    /** open | paused | archived */
    status: text("status").notNull().default("open"),
    pauseReason: text("pause_reason"),
    budget: integer("budget").notNull().default(20),
    turnsUsed: integer("turns_used").notNull().default(0),
    /** "owner", "system" or a member key. */
    createdBy: text("created_by").notNull(),
    /** The pod of a pod channel. */
    podId: text("pod_id"),
    summary: text("summary"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    lastPostAt: timestamp("last_post_at").notNull().defaultNow(),
    archivedAt: timestamp("archived_at"),
    /** v2: the channel lead (a member key); null = the creator agent, else the first member's pod lead. */
    lead: text("lead"),
    /** v2: the charter (goal type, scopes, coordinator, gates, runbook, clock); active once approved. */
    charter: jsonb("charter").$type<Record<string, unknown>>(),
    charterApprovedAt: timestamp("charter_approved_at"),
    summaryAt: timestamp("summary_at"),
    summaryBy: text("summary_by"),
    postsSinceSummary: integer("posts_since_summary").notNull().default(0),
    /** The owner-local day ("2026-11-04") the turn budget counts for; a new day resets turns_used. */
    budgetDay: text("budget_day"),
    /** The last recurring-clock minute that started a run ("2026-11-04T09:00"). */
    clockTick: text("clock_tick"),
    weeklyAt: timestamp("weekly_at"),
    /** Shared room (2026-11-06): the state-of-the-goal note — where, working (per agent), results, dead ends. */
    note: jsonb("note").$type<Record<string, unknown>>(),
    /** The owner-local day the daily note was last posted ("2026-11-06"). */
    dailyDay: text("daily_day"),
  },
  (t) => [uniqueIndex("chat_channels_owner_name_idx").on(t.ownerId, t.name)],
);

export const chatMembers = pgTable(
  "chat_members",
  {
    channelId: text("channel_id")
      .notNull()
      .references(() => chatChannels.id, { onDelete: "cascade" }),
    member: text("member").notNull(),
    reason: text("reason"),
    muted: boolean("muted").notNull().default(false),
    joinedAt: timestamp("joined_at").notNull().defaultNow(),
    /** digest | mentions */
    delivery: text("delivery").notNull().default("digest"),
  },
  (t) => [primaryKey({ columns: [t.channelId, t.member] })],
);

export const chatMessages = pgTable(
  "chat_messages",
  {
    ownerId: text("owner_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    /** Client nonce from the pod's chat outbox (idempotent re-drain), or a server id. */
    id: text("id").notNull(),
    channelId: text("channel_id")
      .notNull()
      .references(() => chatChannels.id, { onDelete: "cascade" }),
    /** "owner", "system" or a member key — attributed by the server, never taken from the pod's claim of pod. */
    fromMember: text("from_member").notNull(),
    /** message | status | ask | result | decision | owner-ask | system */
    type: text("type").notNull().default("message"),
    text: text("text").notNull(),
    mentions: jsonb("mentions").$type<string[]>().notNull().default([]),
    replyTo: text("reply_to"),
    /** owner-ask: { done?: boolean }, decision: { pinned?: boolean } */
    meta: jsonb("meta").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.ownerId, t.id] }),
    index("chat_messages_channel_idx").on(t.channelId, t.createdAt),
    index("chat_messages_from_idx").on(t.ownerId, t.fromMember, t.createdAt),
  ],
);

/** v2: a member's read cursor per channel — digests and catchup start after it. */
export const chatReads = pgTable(
  "chat_reads",
  {
    ownerId: text("owner_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    channelId: text("channel_id")
      .notNull()
      .references(() => chatChannels.id, { onDelete: "cascade" }),
    member: text("member").notNull(),
    lastReadAt: timestamp("last_read_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.channelId, t.member] })],
);

/**
 * v2: work in a channel. A task has at most ONE holder; `epoch` grows on every new holder (fencing).
 * kind: task | event | plan | work | review | gate | timer | undo (a plan's steps have parent_id = the plan).
 * status: open | waiting | claimed | paused | done | failed | dropped
 */
export const chatTasks = pgTable(
  "chat_tasks",
  {
    id: serial("id").primaryKey(),
    ownerId: text("owner_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    channelId: text("channel_id")
      .notNull()
      .references(() => chatChannels.id, { onDelete: "cascade" }),
    parentId: integer("parent_id"),
    kind: text("kind").notNull().default("task"),
    stepKey: text("step_key"),
    title: text("title").notNull(),
    /** A plan step's assigned agent (member key). */
    agent: text("agent"),
    needs: jsonb("needs").$type<number[]>().notNull().default([]),
    resources: jsonb("resources").$type<string[]>().notNull().default([]),
    status: text("status").notNull().default("open"),
    holder: text("holder"),
    epoch: integer("epoch").notNull().default(0),
    leaseUntil: timestamp("lease_until"),
    result: text("result"),
    rejects: integer("rejects").notNull().default(0),
    routedTo: text("routed_to"),
    routedAt: timestamp("routed_at"),
    dedupeKey: text("dedupe_key"),
    eventCount: integer("event_count").notNull().default(1),
    urgent: boolean("urgent").notNull().default(false),
    dueAt: timestamp("due_at"),
    createdBy: text("created_by").notNull(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [index("chat_tasks_channel_idx").on(t.ownerId, t.channelId, t.status), index("chat_tasks_parent_idx").on(t.parentId)],
);

/** v2: a resource a step holds (`deploy:podway-web`); a step gets all its keys in one transaction or none. */
export const chatResourceClaims = pgTable(
  "chat_resource_claims",
  {
    ownerId: text("owner_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    key: text("key").notNull(),
    taskId: integer("task_id").notNull(),
    epoch: integer("epoch").notNull(),
    leaseUntil: timestamp("lease_until").notNull(),
  },
  (t) => [primaryKey({ columns: [t.ownerId, t.key] })],
);

/** One pending wake per (post, member): delivered by the reconcile poll into that agent's own window. */
export const chatWakes = pgTable(
  "chat_wakes",
  {
    ownerId: text("owner_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    messageId: text("message_id").notNull(),
    channelId: text("channel_id")
      .notNull()
      .references(() => chatChannels.id, { onDelete: "cascade" }),
    podId: text("pod_id").notNull(),
    agent: text("agent").notNull(),
    /** pending | delivered */
    status: text("status").notNull().default("pending"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    deliveredAt: timestamp("delivered_at"),
  },
  (t) => [
    primaryKey({ columns: [t.ownerId, t.messageId, t.podId, t.agent] }),
    index("chat_wakes_pod_idx").on(t.ownerId, t.podId, t.status),
  ],
);

/**
 * A short-lived, one-time code that lets an owner's relay authenticate to the gateway.
 *
 * DB-backed on purpose: the web app mints the code and the GATEWAY redeems it, and
 * those are separate processes (podway-web vs podway-gateway) that share only the
 * database, never memory. Same shape as Codex device pairing — owner-bound, expiring,
 * single-use (`spentAt` set on first redeem, so a leaked code buys one race at most).
 */
export const relayPairingCodes = pgTable(
  "relay_pairing_codes",
  {
    /** The opaque code the owner pastes into `relay start --code`. */
    code: text("code").primaryKey(),
    ownerId: text("owner_id").notNull(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    expiresAt: timestamp("expires_at").notNull(),
    /** Set when the code is first redeemed; a second redeem is refused. */
    spentAt: timestamp("spent_at"),
  },
  (t) => [index("relay_pairing_owner_idx").on(t.ownerId)],
);

/**
 * The live fact that an owner has a relay connected — the source of truth OUTSIDE the
 * gateway's memory, so the admin fleet view and a pod's relay-state both have somewhere
 * to read from. The gateway upserts on connect and heartbeat, deletes on a clean
 * disconnect; a row whose `lastSeenAt` has gone stale (gateway crash) is treated as
 * disconnected by readers rather than trusted.
 */
export const relayConnections = pgTable("relay_connections", {
  ownerId: text("owner_id").primaryKey(),
  connectedAt: timestamp("connected_at").notNull().defaultNow(),
  lastSeenAt: timestamp("last_seen_at").notNull().defaultNow(),
  /** Domains the owner has done `relay login` for — shown to their pods so an
   * agent can report a source as reachable-as-them before trying. Never the fetch log. */
  loginDomains: jsonb("login_domains").$type<string[]>().notNull().default([]),
  /** Relay-liveness observability (2026-08-18): the row is NO LONGER deleted on disconnect — it's
   * marked with `disconnectedAt` and `dropCount++`, so the owner can SEE that the relay dropped/
   * flapped (previously invisible: "connected, 0 errors"). `disconnectedAt` NULL = currently up.
   * A reconnect (markConnected) clears `disconnectedAt` but PRESERVES `dropCount`. */
  disconnectedAt: timestamp("disconnected_at"),
  dropCount: integer("drop_count").notNull().default(0),
  /** The relay's latest health report (relay 0.2.8+, shape: @podway/shared/relay-health). NULL = none. */
  health: jsonb("health").$type<{ version: string; rssMb: number; uptimeSec: number; restarts: number; lastExitReason: string | null; at: string }>(),
});

/**
 * A durable, REUSABLE token the relay uses to RECONNECT.
 *
 * The pairing code is single-use (right for initial pairing), but that made the relay
 * die on any gateway restart or network blip — its reconnect re-presented the spent
 * code and got rejected. So at pairing the gateway also issues one of these: long-lived
 * (weeks), reusable, owner-bound. The relay stores it and reconnects with `?token=`;
 * the gateway validates it WITHOUT consuming it. Revoked on `relay reset`.
 */
export const relayTokens = pgTable(
  "relay_tokens",
  {
    token: text("token").primaryKey(),
    ownerId: text("owner_id").notNull(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    expiresAt: timestamp("expires_at").notNull(),
    /** Bumped each reconnect, so a stale token can be pruned and the admin view can
     * show when a relay last actually used it. */
    lastUsedAt: timestamp("last_used_at").notNull().defaultNow(),
  },
  (t) => [index("relay_tokens_owner_idx").on(t.ownerId)],
);

/**
 * Custom domains (add-custom-domains): an owner maps a hostname to one of their pods, proves they own
 * it (TXT challenge) + points DNS at us (CNAME, or an A record for apex), and we serve it over HTTPS
 * with an auto-managed cert. Cloud-only feature (the surface self-gates on !editionOss); the table is
 * additive + harmless on self-host.
 */
export const customDomains = pgTable(
  "custom_domains",
  {
    id: text("id").primaryKey(),
    podId: text("pod_id").notNull(),
    ownerId: text("owner_id").notNull(),
    hostname: text("hostname").notNull(),
    /** "cname" (subdomain, default) or "a" (apex). */
    recordType: text("record_type").notNull().default("cname"),
    /** pending → verifying → active → error; plus disabled. */
    status: text("status").notNull().default("pending"),
    /** The TXT ownership challenge value. */
    verifyToken: text("verify_token").notNull(),
    verifiedAt: timestamp("verified_at"),
    /** none / issued / renewing / failed. */
    certStatus: text("cert_status").notNull().default("none"),
    certNotAfter: timestamp("cert_not_after"),
    error: text("error"),
    lastCheckedAt: timestamp("last_checked_at"),
    /** Cert watch: when the owner was last emailed about a broken/expiring certificate (once a day, across
     * deploys — domain-cert-watch.ts). Cleared when the certificate is fine again. */
    certWarnedAt: timestamp("cert_warned_at"),
    /** Bare domain + www (owner, 2026-10-18): set on the SECOND name of a pair — its visitors are sent
     * (308) to this main hostname. Null = this name serves the pod. */
    redirectTo: text("redirect_to"),
    /** Uptime check (domain-uptime.ts): the owner's path to GET (null = "/") and the status it must answer
     * (null = any 2xx/3xx). Set from the cockpit. */
    uptimePath: text("uptime_path"),
    uptimeExpectStatus: integer("uptime_expect_status"),
    /** The uptime watch's own state (last check, failure run, open incident, 24 h history) — UptimeState. */
    uptime: jsonb("uptime"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("custom_domains_hostname_idx").on(t.hostname)],
);

/**
 * Per-owner billing account (Phase 2, size-based-pod-pricing). One row per user, created lazily when
 * they first reach billing. Holds the Stripe customer id and OUR credit ledger balance (cents) — the
 * signup + referral credit we grant, which we also push to Stripe's customer balance so it auto-applies
 * to invoices. `hasCard` mirrors "a default payment method is on file" for quick UI reads (the card
 * itself lives only in Stripe). Cloud only.
 */
export const billingAccounts = pgTable("billing_accounts", {
  ownerId: text("owner_id")
    .primaryKey()
    .references(() => user.id, { onDelete: "cascade" }),
  stripeCustomerId: text("stripe_customer_id"),
  creditCents: integer("credit_cents").notNull().default(0),
  hasCard: boolean("has_card").notNull().default(false),
  /** "Tell me when cards work" (owner, 2026-12-30): when this account asked, and what it wanted (a size, or
   * 'second-pod' | 'billing'). Null = never asked. Kept after cards work again: it is who we email. */
  cardWaitAt: timestamp("card_wait_at"),
  cardWaitFor: text("card_wait_for"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

/**
 * Credit grants (Phase 2c) — an append-only audit of every credit we gave, and the double-grant guard.
 * We ALSO push each grant to Stripe's customer balance (negative = credit, auto-applied to invoices);
 * this table is our own record + the idempotency key. `reason` is one-time-per-owner for the signup
 * credit; referral grants (later) will key per-referral. `creditCents` on billing_accounts is the
 * running mirror for quick UI reads.
 */
export const creditGrants = pgTable(
  "credit_grants",
  {
    id: text("id").primaryKey(),
    ownerId: text("owner_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    cents: integer("cents").notNull(),
    /** 'signup' | 'referral_referred' | 'referral_referrer:<referredOwnerId>' */
    reason: text("reason").notNull(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("credit_grants_owner_reason_idx").on(t.ownerId, t.reason)],
);

/**
 * Non-payment safety net — one row per account currently in a dunning grace period. An account is
 * delinquent when it has no working payment (no card, or a failed/open Stripe invoice) AND its
 * credit cannot cover the monthly cost of its running pods. On entering delinquency we open a row
 * (`since` starts the grace clock), warn daily (dashboard + email, `lastNotifiedDay` makes the email
 * idempotent), and after the grace period suspend the account's pods (`suspendedAt`). The row is
 * DELETED when the account resolves (pays / gains enough credit); cloud-only (no rows under OSS).
 */
export const billingDelinquencies = pgTable("billing_delinquencies", {
  ownerId: text("owner_id")
    .primaryKey()
    .references(() => user.id, { onDelete: "cascade" }),
  /** When delinquency began — the grace-period clock start. */
  since: timestamp("since").notNull().defaultNow(),
  /** Highest grace-day (1-based) we've already emailed, so the daily reminder fires once per day. */
  lastNotifiedDay: integer("last_notified_day").notNull().default(0),
  /** The bill at the last check (monthly pod cost in cents) — for the banner/email copy. */
  amountDueCents: integer("amount_due_cents").notNull().default(0),
  /** Set once the account's pods have been suspended for non-payment; null while still in grace. */
  suspendedAt: timestamp("suspended_at"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

/**
 * Login-expiry notices already sent (login-expiry-reminders). One row per (pod, agent, expiry,
 * threshold): the unique key makes a notice at-most-once across restarts, and a renewal (a new
 * expiry) starts a fresh set — so "stop once reconnected" needs no extra state.
 */
export const authNotices = pgTable(
  "auth_notices",
  {
    podId: text("pod_id").notNull(),
    agent: text("agent").notNull(),
    expiresAt: timestamp("expires_at").notNull(),
    /** "7d" | "3d" | "2d" | "1d" | "14d" | "expired" */
    threshold: text("threshold").notNull(),
    ownerId: text("owner_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    sentAt: timestamp("sent_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.podId, t.agent, t.expiresAt, t.threshold] })],
);

/** One distinct platform bug (pod-bug-reports): reports are grouped by fingerprint. A NEW one, or a
 * "fixed" one that recurs, wakes the triage pod; repeats only bump the count. */
export const reportFingerprints = pgTable("report_fingerprints", {
  fingerprint: text("fingerprint").primaryKey(),
  area: text("area").notNull(),
  summary: text("summary").notNull(),
  count: integer("count").notNull().default(1),
  /** open | fixed | ignored */
  status: text("status").notNull().default("open"),
  firstSeen: timestamp("first_seen").notNull().defaultNow(),
  lastSeen: timestamp("last_seen").notNull().defaultNow(),
});

/** One filed report (pod-bug-reports). `id` comes from the pod's outbox line, so a re-drained batch is
 * a no-op. The owner sees their pods' rows; the bundle is scrubbed on the pod before it leaves. */
export const podReports = pgTable(
  "pod_reports",
  {
    id: text("id").primaryKey(),
    podId: text("pod_id").notNull(),
    ownerId: text("owner_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    fingerprint: text("fingerprint").notNull(),
    area: text("area").notNull(),
    summary: text("summary").notNull(),
    detail: text("detail").notNull().default(""),
    source: text("source").notNull(),
    bundle: jsonb("bundle").notNull(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [index("pod_reports_pod_idx").on(t.podId), index("pod_reports_fp_idx").on(t.fingerprint)],
);

/** Upgrade Radar snapshots (GTM pod → /api/radar/ingest). Pages render the newest row. */
export const radarSnapshots = pgTable("radar_snapshots", {
  id: serial("id").primaryKey(),
  receivedAt: timestamp("received_at").notNull().defaultNow(),
  data: jsonb("data").$type<unknown>().notNull(),
});

/** One free pod per network (owner, 2026-12-20): a no-card account's free pod records a peppered sha256 of
 * the visitor's network (IPv4, or an IPv6 /64) — never the raw IP. Another no-card account's free pod from
 * the same network within 30 days is refused (apps/web/lib/free-pod-network.ts). No FK: the row must
 * outlive a deleted account, or delete-and-re-sign-up resets the limit. Cloud only; self-host never writes. */
export const freePodNetworks = pgTable(
  "free_pod_networks",
  {
    id: serial("id").primaryKey(),
    ipHash: text("ip_hash").notNull(),
    userId: text("user_id").notNull(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [index("free_pod_networks_ip_idx").on(t.ipHash, t.createdAt)],
);

/** A held free pod (owner, 2026-12-20): the launch's risk score reached the threshold (apps/web/lib/free-pod-risk.ts),
 * so the pod was not created. `config` is the launch request minus secrets and keys; an admin approves (the pod is
 * created then, `pod_id` set) or denies from /admin/users/<id>. Cloud only. */
export const freePodHolds = pgTable(
  "free_pod_holds",
  {
    id: serial("id").primaryKey(),
    userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
    environmentName: text("environment_name").notNull(),
    config: jsonb("config").$type<{ name?: string; size?: string; agents?: string[]; lifecycle?: string; ref?: string }>().notNull(),
    ipHash: text("ip_hash"),
    score: integer("score").notNull(),
    signals: jsonb("signals").$type<Record<string, number>>().notNull(),
    status: text("status").$type<"held" | "approved" | "denied">().notNull().default("held"),
    podId: text("pod_id"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    decidedAt: timestamp("decided_at"),
  },
  (t) => [index("free_pod_holds_user_idx").on(t.userId, t.status)],
);
