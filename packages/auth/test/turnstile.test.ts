// Turnstile on sign-in is a SIGNAL (owner, 2026-12-23): no outcome ever refuses or holds up a social sign-in, and the
// outcome lands on the NEW account after the OAuth round trip. Drives our real createAuth config; GitHub and
// Cloudflare's siteverify are faked through the global fetch.
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { createAppDb, migratePgliteDb, schema, eq } from "@podway/db";
import { createAuth, turnstileSiteKey } from "../src/index.js";

const BASE = "http://localhost:3000";
const ENV = {
  DATABASE_URL: "unused",
  BETTER_AUTH_SECRET: "test-secret-test-secret-test-secret",
  BETTER_AUTH_URL: BASE,
  GITHUB_CLIENT_ID: "ghid",
  GITHUB_CLIENT_SECRET: "ghsec",
};
const KEYS = { TURNSTILE_SITE_KEY: "site", TURNSTILE_SECRET_KEY: "sec" };

let ghId = 1000;
let siteverifyCalls = 0;
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });

/** siteverify answers by token name; "hang" never answers unless the caller gives up. */
async function siteverify(init?: RequestInit): Promise<Response> {
  siteverifyCalls++;
  const { response, secret } = JSON.parse(String(init?.body)) as { response: string; secret: string };
  expect(secret).toBe("sec");
  if (response === "good") return json({ success: true });
  if (response === "bot") return json({ success: false, "error-codes": ["invalid-input-response"] });
  if (response === "our-key-is-wrong") return json({ success: false, "error-codes": ["invalid-input-secret"] });
  if (response === "http-500") return new Response("oops", { status: 500 });
  if (response === "network") throw new TypeError("fetch failed");
  return new Promise((_, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal!.reason)));
}

function fakeFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = String(input instanceof Request ? input.url : input);
  if (url.startsWith("https://challenges.cloudflare.com/turnstile/v0/siteverify")) return siteverify(init);
  if (url.startsWith("https://github.com/login/oauth/access_token")) return Promise.resolve(json({ access_token: "gh", token_type: "bearer", scope: "user:email" }));
  if (url === "https://api.github.com/user") return Promise.resolve(json({ id: ghId, login: "u", name: "U", email: null, avatar_url: "" }));
  if (url === "https://api.github.com/user/emails") return Promise.resolve(json([{ email: `u${ghId}@example.com`, primary: true, verified: true }]));
  return Promise.resolve(new Response("not mocked", { status: 404 }));
}

type Auth = ReturnType<typeof createAuth>;
function start(auth: Auth, token?: string, body: Record<string, unknown> = {}) {
  return auth.handler(
    new Request(`${BASE}/api/auth/sign-in/social`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: BASE, ...(token ? { "x-captcha-response": token } : {}) },
      body: JSON.stringify({ provider: "github", callbackURL: "/dashboard", errorCallbackURL: "/signin", ...body }),
    }),
  );
}

/** A full sign-in round trip for GitHub login `ghId`; returns the account's stored outcome. */
async function signIn(auth: Auth, token?: string, body?: Record<string, unknown>): Promise<string | null | undefined> {
  const res = await start(auth, token, body);
  expect(res.status).toBe(200);
  const state = new URL(((await res.json()) as { url: string }).url).searchParams.get("state")!;
  const cookie = res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  const cb = await auth.handler(new Request(`${BASE}/api/auth/callback/github?code=c&state=${state}`, { headers: { cookie } }));
  expect(cb.headers.get("location")).toBe("/dashboard");
  const [u] = await createAppDb().select().from(schema.user).where(eq(schema.user.email, `u${ghId}@example.com`));
  return u?.signupBotCheck;
}

beforeAll(async () => {
  vi.stubEnv("PODWAY_DB", "pglite");
  vi.stubEnv("PODWAY_PGLITE_DIR", "");
  for (const k of ["TELEGRAM_BOT_TOKEN", "TELEGRAM_CHAT_ID", "TELEGRAM_OPS_BOT_TOKEN", "ADMIN_EMAILS", "PODWAY_ADMIN_NOTIFY_EMAIL"]) vi.stubEnv(k, "");
  vi.stubGlobal("fetch", vi.fn(fakeFetch));
  await migratePgliteDb(createAppDb());
}, 60_000);
afterAll(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});
beforeEach(() => {
  ghId++;
  siteverifyCalls = 0;
});

describe("Turnstile on sign-in (a signal, never a gate)", () => {
  it.each([
    [undefined, "missing"],
    ["good", "passed"],
    ["bot", "failed"],
    ["our-key-is-wrong", "unknown"],
    ["http-500", "unknown"],
    ["network", "unknown"],
  ] as const)("token %s: the sign-in goes through and the new account keeps '%s'", async (token, outcome) => {
    const seen: string[] = [];
    const auth = createAuth({ ...ENV, ...KEYS }, { onTurnstile: (o) => seen.push(o) });
    expect(await signIn(auth, token)).toBe(outcome);
    expect(seen).toEqual([outcome]); // one report per sign-in start
  });

  it("a siteverify that never answers holds the sign-in for about a second at most", async () => {
    const t0 = Date.now();
    expect(await signIn(createAuth({ ...ENV, ...KEYS }), "hang")).toBe("unknown");
    expect(Date.now() - t0).toBeLessThan(2500);
  });

  it("the caller can't write its own outcome", async () => {
    expect(await signIn(createAuth({ ...ENV, ...KEYS }), undefined, { additionalData: { turnstile: "passed" } })).toBe("missing");
  });

  it("a returning user's outcome is not overwritten", async () => {
    const auth = createAuth({ ...ENV, ...KEYS });
    expect(await signIn(auth, "good")).toBe("passed");
    expect(await signIn(auth)).toBe("passed");
  });

  it("without both keys nothing is checked or stored; always off on self-host", async () => {
    expect(turnstileSiteKey({ ...ENV, TURNSTILE_SITE_KEY: "site" })).toBeNull();
    expect(turnstileSiteKey({ ...ENV, ...KEYS, PODWAY_EDITION: "oss" })).toBeNull();
    expect(turnstileSiteKey({ ...ENV, ...KEYS })).toBe("site");
    expect(await signIn(createAuth(ENV), "good", { additionalData: { turnstile: "passed" } })).toBeNull();
    // Self-host with the keys set by mistake: the social start (if the owner has one) is untouched too.
    expect((await start(createAuth({ ...ENV, ...KEYS, PODWAY_EDITION: "oss" }), "good")).status).toBe(200);
    expect(siteverifyCalls).toBe(0);
  });
});
