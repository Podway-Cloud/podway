import "server-only";
import { redirect } from "next/navigation";
import { eq } from "drizzle-orm";
import { createAppDb, user as userTable, session as sessionTable, pods as podsTable, billingAccounts, account as accountTable } from "@podway/db";
import { githubProfile, githubLooksThin, type GithubProfile } from "./github-profile";
import { withDbRetry } from "@podway/auth";
import { getCurrentUser, type CurrentUser } from "./session";
import { isAdmin } from "./access-rules";

/** The account's sign-in providers (better-auth `account.providerId`: github / google / credential). */
export async function accountProviderIds(id: string): Promise<string[]> {
  const rows = await withDbRetry(() =>
    createAppDb().select({ p: accountTable.providerId }).from(accountTable).where(eq(accountTable.userId, id)),
  );
  return rows.map((r) => r.p);
}

export async function requireAdmin(): Promise<CurrentUser> {
  const user = await getCurrentUser();
  // Back to /admin after sign-in, not the /dashboard default (owner, 2026-11-02).
  if (!user) redirect("/signin?next=/admin");
  // Defense-in-depth: admin requires BOTH an allowlisted email AND a verified one. Today's
  // GitHub-OAuth-only sign-in always verifies, but a future unverified provider must never
  // reach admin on an allowlist match alone. A non-admin is TOLD so (not silently sent to /dashboard).
  if (!isAdmin(user.email) || !user.emailVerified) {
    // One line in the web log per refusal, so a "why can't I open admin" report is answerable from logs.
    console.warn(`admin_denied user=${user.id} listed=${isAdmin(user.email)} verified=${user.emailVerified}`);
    redirect("/not-admin");
  }
  return user;
}

export interface AdminUser {
  id: string;
  email: string;
  name: string;
  createdAt: string;
}

/** One user's identity (email + name) by id — for the admin pod drill-in, so the
 * Owner row shows who the pod belongs to instead of an opaque id. Null if gone. */
export async function getUserById(id: string): Promise<{ email: string; name: string } | null> {
  const rows = await createAppDb().select().from(userTable).where(eq(userTable.id, id));
  return rows[0] ? { email: rows[0].email, name: rows[0].name } : null;
}

export interface AdminUserDetail extends AdminUser {
  emailVerified: boolean;
  lastLoginAt: string | null;
  loginCount: number;
  lastIp: string | null;
  /** Median-ish signal is overkill; the newest session's lifetime span in ms. */
  lastSessionMs: number | null;
  podCount: number;
  /** Any of their pods has a signed-in agent (pods.authed_at set) — the "No Claude yet" funnel chip. */
  claudeConnected: boolean;
  /** First-touch ref (where the account came from), or null. */
  ref: string | null;
  /** The free-pod offer this account claimed (a FREE_POD_OFFERS key), or null. */
  freeOffer: string | null;
  freeOfferSince: string | null;
  /** A card is on file (billing). */
  hasCard: boolean;
  /** How they sign in ("github", "google", …). */
  providers: string[];
  /** GitHub sign-ups: public account age + repos (abuse signal), null when unknown. */
  github: (GithubProfile & { thin: boolean }) | null;
}

/**
 * Rich per-user view for /admin/users: registration, login recency + count (from
 * the session table), last IP, and pod count. Subscription is a placeholder until
 * billing exists. Three cheap table scans assembled in JS — fine at alpha scale.
 */
export async function listUsersDetailed(): Promise<AdminUserDetail[]> {
  const db = createAppDb();
  const [users, sessions, pods, cards, accounts] = await Promise.all([
    db.select().from(userTable),
    db
      .select({
        userId: sessionTable.userId,
        createdAt: sessionTable.createdAt,
        expiresAt: sessionTable.expiresAt,
        ipAddress: sessionTable.ipAddress,
      })
      .from(sessionTable),
    db.select({ ownerId: podsTable.ownerId, authedAt: podsTable.authedAt }).from(podsTable),
    db.select({ ownerId: billingAccounts.ownerId, hasCard: billingAccounts.hasCard }).from(billingAccounts),
    db.select({ userId: accountTable.userId, providerId: accountTable.providerId, accountId: accountTable.accountId }).from(accountTable),
  ]);
  // GitHub profile per GitHub sign-up (cached a day in github-profile.ts). ponytail: one parallel burst
  // on a cold cache — fine at today's user count; batch/persist it if users reach the thousands.
  const ghIdOf = new Map(accounts.filter((a) => a.providerId === "github").map((a) => [a.userId, a.accountId]));
  const ghProfiles = new Map(
    await Promise.all([...ghIdOf].map(async ([uid, gid]) => [uid, await githubProfile(gid)] as const)),
  );
  const carded = new Set(cards.filter((c) => c.hasCard).map((c) => c.ownerId));

  const byUser = new Map<string, typeof sessions>();
  for (const s of sessions) {
    const list = byUser.get(s.userId) ?? [];
    list.push(s);
    byUser.set(s.userId, list);
  }
  const podCounts = new Map<string, number>();
  const claudeOwners = new Set<string>();
  for (const p of pods) {
    podCounts.set(p.ownerId, (podCounts.get(p.ownerId) ?? 0) + 1);
    if (p.authedAt) claudeOwners.add(p.ownerId);
  }

  return users
    .map((u) => {
      const us = (byUser.get(u.id) ?? []).slice().sort((a, b) => +b.createdAt - +a.createdAt);
      const latest = us[0] ?? null;
      return {
        id: u.id,
        email: u.email,
        name: u.name,
        emailVerified: u.emailVerified,
        createdAt: u.createdAt.toISOString(),
        lastLoginAt: latest ? latest.createdAt.toISOString() : null,
        loginCount: us.length,
        lastIp: latest?.ipAddress ?? null,
        lastSessionMs: latest ? +latest.expiresAt - +latest.createdAt : null,
        podCount: podCounts.get(u.id) ?? 0,
        claudeConnected: claudeOwners.has(u.id),
        ref: u.ref,
        freeOffer: u.freeOffer,
        freeOfferSince: u.freeOfferSince ? u.freeOfferSince.toISOString() : null,
        hasCard: carded.has(u.id),
        providers: [...new Set(accounts.filter((a) => a.userId === u.id).map((a) => a.providerId))],
        github: (() => {
          const p = ghProfiles.get(u.id);
          return p ? { ...p, thin: githubLooksThin(p) } : null;
        })(),
      };
    })
    .sort((a, b) => (b.lastLoginAt ?? "").localeCompare(a.lastLoginAt ?? ""));
}
