# access-control Specification

## Purpose
Decides who may use the product. Sign-up is open (owner, 2026-11-02: the approval queue hurt the
conversion funnel): every signed-in user can use the cloud product, bounded by the free-pod and RAM
limits rather than a queue. Admins are an email allowlist with a backoffice. New sign-ups notify the
operator.
## Requirements
### Requirement: Sign-up is open

Every signed-in user SHALL have product access. There SHALL be no approval step, no pending page and
no pre-approve allowlist. An old `/pending` link SHALL redirect to `/dashboard`. The `approved`,
`deferred_at` and `pending_start` columns stay in the shared schema, unused (a destructive migration
would break rolling deploys and self-host); they can be dropped later. Self-host is unchanged (its
single owner already had access).

#### Scenario: A brand-new account goes straight in
- **WHEN** a new account signs in for the first time
- **THEN** it SHALL reach the dashboard and be able to create a pod, with no approval step

#### Scenario: An old pending link goes on
- **WHEN** a signed-in user opens `/pending`
- **THEN** they SHALL be redirected to `/dashboard`

### Requirement: Product surfaces and actions require a signed-in user

The product surfaces (`/dashboard`, the launcher and the pod workspace) SHALL require a signed-in
user and send anyone else to sign-in.

#### Scenario: Signed-out visitor is sent to sign-in
- **WHEN** a signed-out visitor opens a product page
- **THEN** they SHALL be redirected to sign-in

#### Scenario: Every resource-creating or money-moving action carries its own sign-in gate
- **WHEN** a caller directly invokes a Server Action that provisions a pod, starts a card-on-file flow,
  marks a card saved (which grants signup/referral credit), or creates/spends anything else
- **THEN** the action itself SHALL require a signed-in user (a Server Action is a directly-invocable
  endpoint that page gates do not protect)
- **AND** an internal helper that takes a caller-supplied owner id (e.g. reconciling a billing
  subscription for an arbitrary owner) SHALL NOT be a directly-invocable Server Action — it SHALL live
  in a server-only module, never exported from a `"use server"` file

#### Scenario: The action gate is verified at runtime, and a new ungated action fails the build
- **WHEN** the test suite validates these gates
- **THEN** it SHALL invoke a money-moving action with no session and assert the action REFUSES before
  any external/side effect, rather than only grepping the source for the gate token
- **AND** a meta-test SHALL enumerate every exported action in every `"use server"` module and FAIL
  the build if one enforces no gate (inline, via a gating helper, or an explicit allowlisted-public
  entry with a reason)

### Requirement: Admin backoffice

An admin is a signed-in user whose email is in `ADMIN_EMAILS` and is verified. `/admin` SHALL open
the Users page. Non-admins SHALL NOT reach any backoffice page.

#### Scenario: Non-admin is denied
- **WHEN** a non-admin user opens a backoffice page
- **THEN** access SHALL be denied (redirected / not-found)

#### Scenario: Admin requires a verified email, not just an allowlist match
- **WHEN** a signed-in user's email matches the admin allowlist but the auth provider has NOT verified
  that email
- **THEN** the admin gate SHALL deny them — an allowlist match alone SHALL NOT clear it

#### Scenario: A fleet-wide loader re-checks admin server-side
- **WHEN** a backoffice loader reads across every owner's pods (e.g. the fleet view)
- **THEN** it SHALL re-assert admin inside the loader, not rely solely on an outer layout/route gate a
  refactor could bypass

#### Scenario: The users table
- **WHEN** an admin opens `/admin/users`
- **THEN** it SHALL show each user's first-touch ref, claimed free-pod offer, card on file, last
  sign-in IP (cloud reads the `Fly-Client-IP` header) and how they sign in — for GitHub, the account's
  public age and repo count, flagged when under 30 days old or with no public repos (an abuse signal,
  looked up via the GitHub API and cached a day) — and link each row to `/admin/users/<id>`, the
  user's details plus their pods in the same table as `/admin/pods`
- **AND** it SHALL show how many accounts claimed each free-pod offer, against its cap

### Requirement: Sign-up funnel by ref (admin)

`/admin/funnel` SHALL show, for accounts created in the last 7, 30 or 90 days (admins excluded), per
first-touch ref plus an "All" row: signed up → created a pod (a `created` pod event, kept after deletion)
→ agent signed in (a pod's `authed_at`, or the `agent_connected` landing event) → came back (a session or
pod activity 24 h or more after sign-up). Steps are nested. It is computed from our own database, so it
needs no cookie consent (owner, 2026-10-08).

#### Scenario: A campaign link brings sign-ups
- **WHEN** two accounts first arrive with `ref=email-x` and one creates a pod
- **THEN** the `email-x` row shows 2 signed up and 1 (50%) created a pod

### Requirement: Activation milestones are recorded server-side

Three activation steps SHALL be recorded in our own database (not only PostHog), and `/admin/funnel` SHALL
show them per ref, counted among pod creators (activation funnel, 2026-12):
- **opened the app**: an `app_opened` pod event, once per pod, when the owner opens the pod's app or
  preview from the dashboard (app landing, pod card, preview card). Owner-gated server action; never blocks
  opening the app.
- **messaged the agent**: an `agent_first_message` pod event (meta `at`), once per pod, when the pod-agent's
  health reports `firstOwnerTurnMs` for a signed-in agent. Counted only under "agent signed in".
- **day-2 visit**: `user.day2_visit_at`, set once on the first dashboard or cockpit visit 20 h or more after
  sign-up. Cloud only.
"Once" holds across processes: before appending, the control plane checks the pod's timeline.

#### Scenario: The owner opens the app twice
- **WHEN** the owner opens a pod's app from the dashboard twice, on two web machines
- **THEN** the pod's timeline holds one `app_opened` event

#### Scenario: A first message before sign-in
- **WHEN** a pod reports an owner turn but its agent never signed in
- **THEN** no `agent_first_message` event is recorded

### Requirement: Signup notification

When a new user account is created and a notification channel is configured, the system SHALL send
an alert identifying the new signup. When no channel is configured, account creation SHALL proceed
normally without error.

#### Scenario: Alert on new signup

- **WHEN** a new user signs up and a Telegram channel is configured
- **THEN** an alert identifying the new user SHALL be sent to that channel

#### Scenario: Unconfigured channel is a no-op

- **WHEN** a new user signs up and no notification channel is configured
- **THEN** sign-up SHALL succeed without attempting to notify

### Requirement: New-account operator email

When a new cloud account is created and an operator address and email provider are configured, the
operator SHALL get a "New account" email identifying it. It is best-effort: without an operator
address or email provider, sign-up SHALL still succeed with no error.

#### Scenario: Operator hears about a new account
- **WHEN** a new user signs up, and an operator address and email provider are configured
- **THEN** the operator SHALL receive a "New account" email naming the user

### Requirement: Sign-in is the way in

The landing page SHALL present sign-in as the way in for a signed-out visitor
(no separate email waitlist), SHALL provide a plain route to sign-in, and SHALL
present an authenticated visitor with a route to their dashboard.

#### Scenario: Signed-out landing CTA routes to sign-in

- **GIVEN** the visitor has no authenticated session
- **WHEN** they act on the landing's primary call to action
- **THEN** they SHALL be taken to sign-in, which creates an account that can use the product at once

#### Scenario: Signed-in landing CTA routes to dashboard

- **GIVEN** the visitor has an authenticated session
- **WHEN** they open the landing page or act on its primary call to action
- **THEN** the landing SHALL identify the dashboard as their next action and route them there
