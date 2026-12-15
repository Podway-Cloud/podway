## MODIFIED Requirements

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

## ADDED Requirements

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
