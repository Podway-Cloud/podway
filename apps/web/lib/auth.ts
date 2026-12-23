import "server-only";
import { createAuth, isAuthConfigured, isTestLoginEnabled, type AuthEnv, type TurnstileOutcome } from "./auth-config";
import { getPostHogClient } from "./posthog-server";

let cached: ReturnType<typeof createAuth> | null = null;

export function authConfigured(): boolean {
  const env = process.env as AuthEnv;
  return isAuthConfigured(env) || isTestLoginEnabled(env);
}

/** `signin_bot_check`: how each social sign-in's bot check ended. The outcome only: no person, IP or email. */
export function trackBotCheck(outcome: TurnstileOutcome): void {
  try {
    const ph = getPostHogClient();
    ph?.capture({ distinctId: "signin", event: "signin_bot_check", properties: { outcome, $process_person_profile: false } });
    void ph?.flush().catch(() => undefined);
  } catch {
    /* never break the sign-in it measures */
  }
}

/** Lazily build the better-auth instance so importing this never touches the DB. */
export function getAuth(): ReturnType<typeof createAuth> {
  if (!cached) cached = createAuth(process.env as AuthEnv, { onTurnstile: trackBotCheck });
  return cached;
}
