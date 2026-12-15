## 1. Store the connection
- [x] 1.1 Migration 0079 `cloudflare_connections` (additive) + schema.
- [x] 1.2 `lib/cloudflare-connection.ts`: store (encrypted), status, access token with refresh, disconnect. Unit tests: encrypted at rest, refresh + rotated refresh kept, expiry without refresh, refused refresh drops the row.
- [x] 1.3 OAuth: the exchange returns access + refresh + expiry; `refreshAccessToken`. The callback stores the connection.

## 2. Reuse it
- [x] 2.1 `deleteCustomDomainRecords` (only Podway's own content). Unit test: a hand-changed record is kept.
- [x] 2.2 `addCustomDomain` / `removeCustomDomain` sync Cloudflare (best-effort) and report `cloudflare: done|failed`.
- [x] 2.3 Wizard: "Connected to Cloudflare" row with Disconnect and "Add records now"; expired copy; the cancel confirm says the records are removed.
- [x] 2.4 e2e with a fake Cloudflare: save writes, replace swaps, cancel deletes, disconnect offers Connect (runs where the domain edge env is set, like the other domain specs).

## 3. Owner steps and rollout
- [ ] 3.1 Owner: allow the `refresh_token` grant on the Podway OAuth client; then set `CLOUDFLARE_OAUTH_SCOPE` with `offline_access` on podway-web.
- [ ] 3.2 Deploy web (migration via the gateway's release command: gateway first).
- [ ] 3.3 Real check: Connect on the owner's own Cloudflare domain, change it, cancel it; the records follow.
