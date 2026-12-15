/**
 * The app sign-in line to show on an app pod's page, or null for the old "create your admin account" text.
 *
 * The env declaring a generated sign-in secret is not enough: a pod made BEFORE its app generated that
 * password has no stored secret, and Reveal then showed an error (2026-11-17). So the line needs the secret
 * to be SET for this pod. `secrets` is the owner's secret status list (keys and set flags, never values).
 */
export function appSignInFor(
  declared: { key: string; user: string | null } | null | undefined,
  secrets: { key: string; set: boolean }[],
): { key: string; user: string | null } | null {
  if (!declared) return null;
  return secrets.some((s) => s.key === declared.key && s.set) ? declared : null;
}
