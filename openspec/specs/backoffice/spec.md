# backoffice Specification

## Purpose
The admin-only backoffice surface: its shared sidebar navigation (reused from the user
dashboard), the menu of admin destinations with active-state, and layout-level admin gating
for every `/admin/*` route. Covers how the backoffice is reached and framed; who is an admin is
in `access-control`.

## Requirements
### Requirement: An operator may repair, but not replace, a user's files

Doctor from the backoffice SHALL support checking freely and applying SAFE repairs (audited), and
SHALL NOT offer the invasive mode. Replacing a user's environment layer or reinstalling their
dependencies is the owner's decision even though the repair keeps a backup — an operator should be
able to get a pod working again without making choices about the contents of someone's workspace.

#### Scenario: Operator repairs a pod

- **WHEN** an operator runs doctor with safe fixes on a user's pod and something is repaired
- **THEN** the repair SHALL be recorded as a Podway action visible to the owner

#### Scenario: Invasive repair from the backoffice

- **WHEN** a finding can only be fixed by replacing files
- **THEN** the backoffice SHALL report it and leave the decision to the owner

### Requirement: A pod row is clickable without breaking the table

Every cell of a pod row SHALL link to that pod, so a tap anywhere in the row navigates. The link
SHALL NOT be an overlay stretched across the row: `position: relative` on a table row is not a
reliable containing block, so such an overlay can resolve against an outer element and make ONE row's
link cover the entire table — and it sits above the horizontally-scrolling container, preventing
touch scrolling on a phone (both observed live, 2026-07-29).

Only one link per row SHALL be reachable by keyboard, so a screen-reader or tab user gets one target
per row rather than one per column.

#### Scenario: Tapping a far cell on a phone

- **WHEN** the operator taps a cell at the far end of a row on a narrow screen
- **THEN** that row's pod SHALL open, not another row's

#### Scenario: Scrolling the table on a phone

- **WHEN** the table is wider than the screen
- **THEN** it SHALL scroll horizontally

### Requirement: The pod drill-in is ordered for the operator

The owner's cockpit answers "is my pod working?"; the drill-in answers "why is this user's pod
broken, and what changed?" — the same data, a different spine. It SHALL therefore lead with what is
WRONG (the pod's reported problems, and whether self-repair gave up) and the live per-agent state,
before the record's descriptive rows. Reading the pod's own report SHALL NOT be something the
operator has to infer from the rows below.

#### Scenario: A pod reporting problems

- **WHEN** an operator opens a pod that reports issues
- **THEN** those issues and any give-up state SHALL appear first, above the pod's details

#### Scenario: A healthy pod

- **WHEN** the pod reports nothing wrong
- **THEN** no problems section SHALL be rendered

### Requirement: Drift is reported per KIND, with the remedy that fits it

Ghosts, orphans and duplicates are three different conditions with three different remedies and
SHALL NOT be reported as one. In particular, an ORPHAN has no pod record, so advice to "open the pod"
is unactionable — it is leftover infrastructure on the host. Instances that are deliberately not pods
SHALL be excluded, because a drift banner that never clears is one operators learn to ignore.

#### Scenario: An orphaned instance

- **WHEN** the host runs an instance with no pod record
- **THEN** it SHALL be reported as leftover infrastructure to remove on the host, NOT as a pod to open

#### Scenario: A scratch instance

- **WHEN** an instance follows the documented non-pod naming convention
- **THEN** it SHALL NOT be reported as drift

### Requirement: The fleet says which pod needs attention

The pods view SHALL surface the pods currently reporting problems, worst severity first, above the
full table. The per-pod drill-in can only answer questions about a pod the operator has ALREADY
decided to open; without this, finding a broken pod means clicking through them.

A pod that is running but does not answer SHALL be listed as a problem, not omitted — an unreachable
pod is the state most worth seeing, and silence must never read as health. Informational findings
SHALL be excluded: this view exists to be acted on.

The sweep SHALL be cached briefly, since it reads every running pod, and SHALL NOT take the table
down when it fails.

#### Scenario: Some pods are unhealthy

- **WHEN** pods report problems
- **THEN** they SHALL be listed worst-first with their findings, each linking to its drill-in

#### Scenario: A quiet fleet

- **WHEN** every pod is healthy
- **THEN** the section SHALL be absent — a quiet fleet is the normal case, not a status to display

#### Scenario: A pod stops answering

- **WHEN** a running pod's agent cannot be reached
- **THEN** it SHALL appear as a critical problem rather than being dropped from the sweep

### Requirement: Admin-gated backoffice layout

Every backoffice route under `/admin` SHALL be gated to admins by a shared layout, so that
authentication is enforced once rather than per page. Every backoffice route SHALL be rendered per request (never prerendered at build time),
because the gate reads the session. A non-admin who reaches any `/admin/*`
route SHALL be redirected away from the backoffice.

#### Scenario: Non-admin is redirected from any backoffice route

- **WHEN** a signed-in non-admin user opens any `/admin` or `/admin/*` route
- **THEN** they SHALL be redirected out of the backoffice, to a "This account is not an admin" page that names the signed-in email (so signing in with the wrong account is obvious)

#### Scenario: Unauthenticated visitor is redirected to sign-in

- **WHEN** an unauthenticated visitor opens any `/admin` route
- **THEN** they SHALL be redirected to sign-in with `next=/admin`, and return to the backoffice after signing in

#### Scenario: Admin reaches the backoffice

- **WHEN** a signed-in admin opens an `/admin` route
- **THEN** the backoffice SHALL render with its shared shell

### Requirement: Shared backoffice navigation shell

The backoffice SHALL render inside a persistent sidebar shell (brand, vertical nav menu,
bottom account menu) that is shared with the user dashboard, so the two surfaces present the
same chrome and rhythm. The shell SHALL persist across backoffice routes without each page
re-rendering it.

#### Scenario: Sidebar persists across backoffice pages

- **WHEN** an admin navigates between backoffice routes
- **THEN** the same sidebar shell SHALL remain and only the page content SHALL change

#### Scenario: Shell is reused, not duplicated

- **WHEN** the shell renders for the backoffice versus the user dashboard
- **THEN** it SHALL be the same component parameterized by its nav menu and home link, not a
  separate copy

### Requirement: Backoffice menu of destinations

The backoffice sidebar SHALL present each backoffice destination as a menu item — at minimum
**Users** (`/admin/users`, also where `/admin` lands) and **Boxes** (`/admin/boxes`) — plus a **Back to
app** item returning to the user dashboard. The item matching the current route SHALL be shown as active.

#### Scenario: Menu lists the backoffice destinations

- **WHEN** an admin views any backoffice page
- **THEN** the sidebar SHALL list Users, Boxes, and Back to app as menu items

#### Scenario: Current destination is highlighted

- **WHEN** an admin is on the Boxes page
- **THEN** the Boxes menu item SHALL be shown active and Users SHALL not

#### Scenario: The backoffice home is Users

- **WHEN** an admin opens `/admin`
- **THEN** they SHALL land on `/admin/users` with the Users item active

#### Scenario: Return to the user app

- **WHEN** an admin activates the Back to app item
- **THEN** they SHALL be taken to the user dashboard

### Requirement: Backoffice billing console

The backoffice SHALL provide a cloud-only billing console at `/admin/billing` that lists every
user with their credit balance, whether a card is on file, their active/total pods, and their RAM
usage against the account budget (the free budget, or the higher carded budget once a card is on
file). The overview SHALL be built from local reads (the billing mirror + the pod store) and SHALL
NOT make a per-user Stripe call, so it stays fast. A per-user drill-in at `/admin/billing/[id]`
SHALL show the live billing detail — card details, invoices, the credit-grant ledger, referral
status, next charge date, lifetime spend, and a link to the Stripe customer — and SHALL expose a
manual action to grant credit to that user. As a cloud-only surface, both routes SHALL return
not-found under the self-host edition. The grant-credit action SHALL be gated to admins at the
action itself (not only by page access), and SHALL be inert when Stripe is not configured.

#### Scenario: Operator sees who holds credit and who is at their RAM ceiling

- **WHEN** an admin opens `/admin/billing`
- **THEN** each user's credit, card status, pods, and RAM against their budget SHALL be shown, and
  an account at or above its RAM budget SHALL be flagged

#### Scenario: Operator grants credit to a user

- **WHEN** an admin submits a positive credit amount on a user's billing drill-in and Stripe is configured
- **THEN** the credit SHALL be applied to that user's balance and recorded in the credit-grant ledger

#### Scenario: Grant credit is refused when billing is off or the amount is invalid

- **WHEN** the grant action is called with Stripe unconfigured, or with a non-positive or oversized amount
- **THEN** it SHALL refuse without changing any balance

#### Scenario: Self-host has no billing console

- **WHEN** the self-host edition serves `/admin/billing` or `/admin/billing/[id]`
- **THEN** the route SHALL return not-found


### Requirement: The pods table shows each pod's real state in GB

`/admin/pods` SHALL show, per pod: name and id, owner, environment, size in GB (never "slots"),
lifecycle status, the RAM the pod itself uses (its total minus MemAvailable, as reported on `/healthz`)
against its size, its CPU % and its /home/dev disk
use (as bars: amber from 80%, red from 90%; "—" when the pod does not report them yet), out-of-memory
kills today, time since its agent last worked, which agents are signed in, and its image version (with
the target version when an update is available). The pod page's Overview SHALL show RAM, CPU, disk
/home/dev and disk / as the same bars; its RAM line SHALL also say how much its VM holds on the box. A
pod whose pod-agent does not report its own RAM SHALL fall back to the held number, labelled "held on the
box", and the attention/heavy views SHALL use whichever number is shown. A running pod's row SHALL offer Update, which moves it to the pinned image after a
confirmation even when it is already current. There is no provider column.

#### Scenario: A pod behind the pinned image
- **WHEN** a running pod's image differs from the pinned image
- **THEN** its row SHALL show its version and the version it would update to, and an Update action

#### Scenario: A healthy pod whose VM holds its whole size
- **WHEN** a 16 GB pod reports 3.3 GB used while its VM holds 15.8 GB on the box
- **THEN** its RAM SHALL read about 20%, with "holds 15.8 GB on the box" as context, and it SHALL NOT be in the attention view

### Requirement: The boxes page answers "can we sell more" in GB

`/admin/boxes` SHALL show, per box: free RAM (from the box's own numbers), RAM sold (the sum of pod
sizes) and its ratio to box RAM, and — when a sales ceiling is configured — the RAM the box would need
if pods were sold up to the ceiling and used their size like today's running pods, with a verdict
(fits under 85% of box RAM, tight under 100%, does not fit). It SHALL show where RAM goes (pods net of
KSM, ZFS cache, host, free) and a pod table with the RAM each pod's VM holds on the box against its size (labelled "held on box" and not
coloured as a problem, since it includes cache), status,
uptime, idle time, version and a link to the pod's admin page. It SHALL show the box's swap used/total
next to free RAM, as information only: swap use alone SHALL NOT colour the card (idle pod pages sit in swap
with no traffic). The free-RAM card SHALL turn amber or red on low free RAM or on box memory pressure (PSI
"some" avg60 at 1% / 10%), and show "waiting on memory N%" from 1%. It SHALL NOT express capacity in "slots".

#### Scenario: Selling to the ceiling would not fit
- **GIVEN** running pods use 50% of their size and the ceiling is 2× box RAM
- **WHEN** the boxes page loads
- **THEN** the projection SHALL exceed box RAM and read "does not fit"

### Requirement: Admin lists sort in the URL, and a whole row opens the record

The admin Users and Pods lists SHALL sort on the server from `?sort=&dir=` in the URL. Sortable headers
SHALL be buttons inside the column header, with `aria-sort` on the active column only (W3C APG). Every
cell of a row SHALL open the row's record (one focusable link per row), the row SHALL show hover and
pressed states and a chevron, and on a phone each record SHALL render as one tappable card with its own
"Sort" control. The Users list SHALL show 6 columns (User, Sign-in, Registered, Last login, Pods, Card),
filter chips with counts (All, Has a pod, No Claude yet, Card, New GitHub) and a search on name or email,
all in the URL; ref, free pod, logins and last IP SHALL be on the user page, and the free-pod offer
counts on Funnel. The Pods list SHALL be ONE flat table (owner pick 2026-11-04) with saved-view tabs that
each show a live count — All, Needs attention (status error, OR an out-of-memory kill today, OR RAM above
90% of its size; NOT "needs update"), Heavy (RAM or CPU above 80%, OR an out-of-memory kill today), Idle
7d+, Suspended, Needs update, Test pods — refined by a search, a searchable Owner picker, an App select
and an Agent select (Claude signed in, Codex signed in, none; a pod that did not answer is never "none").
Each active refine SHALL also show as a removable pill. View, refines and sort SHALL all be in the URL,
and a tab's count SHALL be computed over the refined set. A pod's owner name SHALL filter the list to that
owner, and an icon beside it SHALL open the user page. The admin menu SHALL list Users, then Pods, then Funnel, Billing and Revenue.

#### Scenario: Narrowing the pods list to one owner's heavy pods
- **WHEN** an admin clicks an owner's name in the pods table, then the "Heavy" tab
- **THEN** the URL holds `owner=<id>&view=heavy`, the table shows only that owner's heavy pods, an
  "Owner is …" pill is shown, and removing the pill keeps the Heavy view

#### Scenario: Sorting the users list
- **WHEN** an admin presses the "User" header
- **THEN** the URL gains `sort=user&dir=asc`, the list re-renders sorted, and only that header has `aria-sort="ascending"`

### Requirement: The user page shows key numbers and can add credit

The admin user page SHALL show the user's pods, logins, credit and card as key numbers, the user's facts
(email, sign-in, registered, ref, free pod, last login, last IP), an "Add credit" control (the same
requireAdmin-gated grant as /admin/billing/[id]), and the user's pods.

#### Scenario: Granting credit from the user page
- **WHEN** an admin enters $10 under "Add credit" on a user's page and presses "Grant credit"
- **THEN** the user's credit grows by $10 and the page says "Granted $10.00."

### Requirement: The admin pod page has tabs and one action bar

The admin pod page SHALL have the tabs Overview, Health, Timeline, Usage and Settings (`?tab=`), and
ONE action bar: Open owner's cockpit (disabled with a reason when the admin is not the owner, because
the cockpit is owner-only), Run doctor, Update…, and a More menu with Restart agent, Diagnostics,
Resize…, Suspend or Resume, Rollback…, and Delete pod…. Every consequential action SHALL ask to confirm
first. The pod's sign-in status SHALL come from its live agents when the pod reports them (one answer,
never "Not signed in" next to a signed-in agent). The timeline SHALL show out-of-memory kills as one
line per day ("9 out-of-memory kills today") that expands to the individual kills.

Switching tabs SHALL be instant: the page renders every panel's server data on its first load and the
client picks the mounted panel, updating `?tab=` with `history.pushState` (shareable, back/forward work)
instead of a server navigation. A panel that loads its own data (Health, Usage) SHALL show its skeleton
while it does. Every `/admin` route SHALL show a skeleton (`loading.tsx`) on route-level navigation, the
pod page one shaped like its header, tab bar and tiles.

#### Scenario: An admin switches tabs
- **WHEN** an admin presses another tab on the pod page
- **THEN** the tab bar and the panel change within 300 ms (the new content or its skeleton), with no
  server round-trip, and the URL carries `?tab=<that tab>`

#### Scenario: A pod that ran out of memory 9 times today
- **WHEN** an admin opens the Timeline tab of that pod
- **THEN** one line reads "9 out-of-memory kills today", and pressing it lists the 9 kills

### Requirement: A machine caller can delete one pod with the admin token

`POST /api/admin/pods/delete` with `{ "id": "<pod slug>" }` and `Authorization: Bearer <ADMIN_API_TOKEN>`
SHALL delete that one pod, of any owner, through the same `adminDestroy` path as the backoffice Delete, so
the pod gets the same `admin_action` (delete) event before it goes. It SHALL answer 401 for a missing or
wrong token, 503 when the web has no ADMIN_API_TOKEN, 404 for an unknown pod, and 400 for a body without
an id, and in none of these SHALL it delete anything. It is cloud only: on self-host it answers 404.

`POST /api/admin/pods/suspend` with `{ "id": "<pod slug>", "action": "suspend" | "resume" }` and the same
bearer token SHALL suspend or resume that one pod, of any owner, through the same `adminSleep` / `adminWake`
path as the backoffice buttons (owner, 2026-11-22: pausing idle customer pods to free memory). It SHALL answer
401 / 503 / 404 / 400 like the delete route and act on nothing in those cases. Cloud only: 404 on self-host.
An admin resume SHALL NOT be refused by the owner's account memory budget; the server's own limit still applies.

#### Scenario: Deleting a scratch pod from a script
- **WHEN** an operator posts `{ "id": "icy-hare-19dc" }` with the admin token
- **THEN** the pod is deleted, its timeline gained an admin delete event, and the answer is `{ "deleted": "icy-hare-19dc" }`

#### Scenario: A wrong token
- **WHEN** a caller posts with any other bearer value
- **THEN** the answer is 401 and no pod is deleted
