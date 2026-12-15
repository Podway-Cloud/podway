/** Same app again within this window opens the pod the user just made instead of a second one. */
export const DUPLICATE_WINDOW_MS = 10 * 60_000;

/**
 * A pod of `env` this user created in the last 10 minutes that still exists, or null. One user made
 * 4 pods of the same app in 3 minutes (sign-in funnel, 2026-11-10): the deep-link form showed twice.
 * A pod being deleted, gone or errored never counts, so a retry after a failure still creates.
 */
export function recentDuplicate<P extends { id: string; environmentName: string; status: string; createdAt: string }>(
  pods: P[],
  env: string,
  now: number,
): P | null {
  return (
    pods.find(
      (p) =>
        p.environmentName === env &&
        !["destroying", "gone", "error"].includes(p.status) &&
        now - Date.parse(p.createdAt) < DUPLICATE_WINDOW_MS,
    ) ?? null
  );
}
