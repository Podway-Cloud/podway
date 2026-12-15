/**
 * The step types the ONE ProviderAuthWizard runs (cockpit sign-in / reconnect).
 * A "provider" is an agent CLI: claude-code, codex, and later cursor/grok/opencode.
 */

export type ProviderId = "claude-code" | "codex" | "cursor" | "grok" | "opencode";

/** The auth action a single provider needs. */
export type AuthStepKind =
  | "claude-subscription" // interactive /login — required for Podway native Remote Control
  | "codex-device"; // ChatGPT device-auth

export interface AuthStep {
  provider: ProviderId;
  kind: AuthStepKind;
}
