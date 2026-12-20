// Runtime test of GitHub <-> Google account linking: drives better-auth's real OAuth sign-in + callback
// endpoints through `createAuth` (our real config) with the providers' HTTP endpoints mocked, against
// an in-memory PGlite. Asserts on the user/account rows the callback leaves behind.
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { createAppDb, migratePgliteDb, schema, eq } from "@podway/db";
import { createAuth, type Auth } from "../src/index.js";

const BASE = "http://localhost:3000";
type Profile = { id: string; email: string; verified: boolean; createdAt?: string; repos?: number; followers?: number };
let nextProfile: Profile;
let auth: Auth;
const db = () => createAppDb();

/** Fake GitHub + Google: token exchange and userinfo answer with `nextProfile`; anything else 404s, so
 * nothing (e.g. the signup Telegram ping) leaves the test. */
function fakeFetch(input: RequestInfo | URL): Promise<Response> {
  const url = String(input instanceof Request ? input.url : input);
  const json = (b: unknown) => Promise.resolve(new Response(JSON.stringify(b), { headers: { "content-type": "application/json" } }));
  const p = nextProfile;
  if (url.startsWith("https://github.com/login/oauth/access_token")) return json({ access_token: "gh", token_type: "bearer", scope: "read:user,user:email" });
  if (url === "https://api.github.com/user") return json({ id: Number(p.id), login: "u", name: "U", email: null, avatar_url: "", ...(p.createdAt ? { created_at: p.createdAt } : {}), public_repos: p.repos, followers: p.followers });
  if (url === "https://api.github.com/user/emails") return json([{ email: p.email, primary: true, verified: p.verified }]);
  if (url.startsWith("https://oauth2.googleapis.com/token")) {
    const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
    const claims = { sub: p.id, email: p.email, email_verified: p.verified, name: "U", aud: "gid", iss: "https://accounts.google.com", exp: 9e9 };
    return json({ access_token: "go", token_type: "Bearer", expires_in: 3600, id_token: `${b64({ alg: "none" })}.${b64(claims)}.x` });
  }
  return Promise.resolve(new Response("not mocked", { status: 404 }));
}

/** One full social sign-in round trip. Returns where the callback redirected. */
async function signIn(provider: "github" | "google", profile: Profile): Promise<string> {
  nextProfile = profile;
  const start = await auth.handler(
    new Request(`${BASE}/api/auth/sign-in/social`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: BASE },
      body: JSON.stringify({ provider, callbackURL: "/dashboard", errorCallbackURL: "/signin" }),
    }),
  );
  const { url } = (await start.json()) as { url: string };
  const state = new URL(url).searchParams.get("state")!;
  const cookie = start.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  const cb = await auth.handler(new Request(`${BASE}/api/auth/callback/${provider}?code=c&state=${state}`, { headers: { cookie } }));
  return cb.headers.get("location") ?? "";
}

async function usersFor(email: string) {
  return db().select().from(schema.user).where(eq(schema.user.email, email.toLowerCase()));
}
async function providersOf(userId: string) {
  const rows = await db().select().from(schema.account).where(eq(schema.account.userId, userId));
  return rows.map((r) => r.providerId).sort();
}

beforeAll(async () => {
  vi.stubEnv("PODWAY_DB", "pglite");
  vi.stubEnv("PODWAY_PGLITE_DIR", "");
  for (const k of ["TELEGRAM_BOT_TOKEN", "TELEGRAM_CHAT_ID", "TELEGRAM_OPS_BOT_TOKEN", "ADMIN_EMAILS", "PODWAY_ADMIN_NOTIFY_EMAIL"]) vi.stubEnv(k, "");
  vi.stubGlobal("fetch", vi.fn(fakeFetch));
  await migratePgliteDb(db());
  auth = createAuth({
    DATABASE_URL: "unused",
    BETTER_AUTH_SECRET: "test-secret-test-secret-test-secret",
    BETTER_AUTH_URL: BASE,
    GITHUB_CLIENT_ID: "ghid",
    GITHUB_CLIENT_SECRET: "ghsec",
    GOOGLE_CLIENT_ID: "gid",
    GOOGLE_CLIENT_SECRET: "gsec",
  });
});
afterAll(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("account linking across GitHub and Google (same verified email = same user)", () => {
  it("GitHub first, then Google with the same verified email lands on the SAME user", async () => {
    expect(await signIn("github", { id: "101", email: "a@example.com", verified: true })).toBe("/dashboard");
    const [u] = await usersFor("a@example.com");
    expect(await signIn("google", { id: "g-a", email: "a@example.com", verified: true })).toBe("/dashboard");
    const users = await usersFor("a@example.com");
    expect(users).toHaveLength(1);
    expect(users[0]!.id).toBe(u!.id);
    expect(await providersOf(u!.id)).toEqual(["github", "google"]);
  });

  it("Google first, then GitHub lands on the SAME user", async () => {
    await signIn("google", { id: "g-b", email: "b@example.com", verified: true });
    const [u] = await usersFor("b@example.com");
    expect(await signIn("github", { id: "102", email: "b@example.com", verified: true })).toBe("/dashboard");
    expect(await usersFor("b@example.com")).toHaveLength(1);
    expect(await providersOf(u!.id)).toEqual(["github", "google"]);
  });

  it("a case difference in the email still links", async () => {
    await signIn("github", { id: "103", email: "Case.User@Example.com", verified: true });
    const [u] = await usersFor("case.user@example.com");
    expect(u?.email).toBe("case.user@example.com");
    expect(await signIn("google", { id: "g-c", email: "CASE.USER@example.COM", verified: true })).toBe("/dashboard");
    expect(await providersOf(u!.id)).toEqual(["github", "google"]);
  });

  it("an UNVERIFIED incoming email does NOT link (no account takeover by claiming an email)", async () => {
    await signIn("google", { id: "g-d", email: "victim@example.com", verified: true });
    const [victim] = await usersFor("victim@example.com");
    // An attacker's GitHub account lists the victim's address, unverified.
    const loc = await signIn("github", { id: "666", email: "victim@example.com", verified: false });
    expect(loc).toContain("error=account_not_linked");
    expect(await providersOf(victim!.id)).toEqual(["google"]);
    expect(await usersFor("victim@example.com")).toHaveLength(1);
  });

  it("an UNVERIFIED existing account is not linked into either (pre-account-takeover guard)", async () => {
    // Attacker signs up first via GitHub with the victim's address, unverified.
    await signIn("github", { id: "667", email: "early@example.com", verified: false });
    const [squatter] = await usersFor("early@example.com");
    const loc = await signIn("google", { id: "g-e", email: "early@example.com", verified: true });
    expect(loc).toContain("error=account_not_linked");
    expect(await providersOf(squatter!.id)).toEqual(["github"]);
  });
});

describe("GitHub account age (free-pod abuse, 2026-12-20)", () => {
  it("a GitHub sign-up stores the GitHub login's created_at; none or garbage stores null", async () => {
    await signIn("github", { id: "301", email: "age@example.com", verified: true, createdAt: "2026-12-19T08:00:00Z" });
    expect((await usersFor("age@example.com"))[0]!.githubCreatedAt?.toISOString()).toBe("2026-12-19T08:00:00.000Z");
    await signIn("github", { id: "304", email: "quiet@example.com", verified: true, createdAt: "2026-10-25T08:00:00Z", repos: 0, followers: 7 });
    const [quiet] = await usersFor("quiet@example.com");
    expect([quiet!.githubPublicRepos, quiet!.githubFollowers]).toEqual([0, 7]);
    await signIn("github", { id: "302", email: "noage@example.com", verified: true });
    expect((await usersFor("noage@example.com"))[0]!.githubCreatedAt).toBeNull();
    await signIn("github", { id: "303", email: "badage@example.com", verified: true, createdAt: "not a date" });
    expect((await usersFor("badage@example.com"))[0]!.githubCreatedAt).toBeNull();
  });
});

describe("OSS (single owner) with a social provider configured", () => {
  it("linking reaches only the owner; a different email can't become a second owner", async () => {
    const authCloud = auth;
    auth = createAuth({
      PODWAY_EDITION: "oss",
      DATABASE_URL: "unused",
      BETTER_AUTH_SECRET: "test-secret-test-secret-test-secret",
      BETTER_AUTH_URL: BASE,
      GITHUB_CLIENT_ID: "ghid",
      GITHUB_CLIENT_SECRET: "ghsec",
    });
    try {
      const up = await auth.handler(
        new Request(`${BASE}/api/auth/sign-up/email`, {
          method: "POST",
          headers: { "content-type": "application/json", origin: BASE },
          body: JSON.stringify({ email: "owner@example.com", password: "owner-password-1", name: "Owner" }),
        }),
      );
      expect(up.status).toBe(200);
      const [owner] = await usersFor("owner@example.com");
      const before = (await db().select().from(schema.user)).length;

      expect(await signIn("github", { id: "201", email: "stranger@example.com", verified: true })).toContain("error=");
      expect((await db().select().from(schema.user)).length).toBe(before);

      expect(await signIn("github", { id: "202", email: "owner@example.com", verified: true })).toBe("/dashboard");
      expect((await db().select().from(schema.user)).length).toBe(before);
      expect(await providersOf(owner!.id)).toEqual(["credential", "github"]);
    } finally {
      auth = authCloud;
    }
  });
});
