import { expect, type Locator, type Page } from "@playwright/test";
import { USERS, DB } from "./users";
import { WEB_PORT } from "./ports";

type UserKey = keyof typeof USERS;

/**
 * The connect walkthrough is now a PER-USER, once-ever thing (not per-pod). Tests share a
 * fixed "approved" user, so once ANY test has let the tour auto-mark itself seen, later
 * tests that need it to appear would find it already dismissed. Clear the flag directly in
 * the test DB to isolate a test that depends on the tour showing.
 */
export async function resetWalkthroughSeen(email: string): Promise<void> {
  const { Client } = await import("pg");
  // Read the RUN'S ACTUAL database url, never a hardcoded one. With an ephemeral Postgres
  // container the host port is random, so the old `DB.url` constant (localhost:54329) pointed at
  // nothing: this threw `ECONNREFUSED 127.0.0.1:54329` on every CI run and failed
  // cockpit.spec.ts's walkthrough test — the "e2e flake" that blocked PR #49. Same pattern the
  // other state-reading helpers below already use.
  const { readFileSync } = await import("node:fs");
  const path = await import("node:path");
  const state = JSON.parse(
    readFileSync(path.join(process.cwd(), ".e2e-state.json"), "utf8"),
  ) as { dbUrl?: string };
  if (!state.dbUrl) throw new Error("e2e state has no dbUrl — is global-setup current?");
  const c = new Client({ connectionString: state.dbUrl });
  await c.connect();
  try {
    await c.query(`UPDATE "user" SET walkthrough_seen_at = NULL WHERE email = $1`, [email]);
  } finally {
    await c.end();
  }
}

/** Backdate a pod's creation time (e.g. to test that an OLD pod never re-enters first-time setup). */
export async function agePod(slug: string, hours: number): Promise<void> {
  const { Client } = await import("pg");
  const { readFileSync } = await import("node:fs");
  const path = await import("node:path");
  const state = JSON.parse(readFileSync(path.join(process.cwd(), ".e2e-state.json"), "utf8")) as { dbUrl?: string };
  if (!state.dbUrl) throw new Error("e2e state has no dbUrl — is global-setup current?");
  const c = new Client({ connectionString: state.dbUrl });
  await c.connect();
  try {
    await c.query(`UPDATE pods SET created_at = now() - make_interval(hours => $2) WHERE id = $1`, [slug, hours]);
  } finally {
    await c.end();
  }
}

/** A pod's custom domain as the gateway's poller leaves it an hour after a failed DNS check: old + in
 *  `error` with the reason (the e2e stack runs no poller; the transition itself is a control-plane test). */
export async function failPodDomain(slug: string, error: string, status: "error" | "verifying" = "error"): Promise<void> {
  const { Client } = await import("pg");
  const { readFileSync } = await import("node:fs");
  const path = await import("node:path");
  const state = JSON.parse(readFileSync(path.join(process.cwd(), ".e2e-state.json"), "utf8")) as { dbUrl?: string };
  if (!state.dbUrl) throw new Error("e2e state has no dbUrl — is global-setup current?");
  const c = new Client({ connectionString: state.dbUrl });
  await c.connect();
  try {
    await c.query(`UPDATE custom_domains SET status = $3, error = $2, created_at = now() - interval '2 hours' WHERE pod_id = $1`, [slug, error, status]);
  } finally {
    await c.end();
  }
}

/**
 * Seed a DURABLE account-level GitHub connection for a user (global-github-connection): the cockpit
 * add-repo wizard and Settings card read this. The token is encrypted with the e2e's fixed
 * PODWAY_CRED_KEY so getConnectionToken can decrypt it (which listRepos requires before it returns the
 * PODWAY_FAKE_GITHUB_REPOS). The real OAuth/device flow can't run headless, so this is how a test
 * arrives at "connected".
 */
export async function connectGithubAccount(email: string): Promise<void> {
  const { Client } = await import("pg");
  const { encryptSecret } = await import("@podway/shared/crypto");
  const { readFileSync } = await import("node:fs");
  const path = await import("node:path");
  const state = JSON.parse(readFileSync(path.join(process.cwd(), ".e2e-state.json"), "utf8")) as { dbUrl?: string };
  if (!state.dbUrl) throw new Error("e2e state has no dbUrl — is global-setup current?");
  const key = Buffer.from("AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=", "base64"); // the e2e PODWAY_CRED_KEY
  const c = new Client({ connectionString: state.dbUrl });
  await c.connect();
  try {
    const u = await c.query(`SELECT id FROM "user" WHERE email = $1`, [email]);
    const userId = u.rows[0]?.id as string | undefined;
    if (!userId) throw new Error(`connectGithubAccount: no user ${email}`);
    await c.query(`DELETE FROM github_connections WHERE user_id = $1`, [userId]);
    await c.query(
      `INSERT INTO github_connections (user_id, token_enc, login, connected_at, expires_at) VALUES ($1,$2,$3,now(),NULL)`,
      [userId, encryptSecret("e2e-token", key), "octocat"],
    );
  } finally {
    await c.end();
  }
}

/** Seed a stored Cloudflare connection for a test user (cloudflare-stay-connected) — the real OAuth consent
 * can't run headless. The token is fake; DNS calls go to e2e/fake-cloudflare.ts. */
export async function connectCloudflareAccount(email: string): Promise<void> {
  const { Client } = await import("pg");
  const { encryptSecret } = await import("@podway/shared/crypto");
  const { readFileSync } = await import("node:fs");
  const path = await import("node:path");
  const state = JSON.parse(readFileSync(path.join(process.cwd(), ".e2e-state.json"), "utf8")) as { dbUrl?: string };
  if (!state.dbUrl) throw new Error("e2e state has no dbUrl — is global-setup current?");
  const key = Buffer.from("AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=", "base64"); // the e2e PODWAY_CRED_KEY
  const c = new Client({ connectionString: state.dbUrl });
  await c.connect();
  try {
    const u = await c.query(`SELECT id FROM "user" WHERE email = $1`, [email]);
    const userId = u.rows[0]?.id as string | undefined;
    if (!userId) throw new Error(`connectCloudflareAccount: no user ${email}`);
    await c.query(`DELETE FROM cloudflare_connections WHERE user_id = $1`, [userId]);
    await c.query(`INSERT INTO cloudflare_connections (user_id, access_enc) VALUES ($1,$2)`, [userId, encryptSecret("e2e-cf-token", key)]);
  } finally {
    await c.end();
  }
}

/**
 * Pre-record a cookie-consent choice so the banner never renders.
 *
 * It is a fixed, full-width bar pinned to the BOTTOM at z-50, so it genuinely intercepts
 * pointer events for anything beneath it — Playwright named it as the blocker on four
 * cockpit tests ("subtree intercepts pointer events"), which then failed as 90s click
 * timeouts pointing at innocent buttons. Every signed-in spec should run as a returning
 * visitor who has already chosen, which is exactly what this cookie represents.
 *
 * NOTE: nothing currently e2e-tests the banner itself, so this hides no coverage — but that
 * gap is real and worth its own spec (recorded in 0audit).
 */
export async function acceptCookies(page: Page): Promise<void> {
  // Match the shard's web port (global-setup offsets every port by PODWAY_E2E_SHARD * 20) so the
  // cookie's origin equals the page's — otherwise on shard >= 1 it wouldn't apply and the banner
  // would reappear and intercept clicks.
  const port = WEB_PORT;
  await page.context().addCookies([
    { name: "pb-cookie-consent", value: "granted", url: `http://localhost:${port}` },
  ]);
}

/**
 * Sign a test user in via the real email+password API (test-login mode). Uses
 * the page's request context so the session cookie lands in the browser. Signs
 * up on first use, signs in if the account already exists.
 */
/** One retry on a dropped connection: the CI dev server resets sockets under load (`read ECONNRESET` on
 * the very first sign-up POST, launch-config 2026-11-05). An HTTP error status is NOT retried. */
async function postOnce(page: Page, url: string, opts: Parameters<Page["request"]["post"]>[1]) {
  try {
    return await page.request.post(url, opts);
  } catch (e) {
    if (!/ECONNRESET|socket hang up|ECONNREFUSED/.test(String(e))) throw e;
    await new Promise((r) => setTimeout(r, 1_000));
    return page.request.post(url, opts);
  }
}

export async function login(page: Page, key: UserKey): Promise<void> {
  const u = USERS[key];
  // Send Origin like a browser does: a page that already set a cookie (the landing A/B or the first-touch
  // ref cookie) makes these calls "credentialed", and better-auth's CSRF check then needs Origin.
  const headers = { Origin: `http://localhost:${WEB_PORT}` };
  const signup = await postOnce(page, "/api/auth/sign-up/email", {
    data: { email: u.email, password: u.password, name: u.name },
    headers,
    failOnStatusCode: false,
  });
  if (!signup.ok()) {
    const signin = await postOnce(page, "/api/auth/sign-in/email", {
      data: { email: u.email, password: u.password },
      headers,
      failOnStatusCode: false,
    });
    if (!signin.ok()) {
      throw new Error(`test login failed for ${key}: ${signin.status()} ${await signin.text()}`);
    }
  }
  // AFTER the auth calls, never before: seeding a cookie first makes these requests
  // "credentialed", which trips better-auth's CSRF origin check — and `page.request` sends no
  // Origin header until the page has navigated. Setting it first turned 4 failures into 69,
  // all of them `403 MISSING_OR_NULL_ORIGIN`.
  await acceptCookies(page);
}

/**
 * Launch a pod through the wizard page (fake provider) and return its slug.
 * "Launch" on a tile links to /dashboard/pods/new?env=…; the wizard's "Launch
 * pod" creates it and then renders a /pods/<slug> web-terminal link.
 */
/** Open the Name it screen's "More options" (size + agents) if it is closed. */
export async function openMoreOptions(page: import("@playwright/test").Page): Promise<void> {
  const more = page.locator("details", { has: page.getByText("More options", { exact: true }) });
  if ((await more.getAttribute("open")) === null) await more.locator("summary").click();
}

export async function launchPod(
  page: import("@playwright/test").Page,
  env = "nextjs-starter",
  opts: { name?: string; agent?: string } = {},
): Promise<string> {
  const podName = opts.name ?? "e2e-pod";
  // Launch a NAMED environment. This used to click the first "Launch" link in the
  // catalog, which silently became `byo-project` once that env existed — and a BYO
  // env REQUIRES a repository, so "Create pod" stays disabled and every test that
  // launched a pod timed out. Nobody saw it because the suite couldn't run without
  // Docker (fixed 2026-07-29); a helper that depends on catalog ORDER is fragile by
  // construction, so it now asks for what it wants.
  await page.goto(`/dashboard/pods/new?env=${env}`);
  // The "Name it" screen (create-wizard-v1): one screen — name, the env's secrets, a closed "More
  // options" (size + agents), and "Create my pod". Non-BYO envs only, so there's no repo gate here.
  const nameInput = page.locator("#pod-name");
  // Every create path opens with a default name; set ours.
  await nameInput.fill(podName);
  const secretInputs = page.locator('input[data-secret-masked]');
  for (let i = 0; i < (await secretInputs.count()); i++) {
    await secretInputs.nth(i).fill("e2e-placeholder");
  }
  await page.getByRole("button", { name: /^create my pod$/i }).click();
  // Once the pod exists we navigate to its durable setup page — the slug is in
  // the URL, so state survives refresh/close/reopen. Wait for a REAL slug (not
  // the /new configure route it starts on).
  await page.waitForURL(
    (u) => /^\/dashboard\/pods\/[^/]+$/.test(u.pathname) && !u.pathname.endsWith("/new"),
    // The first pod-creating test in a run boots a cold in-process agent/gateway stack
    // and compiles the cockpit route — slow on a constrained pod. Generous budget.
    { timeout: 60_000 },
  );
  const slug = new URL(page.url()).pathname.split("/").pop();
  if (!slug) throw new Error(`no pod slug in setup URL: ${page.url()}`);
  // Set-up offers Claude only (owner, 2026-11-10), so a Codex-primary pod comes from the e2e-only switch.
  if (opts.agent && opts.agent !== "claude-code") {
    // Adding an agent needs the pod running, so retry while it provisions.
    await expect(async () => {
      const r = await page.request.post("/api/e2e/switch-agent", { data: { slug, agent: opts.agent } });
      expect(r.ok(), `switch to ${opts.agent}: ${r.status()}`).toBe(true);
    }).toPass({ timeout: 60_000 });
    await page.reload();
  }
  return slug;
}

/**
 * Wait until a freshly-launched pod is actually READY (the cockpit tab strip has
 * rendered). `launchPod` returns as soon as the cockpit URL commits, which can be while
 * the pod is still provisioning — before the fake provider has persisted its record —
 * so any follow-up that hits the provider (clone, admin action) can race "pod not found".
 * Call this first when the next step talks to the provider.
 */
export async function waitForPodReady(page: Page, slug: string): Promise<void> {
  await page.goto(`/dashboard/pods/${slug}?tab=settings`);
  await page
    .getByRole("tab", { name: /settings/i })
    .waitFor({ state: "visible", timeout: 60_000 });
}

/**
 * Make ONE pod report problems, without touching any other pod in the run.
 *
 * e2e runs specs in parallel against a single server, so anything process-wide
 * (an env var, a provider field) would leak across specs. The fake provider reads
 * per-pod health from a sidecar of its shared state file; this writes that file.
 * Pass `null` to make the pod healthy again.
 */
export async function scriptPodHealth(
  slug: string,
  health: {
    issues?: { id: string; severity: string; title: string; detail: string; fixable: boolean; agent?: string }[];
    doctor?: {
      checked: number;
      issues: { id: string; severity: string; title: string; detail: string; fixed: boolean; invasive?: boolean }[];
    };
    /** Claude login hard-expiry (ms) — set within ~7d to drive the "expiring soon · Reconnect" row. */
    expiresAt?: number | null;
    /** Claude's LIVE sign-in URL (what `claude /login` prints, gateway-scraped) — surfaces the wizard's
     * paste box for a RECONNECT on an already-authed agent, where the row-based record-auth-url no-ops. */
    claudeAuthUrl?: string | null;
    /** rc-reconnect-hardening 5.1: script the claude-code agent's RC lifecycle classification
     * directly (fake-provider.ts's podHealth() reads this straight through — the fake stack
     * doesn't run the real classifier), so a test can drive the cockpit through
     * active/recovering/down/login-required/unknown without a real pod-agent. */
    rcState?: "active" | "recovering" | "down" | "login-required" | "unknown";
    /** What `rcState` becomes after a scripted `/agent/rc-restore` call succeeds (see
     * fake-provider.ts's exec()) — lets a test prove the Restore-remote-control button's
     * click-through without a real broker to restore against. */
    rcRestoreTo?: "active" | "recovering" | "down" | "login-required" | "unknown";
    /** Claude's live activity (busy | shell | idle | waiting) and an idle Claude's background tasks. */
    agentStatus?: string;
    agentBackgroundTasks?: number;
    /** Is anything answering on the app port (the preview card's "starting" vs live states). */
    appListening?: boolean;
    /** Codex: signed in, its live sign-in value, remote control on (fake-provider.ts). */
    codexAuthed?: boolean;
    codexAuthUrl?: string | null;
    codexRcActive?: boolean;
    /** The link the fake pod prints once a Codex relogin reaches it (fake-provider exec). */
    codexAuthUrlOnRelogin?: string;
    codexDeviceCodeOnRelogin?: string;
    /** Codex's classified sign-in state, verbatim (a relogin clears it). */
    codexAuthState?: { state: string; reason?: string };
    /** Claude's classified sign-in state, verbatim (fake-provider.ts): signed in after a paste, an ended login… */
    claudeAuthState?: { state: string; reason?: string };
    /** What every agent reports as `connected`: false = the pod starts it only when asked. */
    connected?: boolean;
    /** The link the fake pod prints once a Claude relogin reaches it (fake-provider exec). */
    claudeAuthUrlOnRelogin?: string;
    /** The fake teardown fails, so Delete's error path can be driven. */
    destroyFails?: boolean;
    rebuildFails?: boolean;
  } | null,
): Promise<void> {
  const { readFileSync, writeFileSync } = await import("node:fs");
  const path = await import("node:path");
  const state = JSON.parse(
    readFileSync(path.join(process.cwd(), ".e2e-state.json"), "utf8"),
  ) as { fakeStateFile?: string };
  if (!state.fakeStateFile) throw new Error("e2e state has no fakeStateFile — is global-setup current?");
  const file = `${state.fakeStateFile}.health.json`;
  let all: Record<string, unknown> = {};
  try {
    all = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
  } catch {
    /* first writer */
  }
  if (health === null) delete all[slug];
  else all[slug] = health;
  writeFileSync(file, JSON.stringify(all));
}

/**
 * Script a pod's fake GitHub-connection + workspace-emptiness (same sidecar as
 * {@link scriptPodHealth}, merged so both can be set). The real device flow can't run
 * headless, so this is how e2e reaches the "connected → choose repo → clone" step —
 * and, with `workEmpty: false`, the confirmed overwrite path.
 */
export async function scriptPodGithub(
  slug: string,
  patch: { gh?: boolean; workEmpty?: boolean },
): Promise<void> {
  const { readFileSync, writeFileSync } = await import("node:fs");
  const path = await import("node:path");
  const state = JSON.parse(
    readFileSync(path.join(process.cwd(), ".e2e-state.json"), "utf8"),
  ) as { fakeStateFile?: string };
  if (!state.fakeStateFile) throw new Error("e2e state has no fakeStateFile — is global-setup current?");
  const file = `${state.fakeStateFile}.health.json`;
  let all: Record<string, Record<string, unknown>> = {};
  try {
    all = JSON.parse(readFileSync(file, "utf8")) as Record<string, Record<string, unknown>>;
  } catch {
    /* first writer */
  }
  all[slug] = { ...(all[slug] ?? {}), ...patch };
  writeFileSync(file, JSON.stringify(all));
}

/** Script a pod's CPU/disk on /healthz (same per-pod sidecar). `null` = a pod-agent that does not report
 * it yet (older bundle) → the admin list shows "—". */
export async function scriptPodUsage(
  slug: string,
  usage: { cpuPct: number; homeUsedMb: number; homeTotalMb: number; rootUsedMb: number | null; rootTotalMb: number | null } | null,
): Promise<void> {
  await scriptPodGithub(slug, { usage } as never); // same merge-into-sidecar write
}

/**
 * Script the secrets an agent has "asked for" from inside a pod (same per-pod sidecar),
 * so the cockpit's agent-request callout can be exercised without a real running agent.
 */
export async function scriptPodSecretRequests(
  slug: string,
  requests: { key: string; description: string; at: string }[],
): Promise<void> {
  await scriptPodGithub(slug, { secretRequests: requests } as never);
}

/** Seed one bug-report fingerprint (for /admin/reports). */
export async function seedReport(fp: string, summary: string, area = "cli", count = 1): Promise<void> {
  const { Client } = await import("pg");
  const { readFileSync } = await import("node:fs");
  const path = await import("node:path");
  const { dbUrl } = JSON.parse(readFileSync(path.join(process.cwd(), ".e2e-state.json"), "utf8")) as { dbUrl: string };
  const c = new Client({ connectionString: dbUrl });
  await c.connect();
  try {
    await c.query(
      `INSERT INTO report_fingerprints (fingerprint, area, summary, count, status) VALUES ($1,$2,$3,$4,'open')
       ON CONFLICT (fingerprint) DO UPDATE SET status = 'open'`,
      [fp, area, summary, count],
    );
  } finally {
    await c.end();
  }
}

/** Pin this browser context to one homepage A/B arm (landing-computer-default-2026-11), for tests
 * that assert one landing's content; arm-neutral tests should NOT pin, so they cover both arms. */
export async function pinLandingArm(
  context: import("@playwright/test").BrowserContext,
  baseURL: string,
  arm: "agent-computer" | "selfhost" | "business",
): Promise<void> {
  await context.addCookies([
    { name: "pb_landing_computer_default_variant", value: arm, url: baseURL },
    { name: "pb_landing_visitor", value: "visitor_e2e0000000000000", url: baseURL },
  ]);
}

/** Set a pod's recorded disk size (e.g. an older pod created before its tier's disk grew). */
export async function setPodDiskGb(slug: string, gb: number): Promise<void> {
  const { Client } = await import("pg");
  const { readFileSync } = await import("node:fs");
  const path = await import("node:path");
  const state = JSON.parse(readFileSync(path.join(process.cwd(), ".e2e-state.json"), "utf8")) as { dbUrl?: string };
  if (!state.dbUrl) throw new Error("e2e state has no dbUrl — is global-setup current?");
  const c = new Client({ connectionString: state.dbUrl });
  await c.connect();
  try {
    await c.query(`UPDATE pods SET disk_gb = $2 WHERE id = $1`, [slug, gb]);
  } finally {
    await c.end();
  }
}

/** As if the sweep had removed this suspended pod's machine (suspend-archive step 1). */
export async function dropPodMachine(slug: string): Promise<void> {
  const { Client } = await import("pg");
  const { readFileSync } = await import("node:fs");
  const path = await import("node:path");
  const state = JSON.parse(readFileSync(path.join(process.cwd(), ".e2e-state.json"), "utf8")) as { dbUrl?: string };
  if (!state.dbUrl) throw new Error("e2e state has no dbUrl — is global-setup current?");
  const c = new Client({ connectionString: state.dbUrl });
  await c.connect();
  try {
    await c.query(`UPDATE pods SET machine_dropped_at = now() WHERE id = $1`, [slug]);
  } finally {
    await c.end();
  }
}

/**
 * React's DEV-only hydration warning when the ONLY difference is a React useId value (`_R_…`) on an id/aria
 * attribute — a Radix menu/tab id. Measured 2026-11-05: the SERVER renders the same id on every load (75/75),
 * only the browser's first render sometimes differs (~4% of `next dev --turbopack` loads, 0/60 on `next start`).
 * It is a dev-server/React hydration race, not app code; any OTHER mismatch (text, class, element) still fails.
 */
export function isDevUseIdRace(text: string): boolean {
  if (!text.startsWith("A tree hydrated but some attributes of the server rendered HTML didn't match")) return false;
  // React's diff lines are "+" / "-" then deep indentation; the warning's own bullets are "- " + text.
  const diff = text.split("\n").filter((l) => /^[+-]\s{2,}\S/.test(l));
  return diff.length > 0 && diff.every((l) => /^[+-]\s+(id|aria-controls|aria-labelledby|aria-describedby|htmlFor|for)="[^"]*_R_[^"]*"$/.test(l));
}

/** Every page error and console error on `page` (all URLs), minus the dev-only useId race above. Assert with
 * `expect(errors, errors.join("\n")).toEqual([])` — this replaces counting the dev overlay's "N Issues", which
 * also counts that race and so flaked. */
export function trackPageErrors(page: Page, label = ""): string[] {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(`${label}pageerror: ${e.message}`));
  page.on("console", (m) => {
    if (m.type() === "error" && !isDevUseIdRace(m.text())) errors.push(`${label}console@${page.url()}: ${m.text()}`);
  });
  return errors;
}

/**
 * Wait until React has hydrated `locator`'s element, so an event sent to it reaches a handler.
 *
 * Under `next dev` on a loaded CI box the server HTML can sit on screen for seconds before React hydrates.
 * Playwright's actionability checks pass on that HTML (visible, enabled, stable), so a click or a dispatched
 * event in that window lands on an element with no handler and is silently lost: the fleet-update switch
 * stayed checked and the secrets paste staged nothing (CI, 2026-11-10/17). React stamps every hydrated host
 * element with a `__reactProps$…` key; its presence is the condition, not a guessed sleep.
 */
export async function waitForHydrated(locator: Locator, timeout = 30_000): Promise<void> {
  await expect
    .poll(() => locator.evaluate((el) => Object.keys(el).some((k) => k.startsWith("__reactProps$"))), { timeout })
    .toBe(true);
}

/** A connected GitHub account for `email` (mock token; repos come from the e2e GitHub stub). */
export async function seedGithubConnection(email: string): Promise<void> {
  const { readFileSync } = await import("node:fs");
  const path = await import("node:path");
  const { Client } = await import("pg");
  const { encryptSecret } = await import("@podway/shared/crypto");
  const state = JSON.parse(
    readFileSync(path.join(process.cwd(), ".e2e-state.json"), "utf8"),
  ) as { dbUrl?: string };
  if (!state.dbUrl) throw new Error("e2e state has no dbUrl — is global-setup current?");

  const client = new Client({ connectionString: state.dbUrl });
  await client.connect();
  try {
    const user = await client.query<{ id: string }>(`SELECT id FROM "user" WHERE email = $1`, [email]);
    if (!user.rows[0]) throw new Error(`no e2e user for ${email}`);
    await client.query(
      `INSERT INTO github_connections (user_id, token_enc, login, expires_at)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (user_id) DO UPDATE
       SET token_enc = EXCLUDED.token_enc, login = EXCLUDED.login, expires_at = EXCLUDED.expires_at`,
      [
        user.rows[0].id,
        encryptSecret("e2e-github-token", Buffer.alloc(32)),
        "octocat",
        new Date(Date.now() + 60 * 60 * 1000),
      ],
    );
  } finally {
    await client.end();
  }
}

/** Seed a CONNECTED relay (fresh heartbeat) with a health report and a reconnect token for a test user —
 * a real relay can't run in the e2e. Returns a query helper and a cleanup that removes the rows. */
export async function seedRelayConnection(
  email: string,
  health: { version: string; rssMb: number; uptimeSec: number; restarts: number; lastExitReason: string | null },
): Promise<{ tokens: () => Promise<number>; cleanup: () => Promise<void> }> {
  const { Client } = await import("pg");
  const { readFileSync } = await import("node:fs");
  const path = await import("node:path");
  const state = JSON.parse(readFileSync(path.join(process.cwd(), ".e2e-state.json"), "utf8")) as { dbUrl?: string };
  if (!state.dbUrl) throw new Error("e2e state has no dbUrl — is global-setup current?");
  const run = async <T>(fn: (c: InstanceType<typeof Client>) => Promise<T>): Promise<T> => {
    const c = new Client({ connectionString: state.dbUrl });
    await c.connect();
    try { return await fn(c); } finally { await c.end(); }
  };
  const userId = await run(async (c) => (await c.query(`SELECT id FROM "user" WHERE email = $1`, [email])).rows[0]?.id as string);
  if (!userId) throw new Error(`seedRelayConnection: no user ${email}`);
  const cleanup = () => run(async (c) => {
    await c.query(`DELETE FROM relay_connections WHERE owner_id = $1`, [userId]);
    await c.query(`DELETE FROM relay_tokens WHERE owner_id = $1`, [userId]);
  });
  await cleanup();
  await run(async (c) => {
    await c.query(
      `INSERT INTO relay_connections (owner_id, connected_at, last_seen_at, login_domains, health) VALUES ($1, now(), now() + interval '10 minutes', '[]', $2)`,
      [userId, JSON.stringify({ ...health, at: new Date().toISOString() })],
    );
    await c.query(`INSERT INTO relay_tokens (token, owner_id, created_at, expires_at, last_used_at) VALUES ($1, $2, now(), now() + interval '30 days', now())`, [`e2e-${userId}`, userId]);
  });
  return {
    tokens: () => run(async (c) => Number((await c.query(`SELECT count(*) FROM relay_tokens WHERE owner_id = $1`, [userId])).rows[0].count)),
    cleanup,
  };
}
