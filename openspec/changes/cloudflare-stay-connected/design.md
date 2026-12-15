## Context

The OAuth client "Podway" (private, account `7aa2…`) allows only `authorization_code`, with the scopes `dns.write` and
`zone.read`. The repo already stores an encrypted per-owner token for GitHub (`github_connections`, `@podway/shared/crypto`).

## Decisions

**D1: storage.** The new table `cloudflare_connections` has these columns: `user_id` (PK, FK cascade), `access_enc`,
`refresh_enc` (nullable), `access_expires_at` (nullable), `connected_at`. It mirrors `github_connections` and uses the
same `encryptSecret`/`decryptSecret`. One row per owner; a new Connect replaces it.
- *Alternative:* a generic `oauth_connections(provider, …)` table. Rejected: there are only 2 providers, with different
  fields. A third provider can earn the generalization.

**D2: expiry and refresh.** Every use calls `cloudflareAccessToken(userId)`:
- If the token is still valid, with a 60 s margin, it is used.
- If it is expired and a refresh token exists, Podway uses `grant_type=refresh_token` and re-stores the tokens.
  Cloudflare may rotate the refresh token, so the newest one is kept.
- If it is expired and there is no refresh token, the status is `expired` and the wizard asks to Connect again.
- If the refresh is refused (revoked), the row is deleted and the status is `none`.

`offline_access` is NOT in the default scope: asking for it while the client lacks the refresh grant would break Connect.
`CLOUDFLARE_OAUTH_SCOPE` turns it on once the owner updates the client.
- *Alternative:* ask the owner for a scoped API token to paste in. Rejected in the original design; it moves the chore to
  the owner.

**D3: what a stored token may do.** It does only what the wizard shows:
- upsert the domain's CNAME/A/AAAA and TXT records,
- delete records of the same type and name whose content equals Podway's.
A record that the owner changed by hand is never touched. Every call is best-effort: a Cloudflare failure never blocks
the domain change, and the wizard falls back to the manual records with a clear line.

**D4: when it runs.**
- In `addCustomDomain`: delete the records of the replaced domains, then write the new ones.
- In `removeCustomDomain`: delete the records.
- After a fresh Connect: the callback writes the records, as before.
- A domain saved before the Connect gets an "Add records now" button.

**D5: disconnect.** Disconnect deletes the row. The records that were written stay, because the domain may still be live.
- *ponytail:* there is no revoke call at Cloudflare yet. The owner can revoke the app in their Cloudflare profile. Add a
  revoke call if Cloudflare documents one for self-managed clients.

**D6: tests.** `PODWAY_FAKE_CLOUDFLARE_API` points the DNS client at `e2e/fake-cloudflare.ts`. It is honored only with
`PODWAY_TEST_LOGIN=1`, so production can never send a token elsewhere.

## Risks

- **A stored token is a standing DNS-write credential for the owner's zones.** Mitigations: it is encrypted at rest, it
  is used only for the owner's own domains, and the owner can disconnect at any time.
- **Without the refresh grant, "stay connected" lasts only one access-token lifetime.** That is the owner step in the
  proposal.
