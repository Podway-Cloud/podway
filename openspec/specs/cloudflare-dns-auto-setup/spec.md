# cloudflare-dns-auto-setup Specification

## Purpose
For a custom domain whose zone is on Cloudflare, the owner clicks "Connect Cloudflare", consents on Cloudflare's OAuth screen, and the platform writes the domain's required DNS records (the CNAME to the podway edge and the `_podway-challenge` ownership TXT) for them — no API token, no hand-copying. The OAuth access token is used server-side once and dropped. Manual DNS records stay the universal fallback for every provider. Cloud edition only.

## Requirements

### Requirement: Connecting Cloudflare writes the custom domain's records automatically

After the owner authorizes Podway via **Cloudflare OAuth** (a consent screen granting DNS-edit access to the account/zone they pick), the platform SHALL create (or update) the two records a custom domain needs — the CNAME to the podway edge and the `_podway-challenge` ownership TXT — in that zone, so the owner never adds records by hand. The owner SHALL NOT be asked to create or paste an API token. The CNAME SHALL be written with proxying DISABLED (DNS only); a proxied CNAME breaks HTTPS issuance. The operation SHALL be idempotent: an existing matching record (same name and type) is updated, not duplicated, so re-running is safe. Cloud edition only.

#### Scenario: One-click writes the records after consent

- **WHEN** the owner clicks "Connect Cloudflare", approves the requested DNS scope on Cloudflare's consent screen, and the domain's zone is on the chosen account
- **THEN** the CNAME (DNS only) and the ownership TXT SHALL be present in the zone afterward, and the wizard SHALL advance to verification — with no token step for the owner

#### Scenario: Re-running does not duplicate records

- **WHEN** the flow runs again for a domain whose records already exist
- **THEN** the existing matching records SHALL be updated in place (never duplicated), and a CNAME that had been switched to proxied SHALL be corrected back to DNS only

### Requirement: The OAuth token is server-side, minimally retained, and never logged

The Cloudflare OAuth tokens SHALL be obtained and used only on the server. They SHALL be stored per owner, encrypted at
rest with the platform credential key, and they SHALL NEVER be sent to the browser, returned in an error, or logged.
Podway SHALL use a stored token only to add, replace and delete the records of that owner's own custom domains. It SHALL
delete only a record whose type, name and content match what Podway wrote.

#### Scenario: The token stays server-side and out of logs

- **WHEN** the OAuth flow completes (success or failure)
- **THEN** the access token SHALL never be sent to the browser, SHALL NOT appear in logs or error messages, and SHALL NOT be persisted unencrypted

#### Scenario: A forged callback is rejected

- **WHEN** the OAuth callback arrives with a missing or invalid `state`
- **THEN** it SHALL be rejected without exchanging the code or writing anything

#### Scenario: Tokens are stored encrypted
- **WHEN** the owner completes Connect Cloudflare
- **THEN** the access token (and the refresh token, when Cloudflare issues one) are stored encrypted, and no stored column contains a token in plain text

#### Scenario: A hand-changed record is left alone
- **WHEN** a domain is removed and the owner had changed one of its records to another value
- **THEN** Podway deletes only the records with its own values and keeps the changed one

### Requirement: Failures are explained and never block the manual path

The flow SHALL surface a clear, specific reason on failure — the owner declined the scope, the domain is not a zone on the chosen Cloudflare account, or the API rejected the write — and the manual DNS records SHALL remain visible throughout, so a failed or skipped Connect always leaves the owner able to add the records by hand. The write SHALL touch ONLY the two podway records (matched by exact name and type); it SHALL NOT modify or delete any of the owner's other DNS records.

#### Scenario: Cancel and refusal read differently

- **WHEN** Cloudflare returns to the callback with `error=access_denied` (the owner pressed Cancel)
- **THEN** the wizard SHALL say the connect was cancelled
- **WHEN** Cloudflare returns any other `error` (e.g. `invalid_scope`)
- **THEN** the platform SHALL log a `cloudflare_oauth_error` line (error code, truncated description, hostname — never a code or token) and the wizard SHALL say Cloudflare refused the connection, naming the short reason, with the manual records still available

#### Scenario: A name something else owns is named, with the next step, before anything is written

- **WHEN** a record's name already holds a read-only record (a Worker Custom Domain — `meta.origin_worker_id` — or another Cloudflare product's `meta.read_only` record), or a record that can't share the name (a CNAME next to any other type, either way round, proxied or not)
- **THEN** the platform SHALL read every name first and write NOTHING, and SHALL fail with reason `blocked` plus what blocks it (`worker_domain` / `managed` / `conflict`, the names, the other record's type, and the Worker's name when `GET /accounts/{id}/workers/domains` allows it — otherwise from the record meta alone)
- **AND** the wizard SHALL show ONE line naming the blocker and the exact next step, e.g. `dedistock.com is used by your Cloudflare Worker "dedistock". In Cloudflare, open Workers → dedistock → Settings → Domains & Routes, remove dedistock.com, then click Add records now.` or `dedistock.com already has a CNAME record. Delete it in Cloudflare DNS, then click Add records now.` The OAuth callback passes it as structured params (`?cf=blocked&cfreason=&cfname=&cftype=&cfworker=`), never free text; a record of the SAME type is not a blocker (updated in place, proxied → DNS only)
- **AND** any other API rejection SHALL keep Cloudflare's own message (`?cf=error&cfmsg=`), and every failed write SHALL be logged (`cf_dns_write_failed`, `cf_oauth_write_failed`) with the reason and Cloudflare's message — never the token

#### Scenario: One Cloudflare status at a time

- **WHEN** the owner is connected to Cloudflare and a write failed (on return from Connect, on Save, or on Add records now)
- **THEN** the failure line SHALL replace "Connected to Cloudflare. Podway adds and removes these records for you." in the Cloudflare box (with Add records now and Disconnect kept); the two SHALL never show together, and a later successful write SHALL clear the failure

#### Scenario: A domain that isn't on the chosen account falls back cleanly

- **WHEN** the owner authorizes but the domain's zone is not on the account they picked
- **THEN** the platform SHALL say so plainly and SHALL leave the manual records available, having changed nothing

### Requirement: A Cloudflare connection stays connected

With a stored connection, saving a custom domain on any of the owner's pods SHALL write its records without a new
consent. Replacing a domain SHALL remove the old records and write the new ones. "Cancel setup" and "Disconnect domain"
SHALL remove the records. Each of these is best-effort: a Cloudflare failure SHALL NOT block the domain change, and the
wizard SHALL say to add or delete the records by hand. The wizard SHALL show "Connected to Cloudflare" with a Disconnect
button, and Disconnect SHALL forget the stored tokens. An expired access token SHALL be refreshed with the stored
refresh token; with no refresh token, the wizard SHALL say that the connection has ended and offer Connect again.

#### Scenario: Save, replace, cancel
- **WHEN** a connected owner saves `shop.example.com`, then replaces it with `blog.example.com`, then cancels the setup
- **THEN** Cloudflare first holds the `shop` CNAME and TXT, then only the `blog` CNAME and TXT, then none

#### Scenario: Disconnect
- **WHEN** the owner clicks Disconnect
- **THEN** the stored tokens are deleted and the wizard offers Connect Cloudflare again
