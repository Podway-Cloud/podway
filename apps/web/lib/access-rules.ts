/**
 * Pure access rules — no DB, no server-only, so they unit-test directly.
 * Every signed-in user is allowed (open sign-up, owner 2026-11-02); admins are an email allowlist.
 */
type Env = Record<string, string | undefined>;

function set(csv?: string): Set<string> {
  return new Set(
    (csv ?? "")
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
  );
}

export function isAdmin(email: string, env: Env = process.env): boolean {
  return set(env.ADMIN_EMAILS).has(email.toLowerCase());
}
