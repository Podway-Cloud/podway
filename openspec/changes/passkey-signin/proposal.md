## Why

The owner asked (2026-11-04) for passkey sign-in to Podway's own login. A passkey signs you in with your
face, fingerprint or device PIN: nothing to type and nothing to phish. GitHub and Google stay.

This is only Podway's login. It does not change the Claude login on a pod (that is Anthropic's, with its
own fixed ~30-day limit).

## What Changes

- Add better-auth's official passkey plugin (`@better-auth/passkey`, pinned to the installed better-auth
  version, 1.6.23).
- New table `passkey` (migration 0082, additive): the plugin's fields plus `last_used_at`.
- Sign-in page: "Sign in with a passkey" first, above GitHub and Google.
- Settings: a Passkeys card: Add a passkey…, the list (name, added, last used), Remove… with a confirm.
- A first-time visitor still signs up with GitHub or Google; a passkey is added afterwards in Settings.
- Passkeys are on only where Podway knows its own https URL (or localhost for dev/e2e).

## Impact

- Code: `packages/auth` (plugin + `isPasskeyEnabled`), `packages/db` (table + migration), web sign-in
  form, Settings, `lib/passkey-actions.ts`, `lib/auth-client.ts`.
- Both editions: cloud always (BETTER_AUTH_URL=https://podway.io); self-host only once its owner sets an
  https BETTER_AUTH_URL. The migration is plain Postgres, applied on both.
- No admin step-up (owner: "Sign-in only").
