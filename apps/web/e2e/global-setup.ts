import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import path from "node:path";
import os from "node:os";
import { PostgreSqlContainer } from "@testcontainers/postgresql";
import { ADMIN_EMAILS, USERS } from "./users";

const STATE = path.join(process.cwd(), ".e2e-state.json");
// Ports per shard AND per CI runner, so shards and parallel runs never collide — see e2e/ports.ts.
import { WEB_PORT as PORT, AGENT_PORT, GATEWAY_PORT, CLOUDFLARE_FAKE_PORT, UNAUTHED_AGENT_PORT, PROD_WEB_PORT } from "./ports";
import { startFakeCloudflare } from "./fake-cloudflare";
const SECRET = "e2e-test-secret-not-a-real-secret";

/**
 * Boot the whole hermetic stack: ephemeral Postgres → migrate → live-terminal
 * stack (real pod-agent + gateway, in-process) → the Next server pointed at the
 * gateway. Teardown reverses it.
 */
export default async function globalSetup(): Promise<void> {
  // The in-process stack (below) holds pg pools whose sockets error when the
  // container goes away at teardown. Those are EventEmitter 'error' events that
  // crash the main process if unhandled. Swallow ONLY pg connection churn here
  // (test assertions run in worker processes, so this can't mask a failure).
  const isPgChurn = (e: unknown) => {
    const err = e as { message?: string; code?: string } | undefined;
    const msg = String(err?.message ?? e);
    // pg pool sockets erroring during teardown/navigation churn — plus the bare "aborted" (code
    // ECONNRESET) a client-closed request throws, whose MESSAGE is "aborted" not "ECONNRESET", so
    // the old message-only regex missed it and the rethrow crashed the runner before Playwright's
    // retry could absorb it (observed on a sharded run under load, 2026-09-08).
    return (
      /postmaster|terminating connection|ECONNRESET|ECONNABORTED|Connection terminated|read ECONN|aborted/i.test(msg) ||
      ["ECONNRESET", "ECONNABORTED", "EPIPE"].includes(err?.code ?? "")
    );
  };
  // The MAIN process (this file + the in-process gateway/pod-agent + the spawned Next server) never
  // runs test assertions — those run in Playwright's WORKER processes — so an uncaughtException /
  // unhandledRejection HERE is always infrastructure churn, never a test failure it could mask.
  // Under the 2-shard concurrent load, aborted connections reject with shapes a keyword filter can't
  // enumerate (ECONNRESET, a bare `aborted`, even `undefined`), and rethrowing ANY of them crashed a
  // run whose tests ALL passed (observed 2026-09-08: `throw undefined` mid-run → exit 1, and again at
  // teardown). So NEVER rethrow — swallow it; just LOG the ones that are not obvious churn, for visibility.
  process.on("uncaughtException", (e) => {
    if (!isPgChurn(e)) console.warn("[e2e] swallowed main-process uncaughtException:", e);
  });
  process.on("unhandledRejection", (e) => {
    if (!isPgChurn(e)) console.warn("[e2e] swallowed main-process unhandledRejection:", e);
  });

  // Postgres for the hermetic stack. testcontainers needs a container runtime, which
  // a Podway POD does not have — so the whole e2e suite was unrunnable exactly where
  // we develop (and CI skips e2e by design, so nothing ran it at all). PODWAY_E2E_PG
  // points at an already-running Postgres instead; we create a throwaway database on
  // it per run and drop it at teardown, so it stays as isolated as a container.
  const fakeStateFile = path.join(os.tmpdir(), `podway-e2e-fake-${process.pid}.json`);
  writeFileSync(fakeStateFile, "{}");
  process.env.PODWAY_FAKE_STATE_FILE = fakeStateFile; // the in-process stack reads it too
  // Keep fake Codex RC live so pairing/navigation regressions exercise the same ready state as a real
  // signed-in Codex pod. Individual health outcomes become per-pod scripted in the RC lifecycle suite.
  process.env.PODWAY_FAKE_CODEX_RC = "1";
  // The suite launches many pods as one non-admin user across a run; a real 4-slot cap
  // would block them. Lift it (the cap logic is unit-covered in control-plane).
  process.env.PODWAY_ACCOUNT_RAM_GB = process.env.PODWAY_ACCOUNT_RAM_GB ?? "100000";
  // Hermetic billing: a dev pod exports the owner's Stripe keys (test AND live) into every shell, and
  // the stack inherits process.env — so a LOCAL run billed through real Stripe test mode and took
  // paths CI never does (2026-10-05). Blank them: e2e is billing-off everywhere, like CI.
  for (const k of Object.keys(process.env)) if (k.startsWith("STRIPE_")) delete process.env[k];
  // A resize must APPEAR to take time, or the transient progress it drives ("stopping · Ns",
  // read-only settings) collapses before it can be observed — the fake box resizes instantly.
  // 20 s: every resize spec asserts the screen WHILE it runs; pod-progress opens a 2nd (phone) page ~4 s in,
  // and on CI a page load takes 2-6 s, so a 5 s resize was often over first (CI 2026-11-05; 3 s fails locally).
  process.env.PODWAY_FAKE_RESIZE_MS = process.env.PODWAY_FAKE_RESIZE_MS ?? "20000";
  // The in-process pod-agent starts a relay SOCKS proxy on 1080 by default. On the self-hosted CI
  // box (and when developing on a real pod) something already owns 1080 — a LIVE pod's agent, or a
  // concurrent run — so the bind fails and spams `relay_proxy_start_failed`, a source of e2e
  // contention. The suite never exercises the relay proxy, so DISABLE it: the agent treats port <= 0
  // as "don't start the proxy" (server.ts startRelayProxy), so there's no 1080 bind at all.
  process.env.PODWAY_RELAY_PROXY_PORT = process.env.PODWAY_RELAY_PROXY_PORT ?? "0";

  const externalPg = process.env.PODWAY_E2E_PG;
  let container: Awaited<ReturnType<PostgreSqlContainer["start"]>> | null = null;
  let url: string;
  let dropDb: (() => Promise<void>) | null = null;
  if (externalPg) {
    const { Client } = await import("pg");
    const dbName = `podway_e2e_${Date.now().toString(36)}`;
    const admin = new Client({ connectionString: externalPg });
    await admin.connect();
    await admin.query(`CREATE DATABASE ${dbName}`);
    await admin.end();
    url = new URL(externalPg).origin
      ? externalPg.replace(/\/[^/?]*(\?|$)/, `/${dbName}$1`)
      : externalPg;
    dropDb = async () => {
      const a = new Client({ connectionString: externalPg });
      await a.connect();
      await a.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
      await a.end();
    };
    console.log(`[e2e] using external Postgres → ${dbName}`);
  } else {
    container = await new PostgreSqlContainer("postgres:16-alpine").start();
    url = container.getConnectionUri();
  }

  const { migratePgUrl } = await import("@podway/db");
  await migratePgUrl(url);

  // Real pod-agent + gateway (kept on globalThis for teardown; same process).
  const { startTerminalStack } = await import("./stack");
  const stack = await startTerminalStack({
    dbUrl: url,
    secret: SECRET,
    agentPort: AGENT_PORT,
    gatewayPort: GATEWAY_PORT,
    environmentsRoot: path.join(process.cwd(), "..", "..", "environments"),
  });
  (globalThis as Record<string, unknown>).__e2eTerminalStack = stack;

  // Turbopack (fast-ship-loop D10): `next dev` compiles each route on first request, and with webpack that
  // compile was a large share of the suite (3 specs: 390 s webpack vs 236 s Turbopack, 2026-11-03).
  // cloudflare-stay-connected: the web server talks to this fake instead of api.cloudflare.com.
  await startFakeCloudflare(CLOUDFLARE_FAKE_PORT);
  const serverEnv: NodeJS.ProcessEnv = {
    ...process.env,
    PODWAY_DB: "pg",
    DATABASE_URL: url,
    PODWAY_TEST_LOGIN: "1",
    // Turns the radar ingest ON for the app-pages spec (40+ chars; the route refuses shorter).
    PODWAY_FAKE_PROVIDER: "1",
    // A deploymentId, as in production, so DeploymentWatch runs (it is off without one); a spec mocks
    // /api/version to play "a new deploy landed" (cockpit-keep-position.spec.ts).
    NEXT_DEPLOYMENT_ID: "e2e",
    // Sign-in codes go over HTTP to the pod-agent (not the terminal socket). Only a NO-SESSION pod signs
    // in, and the stack serves those from the UNAUTHED agent (stack.ts).
    PODWAY_FAKE_AGENT_INPUT: `http://127.0.0.1:${UNAUTHED_AGENT_PORT}`,
    // Render the preview card, so the cockpit e2e sees the REAL layout (it is a
    // big part of the page's height, and scroll behaviour depends on it).
    PODWAY_PREVIEW_BASE: "preview.e2e.test",
    // Quick (bundle) updates on: they only reach pods behind a "current" bundle row, which no spec has
    // but bulk-update.spec.ts (it seeds its own and removes it). Nothing is fetched — the fake applies it.
    PODWAY_BUNDLE_BASE_URL: "http://127.0.0.1:9/e2e-bundles",
    // Shared fake-provider state: the Next server and this stack are separate
    // processes and BOTH sweep for pending pods (see FakeProvider.stateFile).
    PODWAY_FAKE_STATE_FILE: fakeStateFile,
    PODWAY_FAKE_CODEX_RC: process.env.PODWAY_FAKE_CODEX_RC,
    PODWAY_FAKE_RESIZE_MS: process.env.PODWAY_FAKE_RESIZE_MS!,
    PODWAY_ACCOUNT_RAM_GB: process.env.PODWAY_ACCOUNT_RAM_GB!,
    // …except the ram-budget spec's own account, which keeps the real no-card budget (16 GB).
    PODWAY_E2E_TIGHT_RAM: `${USERS.ramcap.email}=16`,
    // Hand fake pods an RC link so the wizard reaches READY at once instead of
    // waiting out the 90s remote-control grace (see FakeProvider.sessionUrl).
    PODWAY_FAKE_SESSION_URL: "https://claude.ai/code/session_e2efake",
    // The fake "Add card" for app/dev-harness/create-after-card (billing is off in e2e: no Stripe).
    NEXT_PUBLIC_PODWAY_E2E_FAKE_CARD: "1",
    BETTER_AUTH_SECRET: SECRET,
    BETTER_AUTH_URL: `http://localhost:${PORT}`,
    // Enable the pod-secrets vault in the hermetic stack (32 zero bytes, base64) so
    // secret set/paste flows are testable — real deploys use a random key from Fly.
    PODWAY_CRED_KEY: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
    // A dummy GitHub OAuth client id so the add-GitHub wizard PAGE renders (its
    // device flow won't actually authorize — that's fine for layout checks).
    PODWAY_GITHUB_OAUTH_CLIENT_ID: "e2e-github-client",
    // Keep the connected-account launch flow hermetic: listRepos returns these only while
    // PODWAY_TEST_LOGIN is also set, so no browser test reaches the real GitHub API.
    // The /business hero's agreement writer returns a canned agreement (lib/landing-agreement.ts):
    // no browser test reaches OpenRouter.
    PODWAY_FAKE_AGREEMENT: "1",
    // The Google tag renders in dev only for a context with the pw_e2e_ga cookie, its script at this
    // unreachable address; consent.spec.ts routes it to the real gtag.js (components/google-analytics.tsx).
    PODWAY_E2E_GTAG_SRC: "http://127.0.0.1:9/gtag.js",
    // Cloudflare DNS goes to e2e/fake-cloudflare.ts (honored only with PODWAY_TEST_LOGIN). A dummy OAuth
    // client makes the wizard offer Connect; no test runs the real consent flow.
    PODWAY_FAKE_CLOUDFLARE_API: `http://127.0.0.1:${CLOUDFLARE_FAKE_PORT}`,
    CLOUDFLARE_OAUTH_CLIENT_ID: process.env.CLOUDFLARE_OAUTH_CLIENT_ID ?? "e2e-cf-client",
    CLOUDFLARE_OAUTH_CLIENT_SECRET: process.env.CLOUDFLARE_OAUTH_CLIENT_SECRET ?? "e2e-cf-secret",
    PODWAY_FAKE_GITHUB_REPOS: JSON.stringify([
      { fullName: "octocat/hello-world", private: false, updatedAt: "2026-01-01T00:00:00.000Z" },
      // An older second repo so the launch picker's order-stability check has something to pick.
      { fullName: "octocat/secret-lab", private: true, updatedAt: "2025-12-01T00:00:00.000Z" },
    ]),
    NEXT_PUBLIC_GATEWAY_URL: stack.gatewayUrl,
    ADMIN_EMAILS,
    // The sign-in bot check is ON with Cloudflare's published always-pass (invisible) test keys, and a dummy GitHub
    // client lets "Continue with GitHub" start; signin-bot-check.spec.ts stubs the script and github.com.
    TURNSTILE_SITE_KEY: "1x00000000000000000000BB",
    TURNSTILE_SECRET_KEY: "1x0000000000000000000000000000000AA",
    GITHUB_CLIENT_ID: "e2e-github",
    GITHUB_CLIENT_SECRET: "e2e-github-secret",
    // Support chat (support-chat.spec.ts routes the SDK to a stub). Overridable to point a local run at a
    // real Chatwoot for screenshots.
    CHATWOOT_URL: process.env.CHATWOOT_URL ?? "https://chatwoot.e2e.invalid",
    CHATWOOT_WEBSITE_TOKEN: process.env.CHATWOOT_WEBSITE_TOKEN ?? "e2e-website-token",
    CHATWOOT_HMAC_SECRET: process.env.CHATWOOT_HMAC_SECRET ?? "e2e-hmac-secret",
  };
  const server = spawn("pnpm", ["dev", "--port", String(PORT), "--turbopack"], {
    cwd: process.cwd(),
    detached: true,
    stdio: "inherit",
    env: serverEnv,
  });
  // PODWAY_E2E_PROD=1 (after `pnpm build`): ALSO serve the production build on PROD_WEB_PORT, same env and
  // database. `next dev` and `next start` can disagree on status codes (streaming), and a production
  // build has no test sign-in, so a spec signs in on the dev server and replays the session against
  // this one (cookies ignore the port). e2e/nonowner-404-status.spec.ts uses it.
  const prodServer =
    process.env.PODWAY_E2E_PROD === "1"
      ? spawn("pnpm", ["start", "--port", String(PROD_WEB_PORT)], {
          cwd: process.cwd(),
          detached: true,
          stdio: "inherit",
          env: serverEnv,
        })
      : undefined;

  await waitForServer(`http://localhost:${PORT}`, 120_000);
  await warmRoutes(`http://localhost:${PORT}`);
  if (prodServer) await waitForServer(`http://localhost:${PROD_WEB_PORT}`, 60_000);
  writeFileSync(
    STATE,
    JSON.stringify({
      containerId: container?.getId(),
      serverPid: server.pid,
      prodServerPid: prodServer?.pid,
      // The REAL database URL this run is using. Tests that need their own connection (e.g.
      // resetWalkthroughSeen) must read it from here: with an ephemeral container the host port is
      // assigned at random by testcontainers, so no constant can name it. A hardcoded guess was
      // exactly the bug — see the note on users.ts's DB.
      dbUrl: url,
      // Tests script per-pod health through this (see FakeProvider.scripted).
      fakeStateFile,
      // Teardown runs in its OWN process, so it can't reuse dropDb — it re-derives
      // the drop from these two values.
      externalPg: externalPg ?? undefined,
      dbName: externalPg ? url.split("/").pop()?.split("?")[0] : undefined,
    }),
  );
  void dropDb; // used by teardown via externalPg/dbName
}

/**
 * Compile the heavy routes ONCE, before any test can be charged for it.
 *
 * This suite runs `next dev`, which compiles a route on its first request. The cockpit
 * (`/dashboard/pods/[slug]`) is the biggest route in the app, and `launch-configure`
 * calls `router.push` INSIDE a transition — so the URL does not change until that first
 * compile finishes. Every pod-launching test therefore paid the whole cold compile
 * inside its own `waitForURL` budget, and on a constrained pod (no Docker, so this is
 * where the suite actually runs) it lost: 6 of 7 cockpit tests failed, with the failing
 * SET drifting run to run, which reads as flakiness rather than a fixed cost.
 *
 * Warming here is honest about what it is — a compile, not a test — and it fixes the
 * whole class: any route added to this list stops being a first-test tax.
 *
 * Auth does not matter. A redirect still compiles the route, which is the point; so
 * every response (302, 404, even 500) is fine and the status is deliberately ignored.
 */
async function warmRoutes(base: string): Promise<void> {
  const routes = [
    "/",
    "/dashboard",
    "/dashboard/pods/new?env=nextjs-starter",
    // The expensive one. Any slug compiles the [slug] route; this pod need not exist.
    "/dashboard/pods/e2e-warmup",
    "/dashboard/settings/connections",
    "/dashboard/create",
    "/admin/relay",
    "/admin/pods",
  ];
  const started = Date.now();
  for (const r of routes) {
    // Sequential on purpose: parallel cold compiles thrash a small box, which is the
    // very condition this is meant to relieve.
    await fetch(`${base}${r}`, { redirect: "manual" }).catch(() => undefined);
  }
  console.log(`[e2e] warmed ${routes.length} routes in ${Math.round((Date.now() - started) / 1000)}s`);
}

async function waitForServer(url: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      const res = await fetch(url, { redirect: "manual" });
      if (res.status > 0) return;
    } catch {
      /* not up yet */
    }
    if (Date.now() > deadline) throw new Error(`e2e web server did not start at ${url}`);
    await new Promise((r) => setTimeout(r, 500));
  }
}
