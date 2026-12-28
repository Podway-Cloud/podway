# signin-experience Specification

## Purpose
Defines the branded sign-in page: a focused, responsive surface that explains the private-alpha access context and the scope of GitHub authentication, with accessible OAuth action states including failure handling. It preserves a safe internal post-sign-in destination, rejects unsafe redirects, and offers return navigation to the landing page.

## Requirements

### Requirement: Pages hydrate on iOS 15 browsers
The web app's client JavaScript SHALL parse on Safari 15 / iOS 15 (WebKit 15, e.g. an iPad Air 2 on
iOS 15.8, where Chrome uses the same engine), so sign-in and every other page become interactive
there. `apps/web/package.json` `browserslist` SHALL include `safari >= 15` and `ios_saf >= 15`
(Next applies it to app code AND its own client runtime), and `pnpm build` SHALL fail when any
emitted chunk in `.next/static` contains a class static block, RegExp lookbehind, the RegExp `v`
flag, or an un-feature-detected iOS-15-missing API (`apps/web/scripts/check-legacy-syntax.mjs`).

#### Scenario: Visitor opens sign-in on iOS 15
- **WHEN** a visitor on iOS 15 Safari opens `/signin`
- **THEN** the page SHALL hydrate and the sign-in buttons SHALL respond

#### Scenario: A dependency ships newer syntax
- **WHEN** a production build emits a client chunk with a class `static {}` block
- **THEN** the build SHALL fail and name the chunk

### Requirement: Focused branded sign-in surface
The `/signin` page SHALL present a substantial, branded authentication surface that clearly
continues the public Podway experience without reproducing the full landing page. It SHALL use a
generously sized, focused sign-in panel on larger viewports and become a full-height authentication
surface on narrow viewports.

#### Scenario: Visitor opens sign-in on desktop
- **GIVEN** the visitor is signed out on a desktop-sized viewport
- **WHEN** the visitor opens `/signin`
- **THEN** the page SHALL show Podway identity, clear private-alpha context, and a visually prominent
  authentication action without a small isolated card in an empty viewport

#### Scenario: Visitor opens sign-in on a phone
- **GIVEN** the viewport is 320px wide
- **WHEN** the visitor opens `/signin`
- **THEN** the sign-in heading, access explanation, GitHub action, and return navigation SHALL remain
  readable and reachable without horizontal overflow or competing decorative content

### Requirement: Clear private-alpha access context
The sign-in surface SHALL explain that the same GitHub action lets a returning user sign in and a
new visitor request private-alpha access. It SHALL describe the post-authentication path without
promising immediate approval.

#### Scenario: New visitor evaluates the GitHub action
- **GIVEN** the visitor does not yet have a Podway account
- **WHEN** the visitor reads the sign-in panel
- **THEN** the page SHALL make clear that GitHub authentication only creates their Podway account, which
  can use the product at once (sign-up is open, 2026-11-02)

#### Scenario: Returning user evaluates the GitHub action
- **GIVEN** the visitor already has a Podway account
- **WHEN** the visitor reads the sign-in panel
- **THEN** the same GitHub action SHALL be clearly usable to return to the requested Podway surface

### Requirement: Accessible GitHub OAuth action states
The GitHub OAuth action SHALL use a semantic button with a descriptive accessible name, visible
keyboard focus, a touch target at least 44 CSS pixels high, and distinct idle, redirecting, and
recoverable failure states. Repeated activation SHALL be prevented while redirect initiation is in
progress.

#### Scenario: Visitor starts GitHub authentication
- **GIVEN** the GitHub action is idle
- **WHEN** the visitor activates it with a pointer or keyboard
- **THEN** the action SHALL identify redirect progress, prevent duplicate activation, and start the
  existing better-auth GitHub OAuth flow

#### Scenario: OAuth initiation fails
- **GIVEN** GitHub OAuth initiation returns an error or throws before navigation
- **WHEN** the failure is received
- **THEN** the page SHALL show a readable error, restore the action to an operable state, and allow
  the visitor to retry

### Requirement: Redirects are built from the app's public origin

Any redirect the app sends a browser to SHALL be built from the app's PUBLIC origin, never from the
origin of the incoming request.

Behind a proxy the request's own origin is the internal bind address, so a redirect derived from it
sends the visitor to `https://0.0.0.0:3000/…`, which cannot load. This has shipped twice — the GitHub
OAuth callback (2026-08-31) and the preview sign-in bounce (2026-09-06, seen as "the in-cockpit
preview shows a broken page"). Both times the redirect looked correct in code and was dead in
production.

The public origin SHALL be taken from the configured canonical URL where one exists, since that is
the domain sessions and OAuth callbacks are registered under. Where none is configured — local
development and self-host — the request host MAY be used.

A bind address SHALL NOT be used to construct a redirect even as a fallback. Failing the request is
correct there: an error the caller can surface is better than sending a person to a URL that cannot
load.

#### Scenario: A signed-out visitor opens an owner-only preview

- **WHEN** the preview auth bounce redirects them to sign in
- **THEN** the destination SHALL be on the app's public origin, and SHALL NOT be the internal bind
  address

#### Scenario: No public origin can be determined

- **WHEN** no canonical URL is configured and the request carries only a bind address
- **THEN** the request SHALL fail rather than redirect to an unreachable URL

### Requirement: Destination and return navigation
The sign-in experience SHALL preserve an internal requested destination through GitHub OAuth,
default to `/dashboard` when no valid destination exists, and provide a clear route back to the
Podway landing page. External or protocol-relative destinations SHALL NOT be accepted.

#### Scenario: Internal destination survives sign-in
- **GIVEN** the visitor opens `/signin` with a valid internal `next` destination
- **WHEN** GitHub OAuth is initiated
- **THEN** that internal destination SHALL be passed as the callback destination

#### Scenario: A signed-out gated deep link carries its destination
- **GIVEN** a signed-out visitor opens a gated page (`/dashboard/*`, `/pods/*`), e.g. `/dashboard/settings`
- **WHEN** the page's `requireUser` redirects to sign-in
- **THEN** the redirect SHALL be `/signin?next=<that path + query>` (the proxy passes the path to the
  page in a request header it overwrites; the value goes through the same same-origin validation), and
  after sign-in the visitor lands on that page; a bare `/dashboard` redirects to plain `/signin`

#### Scenario: Unsafe destination is supplied
- **GIVEN** the `next` value is external, protocol-relative, or otherwise not a safe local path
- **WHEN** the sign-in page resolves its callback destination
- **THEN** the callback destination SHALL fall back to `/dashboard`

#### Scenario: Visitor returns to the landing page
- **GIVEN** the visitor decides not to authenticate
- **WHEN** the visitor activates the return navigation
- **THEN** the visitor SHALL be taken to `/`

### Requirement: Self-host sign-in pre-fills the owner's real email

In the OSS/self-host edition the sign-in form SHALL pre-fill the owner's email. When an owner
account already exists, the pre-filled value SHALL be read from that account, NOT from a
configured or hardcoded default. A default SHALL be used only for first-run setup, before any
owner exists.

This matters because the default's domain is not stable: it moved with the podbay→podway rename.
An owner created under the old default and shown the new one would be told their password was
wrong for an address they never used.

Whether the form shows first-run SETUP or normal LOGIN SHALL remain gated on the presence of a
password credential, not on the email lookup — a missing user row must not demote a real owner to
first-run setup.

#### Scenario: An owner created under an older default signs in

- **WHEN** the sign-in page renders and an owner account exists
- **THEN** the form SHALL pre-fill that account's actual email, whatever default was in effect
  when it was created

#### Scenario: First run, before any owner exists

- **WHEN** no owner account exists yet
- **THEN** the form SHALL pre-fill the configured default (`PODWAY_AUTH_EMAIL`, else a
  valid-format placeholder), which the owner may replace with their real address

### Requirement: Clear authentication scope
Sign-in copy SHALL describe GitHub as the Podway account identity provider and SHALL NOT imply that
GitHub OAuth authenticates Claude Code, Codex, repositories, or model subscriptions.

#### Scenario: Visitor reads the identity explanation
- **GIVEN** the GitHub sign-in action is visible
- **WHEN** the visitor reads its supporting note
- **THEN** GitHub SHALL be described only as the Podway account sign-in method, separate from code
  access and Claude or Codex authentication

### Requirement: Social sign-in reports how it ended

A Google/GitHub sign-in SHALL return to `/signin` with better-auth's `?error=` code when the provider or
better-auth refuses or the visitor cancels, and the page SHALL say that sign-in did not finish. The first
page load after the round trip SHALL send one `sign_in_result` event: `ok` when it lands anywhere but
`/signin`, `error` (with the code only) when it lands back on `/signin?error=`. No email, token or user id
in the event. The post-deploy smoke SHALL check the social endpoint without starting a real OAuth flow
(no OAuth state row), so deploys never look like abandoned logins.

#### Scenario: The visitor cancels at GitHub
- **WHEN** GitHub returns `access_denied`
- **THEN** the visitor lands on `/signin` with a "did not finish" message and a `sign_in_result` error event
  with `error=access_denied` is sent

### Requirement: Sign-in does not depend on analytics

The sign-in control SHALL start authentication regardless of whether the analytics client is
present, initialised, or functional. Instrumentation placed BEFORE the redirect makes an
adblocker, a missing token or a browser extension indistinguishable from a broken button —
the user clicks "Continue with GitHub" and nothing happens, with no error to report.

#### Scenario: Analytics is blocked or absent

- **WHEN** the user clicks the GitHub sign-in control and the analytics client throws
- **THEN** the OAuth redirect SHALL still occur

### Requirement: Sign-in carries a deep-link app+ref selection across the OAuth round-trip

When a user reaches sign-in from a `/start?app=<slug>&ref=<source>` deep link, the sign-in flow SHALL
preserve `app` and `ref` across the GitHub OAuth redirect so the user lands back on the prefilled
create flow with attribution intact. The selection SHALL be carried by the flow's own round-tripped
state (the OAuth `state`/callback and/or a short-lived signed cookie set on `/start`), NOT by a bare
query parameter that is lost on redirect. `ref` SHALL additionally be persisted as first-touch account
attribution at login, so it survives beyond the transient carrier.

#### Scenario: A first-time visitor keeps the selection through OAuth

- **WHEN** an unauthenticated visitor opens `/start?app=baserow&ref=hn` and completes GitHub sign-in
- **THEN** after the OAuth redirect they SHALL land on the create wizard prefilled for Baserow, and their
  account SHALL carry the first-touch `ref=hn`

#### Scenario: Missing app+ref is a normal sign-in

- **WHEN** a user signs in without a deep-link selection
- **THEN** sign-in SHALL behave exactly as before, with no attribution written and no forced app

### Requirement: An app link shows the create wizard before sign-in

On cloud, a signed-out visitor opening `/start?app=<app>` SHALL see that app's create wizard (size,
name, the "free" label) without an account. "Create" SHALL send them to `/signin?next=/start?…`, and the
wizard's saved draft SHALL bring their choices back after sign-in. No pod SHALL be created before
sign-in. Self-host and the catalog link (`/start?tab=apps`) keep sign-in first. A BYO-repo link shows the
wizard first too since its repo became optional (#512; GTM, 2026-10-24: email visitors saw no offer before
the sign-in ask). With billing on and a free allowance, the page is titled "Create your free pod" and says
"During early access, one Small pod is free. About a minute: sign in, name it, it runs."; the button reads "Create my
free pod" whenever the pod would be free. On a phone the cookie bar is one short line.

#### Scenario: A visitor picks Uptime Kuma from the landing

- **WHEN** a signed-out visitor opens `/start?app=uptime-kuma`, names the pod and clicks Create
- **THEN** they are asked to sign in, and after sign-in the wizard shows the name they typed

### Requirement: The catalog link shows the catalog before sign-in

On cloud, a signed-out visitor opening `/start?tab=apps` (the landing's main button) SHALL see the app
catalog without an account. Each card SHALL open `/start?app=<app>` with the same `ref` (the signed-out
wizard). Signed in, the link still goes to the dashboard catalog. Self-host keeps sign-in first.

#### Scenario: A visitor clicks "Start free"

- **WHEN** a signed-out visitor opens `/start?tab=apps&ref=x` and clicks an app card
- **THEN** they see that app's wizard at `/start?app=<app>&ref=x`, still signed out

### Requirement: Passkey sign-in

Podway SHALL offer passkey sign-in to existing accounts wherever it knows its own https URL (or localhost
for development): a quiet "Sign in with a passkey" text link below the main buttons (GitHub and Google; on
self-host, the password form). It is never the first or a filled button: 73 visitors pressed it in 14 days and
16 users have a passkey (2026-12-23). It SHALL be a real button, reachable by keyboard.
A passkey is added in Settings by a signed-in user and is bound to Podway's hostname. GitHub and Google
sign-in stay. A self-host install without an https `BETTER_AUTH_URL` shows no passkey option.

#### Scenario: Add a passkey, then sign in with it
- **WHEN** a signed-in user adds a passkey in Settings, signs out, and chooses "Sign in with a passkey"
- **THEN** they are signed in to their account and the passkey's "Last used" date is set

#### Scenario: No passkey on this device
- **WHEN** a visitor chooses "Sign in with a passkey" and the browser finds none (or they cancel)
- **THEN** the page stays on sign-in and says to use GitHub or Google, then add a passkey in Settings

#### Scenario: A passkey sign-in reports how it ended
- **WHEN** a passkey sign-in ends
- **THEN** one `sign_in_result` event with `provider=passkey` SHALL be sent: `ok` from the page it lands on, or
  `error` with `cancelled_or_no_passkey` (browsers report the two the same way) or the refusal's own code
  (e.g. `PASSKEY_NOT_FOUND`), and no email, token or user id

### Requirement: Manage passkeys in Settings

Settings SHALL list the user's passkeys with their name, the date added and the date last used, and SHALL
let the user add one and remove one. Removing asks first and says that GitHub and Google still work.

#### Scenario: Remove a passkey
- **WHEN** the user confirms "Remove" for a passkey
- **THEN** it disappears from the list and can no longer sign in

#### Scenario: Adding a passkey on an old sign-in
- **WHEN** the user's sign-in is more than a day old (the auth library only lets a sign-in from the last
  24 hours add a passkey) and they choose "Add a passkey…"
- **THEN** the card SHALL say to sign in again first and offer "Sign in again", which signs out and returns
  to the Sign-in settings page after the new sign-in; any other failure SHALL show its reason

### Requirement: Search engines skip the sign-in page

`/signin` SHALL send `noindex, follow`: private links redirect to it with a different `?next=` each, and search
engines listed those as duplicate pages.

#### Scenario: A crawler follows a private link
- **WHEN** a crawler opens `/signin?next=/dashboard`
- **THEN** the page SHALL carry a robots meta tag with `noindex`
