## Decisions

**D1 — better-auth's own plugin.** `@better-auth/passkey@1.6.23` (the plugin moved out of `better-auth`
core in 1.6). It uses SimpleWebAuthn, checks the origin and RP ID, stores the challenge in a signed cookie,
and keeps the counter. No other auth library.

**D2 — When passkeys are on (`isPasskeyEnabled`).** A passkey is bound to the RP ID (the site's hostname)
and WebAuthn needs a secure context. So passkeys are on only when `BETTER_AUTH_URL` is set and is https,
or is localhost (dev, e2e). The RP ID is that URL's hostname (the plugin default): `podway.io` in prod.
- Cloud: always on.
- Self-host: on once the owner sets an https `BETTER_AUTH_URL`. A bare `http://<ip>:8080` install has no
  stable hostname and no secure context, so it gets no passkey button (the routes are not mounted).
- Alternative rejected: an RP ID taken from the request host. A changing host would orphan every passkey.

**D3 — Sign-up stays social.** better-auth's passkey registration needs a session by default
(`requireSession: true`), so a passkey is always attached to an account made with GitHub or Google (or
the self-host owner's email + password). The sign-in button is for existing accounts.

**D4 — "Last used".** The plugin stores no last-use time. Our `authentication.afterVerification`
callback sets `passkey.last_used_at` for the credential that signed in. Best effort: a failed write
never fails the sign-in.

**D5 — Names.** When the browser gives no name, the registration callback names the passkey from its
AAGUID (the plugin's `getAuthenticatorName`, e.g. "iCloud Keychain").

**D6 — Errors.** Browsers report "cancelled" and "no passkey here" the same way (NotAllowedError), so the
sign-in page shows one calm line: "Passkey sign-in did not finish. No passkey for Podway yet? Use GitHub
or Google, then add one in Settings."

**D7 — Security.** No key material is logged or returned by our code (the list action returns only id,
name and dates). Delete and add go through the plugin's routes, which check the session and ownership.
better-auth's built-in rate limit applies to the passkey routes.

## Risks

- A passkey made on `localhost` does not work on podway.io (different RP ID). Expected; only for dev.
- Conditional UI (passkey autofill in a username field) is not used: the cloud form has no username field.
