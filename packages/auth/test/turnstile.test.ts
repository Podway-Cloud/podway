// Turnstile on sign-in (bot defense, 2026-12-20): with both keys set, better-auth refuses to START a social
// sign-in (so no OAuth state, so no account) unless the request carries a token Cloudflare's siteverify accepts.
// Drives our real createAuth config; siteverify is faked through the global fetch.
import { describe, it, expect, beforeAll, vi } from "vitest";
import { createAppDb, migratePgliteDb } from "@podway/db";
import { createAuth, turnstileSiteKey } from "../src/index.js";

const BASE = "http://localhost:3000";
const verified: string[] = [];

function fakeFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = String(input instanceof Request ? input.url : input);
  if (url.startsWith("https://challenges.cloudflare.com/turnstile/v0/siteverify")) {
    const body = JSON.parse(String(init?.body ?? "{}")) as { response?: string; secret?: string };
    verified.push(body.response ?? "");
    const ok = body.secret === "sec" && body.response === "good-token";
    return Promise.resolve(new Response(JSON.stringify({ success: ok }), { headers: { "content-type": "application/json" } }));
  }
  return Promise.resolve(new Response("not mocked", { status: 404 }));
}

const ENV = {
  DATABASE_URL: "unused",
  BETTER_AUTH_SECRET: "test-secret-test-secret-test-secret",
  BETTER_AUTH_URL: BASE,
  GITHUB_CLIENT_ID: "ghid",
  GITHUB_CLIENT_SECRET: "ghsec",
};

function startGithub(auth: ReturnType<typeof createAuth>, token?: string) {
  return auth.handler(
    new Request(`${BASE}/api/auth/sign-in/social`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: BASE, ...(token ? { "x-captcha-response": token } : {}) },
      body: JSON.stringify({ provider: "github", callbackURL: "/dashboard" }),
    }),
  );
}

beforeAll(async () => {
  vi.stubEnv("PODWAY_DB", "pglite");
  vi.stubEnv("PODWAY_PGLITE_DIR", "");
  vi.stubGlobal("fetch", vi.fn(fakeFetch));
  await migratePgliteDb(createAppDb());
}, 60_000);

describe("Turnstile on sign-in", () => {
  const auth = () => createAuth({ ...ENV, TURNSTILE_SITE_KEY: "site", TURNSTILE_SECRET_KEY: "sec" });

  it("refuses to start a social sign-in with no token or a token siteverify rejects", async () => {
    const none = await startGithub(auth());
    expect(none.status).toBe(400);
    const bad = await startGithub(auth(), "bot-token");
    expect(bad.status).toBe(403);
    expect(verified).toContain("bot-token");
  });

  it("starts the sign-in once siteverify accepts the token", async () => {
    const res = await startGithub(auth(), "good-token");
    expect(res.status).toBe(200);
    expect(((await res.json()) as { url: string }).url).toContain("github.com/login/oauth/authorize");
  });

  it("is off (no widget, no check) without both keys, and always off on self-host", async () => {
    expect(turnstileSiteKey({ ...ENV, TURNSTILE_SITE_KEY: "site" })).toBeNull();
    expect(turnstileSiteKey({ ...ENV, TURNSTILE_SITE_KEY: "site", TURNSTILE_SECRET_KEY: "sec", PODWAY_EDITION: "oss" })).toBeNull();
    expect(turnstileSiteKey({ ...ENV, TURNSTILE_SITE_KEY: "site", TURNSTILE_SECRET_KEY: "sec" })).toBe("site");
    expect((await startGithub(createAuth(ENV))).status).toBe(200);
  });
});
