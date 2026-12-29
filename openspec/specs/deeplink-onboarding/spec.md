# deeplink-onboarding Specification

## Purpose
TBD - created by archiving change add-deeplink-onboarding. Update Purpose after archive.

## Requirements

### Requirement: A deep link drops a user into a prefilled create flow for a chosen app

The platform SHALL expose a `/start?app=<slug>&ref=<source>` entry route. `app` preselects a catalog
app by slug; `ref` is an opaque attribution source. Visiting `/start`:

- SHALL validate `app` against the catalog; an unknown/absent `app` SHALL fall back to the normal
  catalog rather than error or launch anything.
- SHALL accept `tab=apps` for catalog links, preserve it through sign-in, and show the apps first
  when no valid app or size launches a prefilled wizard. Other tab values SHALL be ignored.
- SHALL accept `all=1` ("Explore all N apps"), preserve it through sign-in, and pass it with `ref` to the
  catalog, so a signed-in user with no pods sees the FULL catalog instead of "Start your first pod".
- SHALL route an already-authenticated user to the create wizard PREFILLED for `app`, and an
  unauthenticated user to sign-in first (carrying the selection — see the signin-experience delta).
- SHALL NEVER create a pod on its own. A pod is created only by an explicit user action. The signed-out
  "Sign in and create" tap IS that action (owner, 2026-11-12): after sign-in the wizard SHALL send the
  draft saved before sign-in by itself, once per tab (`go=1` + the saved draft; a bare `go=1` without a
  draft, a reload, or a failed create SHALL NOT send again), showing "Creating your <app>…". It SHALL send
  the draft only after the draft's fields are applied, so the pod gets the name the visitor typed before
  signing in, never the default name.
- A deep-link create of the same app within 10 minutes of the user's previous one (that still exists)
  SHALL open that pod instead of creating another. Creates from the catalog are not affected.

#### Scenario: Deep link preselects the app

- **WHEN** an authenticated user opens `/start?app=baserow&ref=hn`
- **THEN** the create wizard SHALL open with Baserow already selected and a pod name pre-generated, with a
  single explicit Create the user must click

#### Scenario: One tap before sign-in is enough

- **WHEN** a signed-out visitor opens `/start?app=uptime-kuma&ref=docs-uptime-kuma`, taps "Sign in and
  create" and signs in
- **THEN** the pod SHALL be created without a second tap, and opening the same link again within 10
  minutes SHALL open that pod, never a second one

#### Scenario: Unknown app falls back safely

- **WHEN** `/start?app=does-not-exist` is opened
- **THEN** the user SHALL land on the normal catalog with no error page and no pod created

#### Scenario: A hidden app's link falls back like an unknown one

- **WHEN** `/start?app=<slug>` names an app in the hidden list (committed, but its template may not be in
  the pod image yet, e.g. `firefly-iii`), signed in or signed out
- **THEN** it SHALL behave exactly like an unknown app: the normal flow, no wizard for that app, no pod

#### Scenario: App catalog link survives sign-in

- **WHEN** a visitor opens `/start?tab=apps&ref=selfhost-landing` and signs in
- **THEN** Create a pod SHALL open with the Apps tab active and no pod created

#### Scenario: "Explore all N apps" opens the full catalog for a new user

- **WHEN** a signed-in cloud user with no pods opens `/start?tab=apps&all=1&ref=selfhost-full-catalog`
- **THEN** they SHALL land on `/dashboard/create?tab=apps&all=1&ref=selfhost-full-catalog` with every catalog
  app (the same count the landing's link names), not the first-pod screen

### Requirement: A deep link MAY preselect a pod size, including a size-only (no-app) launch

The `/start` entry SHALL accept an optional `size=<tier>` param, validated against the tier list
(unknown ⇒ ignored, the env default stands). When `size` is present WITHOUT `app`, `/start` SHALL
open the create wizard for a blank bring-your-own-repo workspace at that size — the path a landing
pricing card takes ("launch a pod at this size"). The chosen size SHALL be floored to the target
env's `minSize` so an app cannot start below its supported tier. As with `app`, `/start` SHALL carry
`size` through sign-in and SHALL NEVER create a pod on its own. An explicit `size` in the link SHALL
win over an older wizard draft saved in the same browser tab; a reload mid-wizard (no `size` in the
URL) SHALL still restore the draft's size.

#### Scenario: A pricing card preselects the size on a blank workspace

- **WHEN** an authenticated user opens `/start?size=xl&ref=pricing`
- **THEN** the create wizard SHALL open for the blank workspace with the XL tier preselected and the
  name field focused, and a single explicit Create the user must click

### Requirement: First-touch referral attribution is stored on the account and the pod

The platform SHALL record the deep link's `ref` as first-touch attribution: on the user's account when
the account has no `ref` yet (NEVER overwriting an existing value), and on each pod created while a
`ref` is active. Attribution SHALL be queryable from the datastore; no dashboard is required in v1.
`ref` SHALL be treated as opaque, length-capped, charset-restricted text — stored verbatim, never
rendered as trusted markup.
The first page's `utm_*` tags (source, medium, campaign, content, term; each value held to the `ref`
charset) SHALL ride the same way: a first-party `pw_utm` cookie set once on a page load, written once to
the account's `first_touch_utm` at sign-in (never overwritten).
The first page load's referrer and landing path SHALL ride the same way: a first-party `pw_ft` cookie set
on the first real page load (`Sec-Fetch-Dest: document` or absent; never a fetch, a redirect or a crawler)
that finds no `pw_ft`, and NEVER replaced. The referrer is the page request's `Referer` reduced to origin +
path (no query string or hash), empty for a direct or same-site visit (same host, `www.` ignored); the landing
path is the path only. At sign-in both are written once to the account's `first_touch_referrer` (null when
empty) and `first_touch_path` (set together; a non-null path means already applied). Like `pw_ref`/`pw_utm`,
this cookie is first-party attribution set without the analytics cookie-consent gate.

#### Scenario: Ref is captured first-touch on the account

- **WHEN** a brand-new user arrives via `/start?ref=partnerX` and creates their account
- **THEN** the account's `ref` SHALL be set to `partnerX`, and a later arrival via `?ref=partnerY` for
  the same account SHALL NOT overwrite it

#### Scenario: A link prefetch does not set the ref cookie

- **WHEN** the browser fetches a `?ref=` URL in the background (`Sec-Fetch-Dest: empty`: a Next link prefetch
  or client-side navigation)
- **THEN** the first-touch `pw_ref` cookie SHALL NOT be set; only a page load of a `?ref=` URL sets it (Next
  strips its own router headers before middleware, so they cannot be the signal)

#### Scenario: First-touch referrer and landing path are captured once

- **WHEN** a visitor first opens `/blog/x?utm_source=y` from `https://news.example.com/item?id=7`, later
  arrives again from another site, and then signs up
- **THEN** the account SHALL get `first_touch_referrer = https://news.example.com/item` and
  `first_touch_path = /blog/x`; the later visit SHALL NOT change them, and a visit from the site's own
  pages SHALL store an empty (null) referrer

#### Scenario: Ref is copied onto the created pod

- **WHEN** that user creates a pod while their session carries `ref=partnerX`
- **THEN** the pod SHALL record `ref=partnerX`, so the machine is later attributable to its source

### Requirement: Post-create walkthrough shows the app and how to steer it

After a deep-link create, the user SHALL see a walkthrough of exactly two cards: Card A "your <app> is
live" linking to the app's preview/open URL, and Card B "steer it from Claude" with an Open-in-Claude
action plus a one-line prompt hint for the AI admin. No more than two cards in v1. An app
pod without a connected agent SHALL NOT get this walkthrough: its own first screens (dashboard spec) already say
what to do (owner, 2026-12-29).

#### Scenario: The two cards appear after create

- **WHEN** the pod finishes provisioning from a deep-link create
- **THEN** the user SHALL see Card A (open the live app) and Card B (Open-in-Claude + what to say), and
  no third card

### Requirement: The signed-out app page names the app and what happens next

A signed-out `/start?app=<app>` for a `kind: app` env SHALL show the heading "Host <App> on Podway" with the
app's logo; a subhead saying Podway installs it, updates it safely every week and restarts it if it goes down
(plus the shared free-offer sentence where billing offers a free pod; no card wording); the small line
"Optional: connect Claude or ChatGPT on your own plan."; one "AI admin" chip on the More options row instead of
the agent names; and under the Create button a per-app next-steps line: an app whose manifest declares a
`signIn` secret says to sign in (as its user) with the password from the Secrets tab, any other says to sign in
and set up the admin account. When a `/host/<app>` page exists, one quiet same-tab link "What you get with
<App> on Podway →" follows. Non-app envs and links without `app=` keep their previous titles.

#### Scenario: A docs link for an app with a generated password
- **WHEN** a signed-out visitor opens `/start?app=listmonk&ref=docs-listmonk`
- **THEN** the page says "Host listmonk on Podway", "Next you get your listmonk link. Then you sign in as admin
  with the password from your Secrets tab.", and links to `/host/listmonk` in the same tab
