## Why

Owner decision (2026-11-02): "Connect Cloudflare" should stay connected. Today the OAuth token is used once and dropped
(archived change `cloudflare-dns-auto-setup`, D3). So the owner must consent again for every new domain. When a domain is
changed or removed, the old Podway records also stay in their zone, and the owner must delete them by hand.

## What Changes

- The OAuth tokens are stored per owner, ENCRYPTED at rest (AES-256-GCM under `PODWAY_CRED_KEY`, the same helper as
  `github_connections` and pod secrets). They never reach the browser or a log.
- With a stored connection, Podway does these things without a new consent:
  - writes the records when a domain is saved (on any of the owner's pods),
  - replaces them when the domain changes,
  - deletes its own records on "Cancel setup", "Disconnect domain" and replace.
- An expired access token is refreshed with the refresh token, when Cloudflare issued one. Without a refresh token, the
  connection ends at expiry and the wizard asks to Connect again.
- The wizard shows "Connected to Cloudflare. Podway adds and removes these records for you." with a Disconnect button.
  The records stay visible.
- New table `cloudflare_connections`. The migration is additive.

## Impact

- `apps/web/lib/cloudflare-{oauth,dns,connection,connect-actions}.ts`, the OAuth callback, the custom-domain actions and
  the wizard; `packages/db` (schema + migration 0079).
- Cloud only. OSS never shows Connect: the OAuth client is not configured there.
- **Owner steps** (kept in 0asks): allow the `refresh_token` grant on the Podway OAuth client in Cloudflare. Then set
  `CLOUDFLARE_OAUTH_SCOPE="openid dns.write zone.read offline_access"`. Until then, a connection lasts as long as
  one access token.
