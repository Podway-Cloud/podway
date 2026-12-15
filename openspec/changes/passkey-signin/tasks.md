## 1. Passkey sign-in

- [x] 1.1 Add `@better-auth/passkey@1.6.23` (pinned) to `packages/auth` and `apps/web`; `isPasskeyEnabled`; mount the plugin only when enabled. Verify: auth unit test (fails when the rule is broken).
- [x] 1.2 Table `passkey` + migration 0082 (additive) + journal. Verify: e2e stack migrates and the flow writes rows.
- [x] 1.3 Sign-in page: "Sign in with a passkey" first (cloud form; self-host login form, not first-run setup). Verify: e2e.
- [x] 1.4 Settings → Passkeys: add, list (name, added, last used), Remove… with useConfirm. Verify: e2e.
- [x] 1.5 `last_used_at` stamped on passkey sign-in. Verify: e2e ("Last used" changes after sign-in).
- [x] 1.6 e2e with a Chromium virtual authenticator: add → sign out → sign in → remove; a device with no passkey gets the calm message. Verify: fails with the plugin off.
- [ ] 1.7 Live check on podway.io after deploy: add a real passkey (iPhone / Mac), sign out, sign in with it.
