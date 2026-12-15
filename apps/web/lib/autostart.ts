/**
 * "No second Create" (sign-in fix 3, design A): a deep-link visitor taps Create once BEFORE sign-in;
 * after sign-in the wizard sends that saved draft by itself — exactly once per tab, so a reload or a
 * failed create never fires again (the user then taps Create).
 */
export const autoCreateKey = (env: string) => `podway:autostart-done:${env}`;

/** True the FIRST time it is called for `env` in this storage; false after (and when storage throws). */
export function claimAutoCreate(env: string, storage: Pick<Storage, "getItem" | "setItem">): boolean {
  try {
    if (storage.getItem(autoCreateKey(env))) return false;
    storage.setItem(autoCreateKey(env), String(Date.now()));
    return true;
  } catch {
    return false;
  }
}
