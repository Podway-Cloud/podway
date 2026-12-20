# auth Specification

## Purpose
Establishes user authentication via GitHub OAuth, persistent sessions, and the bridge from an authenticated identity to the ownerId used for authorization. It also provides the database foundation — testable in-process Postgres for tests and Neon in production — and keeps secrets server-only.
## Requirements
### Requirement: Social sign-in (GitHub, and Google when configured)

Users SHALL authenticate to Podway via social OAuth. GitHub is always offered; Google is offered
ADDITIONALLY when its credentials (`GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET`) are configured, and
the sign-in page SHALL show the Google button only then. On first sign-in a Podway user record SHALL
be created and linked to the OAuth account; on later sign-ins the existing user SHALL be resolved.
Podway SHALL NOT store passwords (cloud). Cloud auth counts as configured when at least one provider
(GitHub or Google) is set.

#### Scenario: First sign-in creates a linked user

- **WHEN** a user completes GitHub OAuth for the first time
- **THEN** a Podway user record SHALL be created, linked to that GitHub account, and a session
  SHALL be established

#### Scenario: Returning sign-in resolves the same user

- **WHEN** a previously-linked GitHub account signs in again
- **THEN** the same Podway user SHALL be resolved (no duplicate user), with a new session

### Requirement: Sign-in passes a Cloudflare Turnstile check

On cloud, when both `TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY` are set (owner, 2026-12-20; a bot farm
signed up every ~10 minutes), the sign-in page SHALL render a Cloudflare Turnstile widget (managed,
`interaction-only`: invisible unless Cloudflare wants a click) and send its single-use token as
`x-captcha-response` with the GitHub/Google and passkey sign-ins. The server (better-auth's captcha plugin,
endpoints `/sign-in/social` and `/passkey/verify-authentication`) SHALL verify the token with Cloudflare's
siteverify BEFORE starting the social sign-in, so a direct call to the auth endpoint without a valid token gets
no OAuth state and creates no account. Without both keys, and always on self-host, there is no widget and no
check. Email+password (e2e test login, the self-host owner) is not gated. The sign-in page is the one place
`/start`'s "Sign in and create" step sends visitors, so it is covered too.

#### Scenario: A bot calls the sign-in endpoint directly
- **WHEN** `POST /api/auth/sign-in/social` arrives with no token, or one siteverify rejects
- **THEN** it is refused (400 / 403) and no sign-in starts

#### Scenario: A person signs in
- **WHEN** the widget's token is valid
- **THEN** the GitHub/Google sign-in starts as before

### Requirement: One account per verified email across GitHub and Google

A sign-in with a provider the user has not used before SHALL land on their EXISTING Podway user when
the emails match case-insensitively, linking a second account row to that user. It SHALL link only
when the provider verified the incoming email (Google `email_verified`, GitHub's `/user/emails`
`verified` flag) AND the existing user's email is verified; otherwise the sign-in SHALL be refused
with `account_not_linked`, and the sign-in page SHALL explain it in words. No provider is "trusted"
past the verified check (better-auth `trustedProviders` stays unset: in 1.6 it skips that check). In
OSS, linking can only reach the single owner; a different email still cannot create a second owner.

#### Scenario: GitHub first, then Google (or the reverse)

- **WHEN** a user who signed up with GitHub signs in with Google using the same verified email (any case)
- **THEN** they SHALL land on the same user id, now with both a `github` and a `google` account row

#### Scenario: An unverified email never links

- **WHEN** the incoming provider email is unverified, or the existing user's email is unverified
- **THEN** no account SHALL be linked and the sign-in SHALL return to `/signin?error=account_not_linked`

### Requirement: Session management

An authenticated session SHALL persist across requests and SHALL be endable by sign-out. Session
state SHALL live in the database.

#### Scenario: Session persists

- **WHEN** a signed-in user makes a subsequent request with their session
- **THEN** the request SHALL resolve to the authenticated user

#### Scenario: Sign-out ends the session

- **WHEN** a user signs out
- **THEN** the session SHALL be invalidated and subsequent requests SHALL be unauthenticated

### Requirement: Idempotent DB reads are resilient to a transient blip

The auth layer SHALL expose a reusable `withDbRetry` helper: an IDEMPOTENT database read wrapped in
it SHALL retry a TRANSIENT connection error (a dropped pool connection, a brief network hiccup) a
small, bounded number of times before it surfaces — so a momentary blip does not hard-crash the page
to an error boundary. A NON-transient error (a real query/schema failure) SHALL surface immediately
without retry, and if every retry still blips (a genuine outage) the error SHALL surface so the page
can degrade rather than hang. The session read, the approval gate, and the dashboard's pod-list load
SHALL use it. Only READS are wrapped — retrying a write could double-apply it.

#### Scenario: A momentary connection drop is retried, not fatal

- **WHEN** the session read hits a transient connection error but the connection recovers within the
  retry budget
- **THEN** the read SHALL succeed on a retry and the request SHALL resolve normally, with no error page

#### Scenario: A real error is not retried

- **WHEN** the session read fails with a non-connection error (e.g. a schema/query fault)
- **THEN** it SHALL surface immediately, without retrying

### Requirement: Identity to ownerId bridge

The system SHALL expose a helper that resolves the current session to a user id, and that id SHALL
be the `ownerId` used with the control plane. Unauthenticated requests SHALL resolve to no user.

#### Scenario: Authenticated request yields an ownerId

- **WHEN** `getCurrentUser()` runs within an authenticated request
- **THEN** it SHALL return the user id used as `ownerId` for `PodService` calls

#### Scenario: Unauthenticated request is gated

- **WHEN** `requireUser()` runs without a valid session
- **THEN** it SHALL reject the request as unauthenticated, and no control-plane operation SHALL run

### Requirement: Database foundation with a testable connection

Persistence SHALL use Drizzle over Postgres, behind a connection factory that selects the driver
by environment: Neon serverless in production and an in-process Postgres (pglite) in tests, so
database code is verifiable without an external database.

#### Scenario: Tests run against in-process Postgres

- **WHEN** the test suite constructs the database
- **THEN** it SHALL use the in-process driver and apply the schema without any network access

#### Scenario: Production uses Neon

- **WHEN** the app runs with a Neon connection string configured
- **THEN** the factory SHALL use the Neon serverless driver

### Requirement: Server-only secrets

OAuth client secrets and the auth signing secret SHALL be server-only configuration and SHALL
NOT appear in the repository or reach the browser.

#### Scenario: Secrets are not client-exposed

- **WHEN** the app is built
- **THEN** the GitHub client secret and auth secret SHALL be read only on the server (env /
  platform secrets) and SHALL NOT be bundled into client code

