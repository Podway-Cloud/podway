import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { passkey, getAuthenticatorName } from "@better-auth/passkey";
import { createAuthMiddleware, getOAuthState } from "better-auth/api";
import { createNeonDb, createAppDb, schema, eq } from "@podway/db";
import { notifySignup, sendNewAccountEmail } from "./notify.js";
import { verifyTurnstile, type TurnstileOutcome } from "./turnstile.js";

export * from "./notify.js";
export * from "./bridge-token.js";
export type { TurnstileOutcome } from "./turnstile.js";

/**
 * Shared better-auth configuration + session helpers, used by both apps/web and
 * the terminal gateway so they validate sessions identically. No framework
 * imports; reads only server-side secrets.
 */
export interface AuthEnv {
  DATABASE_URL?: string;
  BETTER_AUTH_SECRET?: string;
  BETTER_AUTH_URL?: string;
  GITHUB_CLIENT_ID?: string;
  GITHUB_CLIENT_SECRET?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  /** e.g. ".podway.io" — scopes the session cookie so the app's subdomains can read it. (Pod
   * previews on podway.site are a different registrable domain and use the bridge token, not this.) */
  COOKIE_DOMAIN?: string;
  /** comma-separated allowed origins, e.g. "https://podway.io,https://gw.podway.site". */
  TRUSTED_ORIGINS?: string;
  /** "1" enables test-only email+password sign-in (never in production). */
  PODWAY_TEST_LOGIN?: string;
  /** "oss" ⇒ the self-host edition: email+password login (no GitHub OAuth). */
  PODWAY_EDITION?: string;
  /** "1" restores the cloud sign-up approval queue (default: open sign-up). */
  /** Cloudflare Turnstile (bot defense, 2026-12-20). Both set ⇒ a new account keeps the check's outcome. */
  TURNSTILE_SITE_KEY?: string;
  TURNSTILE_SECRET_KEY?: string;
}

export type Auth = ReturnType<typeof createAuth>;

/** Self-host edition — email+password is the login mechanism (no GitHub OAuth app on a self-host box). */
export function isOssEdition(env: AuthEnv): boolean {
  return env.PODWAY_EDITION === "oss";
}

/**
 * The trusted origin(s) for better-auth's CSRF check in OSS, derived from the request's OWN host —
 * because a self-host install is served on an unknowable origin (the owner's VPS IP, a domain, or
 * localhost:8080). A legit same-origin request has `Origin === Host` and passes; a cross-origin CSRF
 * sends `Origin: evil.com` but `Host: <this box>`, so it's rejected. Caddy (the single ingress)
 * preserves Host and sets x-forwarded-host/proto. Returns [] when no host header is present.
 */
export function ossTrustedOrigins(headers?: Headers): string[] {
  if (!headers) return [];
  const host = headers.get("x-forwarded-host") ?? headers.get("host");
  if (!host) return [];
  const proto = (headers.get("x-forwarded-proto") ?? "http").split(",")[0].trim() || "http";
  return [`${proto}://${host}`];
}

export function isAuthConfigured(env: AuthEnv): boolean {
  // OSS: no GitHub OAuth — the owner logs in with email+password, so a database + a session secret
  // is all that's required. (The email+password plugin needs no external provider.)
  if (isOssEdition(env)) return Boolean(env.DATABASE_URL && env.BETTER_AUTH_SECRET);
  // Cloud: at least ONE social provider (GitHub or Google) plus the db + session secret.
  const github = Boolean(env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET);
  const google = Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET);
  return Boolean(env.DATABASE_URL && env.BETTER_AUTH_SECRET && (github || google));
}

/** Test-only email+password sign-in — enabled for e2e/local, never in production. */
export function isTestLoginEnabled(env: AuthEnv = process.env as AuthEnv): boolean {
  return env.PODWAY_TEST_LOGIN === "1" && process.env.NODE_ENV !== "production";
}

/**
 * Passkey sign-in (passkey-signin, 2026-11-04). A passkey is bound to the site's hostname (the WebAuthn
 * RP ID) and only works in a secure context, so it is on only when Podway knows its own URL and that URL
 * is https (or localhost, for dev/e2e). Cloud always sets BETTER_AUTH_URL=https://podway.io; a self-host
 * install gets passkeys once its owner sets an https BETTER_AUTH_URL, and none on a bare IP over HTTP.
 */
export function isPasskeyEnabled(env: AuthEnv = process.env as AuthEnv): boolean {
  const url = env.BETTER_AUTH_URL;
  if (!url) return false;
  try {
    const u = new URL(url);
    return u.protocol === "https:" || u.hostname === "localhost";
  } catch {
    return false;
  }
}

/**
 * Cloudflare Turnstile on sign-in: a signal, never a gate (see turnstile.ts). The browser sends its token as
 * `x-captcha-response` when it has one. Cloud only, and inert until both keys are set. Returns the public site key
 * the sign-in page renders the widget with, or null when off.
 */
export function turnstileSiteKey(env: AuthEnv = process.env as AuthEnv): string | null {
  if (isOssEdition(env) || !env.TURNSTILE_SITE_KEY || !env.TURNSTILE_SECRET_KEY) return null;
  return env.TURNSTILE_SITE_KEY;
}

export interface AuthOptions {
  /** Told the bot check's outcome each time a social sign-in starts (analytics). */
  onTurnstile?: (outcome: TurnstileOutcome) => void;
}

export function createAuth(env: AuthEnv, { onTurnstile }: AuthOptions = {}) {
  const testLogin = isTestLoginEnabled(env);
  const oss = isOssEdition(env);
  if (!testLogin && !isAuthConfigured(env)) {
    throw new Error(
      "auth is not configured: set DATABASE_URL, BETTER_AUTH_SECRET, GITHUB_CLIENT_ID, GITHUB_CLIENT_SECRET",
    );
  }
  const db = process.env.PODWAY_DB ? createAppDb() : createNeonDb(env.DATABASE_URL);
  const explicitTrusted = env.TRUSTED_ORIGINS?.split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const hasGithub = Boolean(env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET);
  const hasGoogle = Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET);
  // Email+password is the login for OSS (the owner) and for e2e; both have no SMTP, so a created
  // account is trusted-verified (see the create.before hook below).
  const emailPassword = testLogin || oss;
  // Trusted origins for better-auth's CSRF origin check. Explicit TRUSTED_ORIGINS wins. Otherwise,
  // OSS is served on an UNKNOWABLE origin (the owner's VPS IP, a domain, or localhost:8080), so
  // trust the request's OWN host: a legit same-origin request has Origin == Host and passes; a
  // cross-origin CSRF from evil.com sends Origin=evil.com but Host=<this box>, so it's rejected.
  // (Caddy — the single ingress — preserves Host and sets x-forwarded-host/proto.)
  const trustedOrigins = explicitTrusted?.length
    ? explicitTrusted
    : oss
      ? (request?: Request): string[] => ossTrustedOrigins(request?.headers)
      : undefined;
  // Cookie security context. better-auth infers useSecureCookies from the request/baseURL, but with
  // NODE_ENV=production and NEITHER a baseURL NOR a resolvable request origin (the case for serve's
  // terminal-WS session check), it falls back to assuming a SECURE context and then rejects the
  // plain-HTTP session cookie — silently returning no session (the self-host terminal-401 bug). A
  // self-host install is HTTP by default (or the owner terminates TLS at their own proxy), so force
  // non-secure cookies in OSS unless the owner declared an https origin via BETTER_AUTH_URL.
  const advanced: Record<string, unknown> = {};
  if (env.COOKIE_DOMAIN) advanced.crossSubDomainCookies = { enabled: true, domain: env.COOKIE_DOMAIN };
  if (oss && !env.BETTER_AUTH_URL?.startsWith("https://")) advanced.useSecureCookies = false;
  // Cloud is served straight by Fly, whose x-forwarded-for carries the client AND a proxy hop — better-auth
  // rejects a multi-IP list without trustedProxies, so every session stored an EMPTY ip (admin "Last IP"
  // blank, 2026-10-08). Fly-Client-IP is the single client IP, set by Fly's edge (a client can't forge it).
  // Not for self-host: there nothing strips a forged Fly-Client-IP header.
  if (!oss) advanced.ipAddress = { ipAddressHeaders: ["fly-client-ip", "x-forwarded-for"] };
  const passkeyPlugins = isPasskeyEnabled(env)
    ? [
        passkey({
          rpName: "Podway",
          // rpID defaults to BETTER_AUTH_URL's hostname (podway.io in prod, localhost in e2e).
          registration: {
            // A passkey is added from Settings by a signed-in user (requireSession defaults to true), and
            // gets a readable name ("iCloud Keychain", "Google Password Manager") when the browser sends none.
            afterVerification: ({ verification }) => {
              const name = getAuthenticatorName(verification.registrationInfo?.aaguid);
              return name ? { name } : undefined;
            },
          },
          authentication: {
            // The plugin keeps no "last used"; Settings shows it, so stamp it on every passkey sign-in.
            afterVerification: async ({ clientData }) => {
              await db
                .update(schema.passkey)
                .set({ lastUsedAt: new Date() })
                .where(eq(schema.passkey.credentialID, clientData.id))
                .catch(() => undefined);
            },
          },
        }),
      ]
    : [];
  const turnstileOn = turnstileSiteKey(env) !== null;
  return betterAuth({
    database: drizzleAdapter(db, { provider: "pg", schema }),
    plugins: passkeyPlugins,
    // The bot check's outcome rides in better-auth's OAuth state (stored server-side; the browser holds only its
    // id), so it survives the trip to GitHub/Google and user.create.after below finds it. It replaces whatever the
    // caller put in additionalData.turnstile. Nothing here refuses a sign-in.
    ...(turnstileOn
      ? {
          hooks: {
            before: createAuthMiddleware(async (ctx) => {
              if (ctx.path !== "/sign-in/social") return;
              const turnstile = await verifyTurnstile(env.TURNSTILE_SECRET_KEY as string, ctx.headers?.get("x-captcha-response"));
              onTurnstile?.(turnstile);
              return { context: { body: { ...ctx.body, additionalData: { ...ctx.body?.additionalData, turnstile } } } };
            }),
          },
        }
      : {}),
    secret: env.BETTER_AUTH_SECRET,
    baseURL: env.BETTER_AUTH_URL,
    ...(trustedOrigins ? { trustedOrigins } : {}),
    ...(Object.keys(advanced).length ? { advanced } : {}),
    // Email+password sign-in — e2e (test) and the OSS owner. Cloud stays GitHub-only.
    ...(emailPassword ? { emailAndPassword: { enabled: true } } : {}),
    ...(hasGithub || hasGoogle
      ? {
          socialProviders: {
            ...(hasGithub
              ? {
                  github: {
                    clientId: env.GITHUB_CLIENT_ID as string,
                    clientSecret: env.GITHUB_CLIENT_SECRET as string,
                  },
                }
              : {}),
            ...(hasGoogle
              ? {
                  google: {
                    clientId: env.GOOGLE_CLIENT_ID as string,
                    clientSecret: env.GOOGLE_CLIENT_SECRET as string,
                  },
                }
              : {}),
          },
        }
      : {}),
    // GitHub <-> Google: a sign-in with a provider the user hasn't used yet lands on their EXISTING
    // account when the email matches (better-auth lowercases both sides). Pinned explicitly so a
    // better-auth default change can't silently split or merge accounts. It links ONLY when BOTH emails
    // are verified: the incoming one by the provider (Google `email_verified`, GitHub's
    // /user/emails `verified` flag) and the existing account's. Deliberately NO `trustedProviders`:
    // in better-auth 1.6 a trusted provider SKIPS the incoming-verified check, so an attacker's GitHub
    // account listing a victim's address unverified would be linked into the victim's account.
    // requireLocalEmailVerified stops the reverse (an unverified squatter account absorbing the real
    // owner's later Google sign-in). Proven in test/account-linking.test.ts.
    account: { accountLinking: { enabled: true, requireLocalEmailVerified: true, disableImplicitLinking: false } },
    databaseHooks: {
      // Free-pod abuse (owner, 2026-12-20): a GitHub login < 7 days old gets no free pod (apps/web
      // lib/free-pod-network.ts), so stamp the login's created_at when a GitHub account is attached (sign-up
      // or a later link). Not via mapProfileToUser: better-auth only stores profile fields declared as
      // user INPUT, which would let /update-user set it too. Fail open: unknown stays null, logged.
      account: {
        create: {
          after: async (acc: { userId: string; providerId: string; accessToken?: string | null }) => {
            if (oss || acc.providerId !== "github" || !acc.accessToken) return;
            try {
              const res = await fetch("https://api.github.com/user", {
                headers: { authorization: `Bearer ${acc.accessToken}`, "user-agent": "podway" },
                signal: AbortSignal.timeout(5000),
              });
              const gh = (await res.json()) as { created_at?: string; public_repos?: unknown; followers?: unknown };
              const at = new Date(gh.created_at ?? "");
              if (isNaN(at.getTime())) throw new Error(`no created_at (HTTP ${res.status})`);
              const num = (v: unknown) => (typeof v === "number" ? v : null);
              await db
                .update(schema.user)
                .set({ githubCreatedAt: at, githubPublicRepos: num(gh.public_repos), githubFollowers: num(gh.followers) })
                .where(eq(schema.user.id, acc.userId));
            } catch (err) {
              console.warn("[auth] github_created_at unknown", acc.userId, String(err));
            }
          },
        },
      },
      user: {
        create: {
          // Test-login signs up with email+password, which better-auth marks
          // `emailVerified: false`. Production has no such path — GitHub OAuth is the ONLY
          // way in and it always verifies — so an unverified user is a TEST ARTIFACT, not a
          // real state. Once `requireAdmin` began (correctly) demanding a verified email,
          // that artifact silently redirected every admin-gated e2e test to /dashboard: 15
          // "element not found" failures whose real cause was the sign-up path, not the UI.
          // Mirror production here rather than weakening the gate the tests exist to protect.
          // Email+password sign-up (e2e or the OSS owner) has no SMTP to verify against, so a
          // created account is trusted-verified — otherwise verified-email gates would reject the
          // owner on a self-host box that can't send mail.
          ...(emailPassword
            ? {
                before: async (user: Record<string, unknown>) => {
                  // OSS is single-owner: refuse a second account. The guard is "does an owner
                  // credential already exist" — false for the legitimate first-run sign-up (no
                  // credential yet), true for any later attempt. Immune to a stray no-credential
                  // user row. Throwing aborts better-auth's sign-up.
                  if (oss && (await ownerCredentialExists(db))) {
                    throw new Error("This self-host install already has an owner.");
                  }
                  return { data: { ...user, emailVerified: true } };
                },
              }
            : {}),
          after: async (created: { id: string; name?: string | null; email: string }) => {
            // Sign-up is open (owner, 2026-11-02: no approval step anywhere). No ops mailbox to notify
            // on a self-host install — the "signup" is just the owner.
            if (oss) return;
            if (turnstileOn) {
              try {
                // No outcome in the state (e.g. a direct id-token sign-in) = no token was ever checked.
                const outcome = ((await getOAuthState())?.turnstile as TurnstileOutcome | undefined) ?? "missing";
                await db.update(schema.user).set({ signupBotCheck: outcome }).where(eq(schema.user.id, created.id));
              } catch (err) {
                console.warn("[auth] signup_bot_check not saved", created.id, String(err));
              }
            }
            await notifySignup({ name: created.name, email: created.email });
            // Best-effort "new account" email to the operator; it no-ops if Gmail isn't configured.
            const adminEmail =
              process.env.PODWAY_ADMIN_NOTIFY_EMAIL ||
              process.env.ADMIN_EMAILS?.split(",")[0]?.trim();
            if (adminEmail) await sendNewAccountEmail(adminEmail, { name: created.name, email: created.email });
          },
        },
      },
    },
  });
}

/** Error messages that mean a TRANSIENT database/connection blip (a dropped pool connection, a brief
 * network hiccup) rather than a real failure — so an idempotent READ is safe to retry. Walks the
 * `cause` chain because the pg error is usually wrapped (better-auth logs "Failed to get session"
 * over an underlying "Connection terminated unexpectedly"). */
export function isTransientDbError(e: unknown): boolean {
  const parts: string[] = [];
  let cur: unknown = e;
  for (let i = 0; i < 5 && cur; i++) {
    parts.push(String((cur as { message?: unknown })?.message ?? cur));
    cur = (cur as { cause?: unknown })?.cause;
  }
  const msg = parts.join(" | ").toLowerCase();
  return /connection terminated|econnreset|econnrefused|connection refused|terminating connection|server closed the connection|socket hang up|connection timeout|timeout expired|too many clients|etimedout/.test(
    msg,
  );
}

/** Run an IDEMPOTENT db read, retrying a TRANSIENT connection blip a couple of times before it
 * surfaces — so a brief connection drop doesn't hard-crash the caller (e.g. the dashboard) to an
 * error page (owner: "REALLY BAD UX", 2026-09-22). A non-transient error surfaces immediately; if
 * every retry still blips (a genuine outage) the last error propagates. ONLY wrap reads — retrying a
 * write could double-apply it. */
export async function withDbRetry<T>(fn: () => Promise<T>): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await fn();
    } catch (e) {
      if (!isTransientDbError(e)) throw e;
      lastErr = e;
      if (attempt < 2) await new Promise((r) => setTimeout(r, 120 * (attempt + 1))); // 120ms, 240ms
    }
  }
  throw lastErr;
}

/** Read the session, retrying a transient db blip (the session read is idempotent). */
export async function getSessionWithRetry(
  auth: Auth,
  headers: Headers,
): Promise<Awaited<ReturnType<Auth["api"]["getSession"]>>> {
  return withDbRetry(() => auth.api.getSession({ headers }));
}

/** Resolve request headers to the signed-in user's id, or null. */
export async function getSessionUserId(auth: Auth, headers: Headers): Promise<string | null> {
  const session = await getSessionWithRetry(auth, headers);
  return session?.user?.id ?? null;
}

/** The single owner's login EMAIL, or null before first-run setup.
 *
 * The self-host sign-in form pre-fills this. It used to pre-fill a hardcoded default, which was
 * fine until that default's domain changed in the podbay→podway rename: an owner created under
 * the old address would have been shown the NEW one and told their password was wrong. Reading
 * the real row removes that whole class of problem, and also helps an owner who set a custom
 * email — they used to be shown the generic default too. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function resolveOwnerEmail(db: any): Promise<string | null> {
  const ownerId = await resolveOwnerId(db);
  if (!ownerId) return null;
  const rows: Array<{ id: string; email: string }> = await db
    .select({ id: schema.user.id, email: schema.user.email })
    .from(schema.user);
  return rows.find((r) => r.id === ownerId)?.email ?? null;
}

/**
 * Self-host owner helpers (single-tenant). The "owner" is the one user that has a password
 * credential (a `credential` account row). Used to switch first-run setup vs login (web) and to
 * resolve the served path's owner id (serve daemon). `db` is a @podway/db app db.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function ownerCredentialExists(db: any): Promise<boolean> {
  return (await resolveOwnerId(db)) != null;
}

/** The single owner's user id (the one account with a password credential), or null before
 * first-run setup. Single-tenant, so the `account` table is tiny — filtering in JS avoids pulling a
 * drizzle operator dependency into this package. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function resolveOwnerId(db: any): Promise<string | null> {
  const rows: Array<{ userId: string; password: string | null }> = await db
    .select({ userId: schema.account.userId, password: schema.account.password })
    .from(schema.account);
  return rows.find((r) => r.password)?.userId ?? null;
}
