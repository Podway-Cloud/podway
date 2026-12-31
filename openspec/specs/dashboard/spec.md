# dashboard Specification

## Purpose
The dashboard is the signed-in owner's home for their pods: it lists the available first-party
environments, shows the owner's own pods with live status, launches a pod from the catalog, and
exposes owner-scoped lifecycle controls. Pods run continuously; the owner explicitly suspends a pod
to free compute and resumes it to bring it back, or deletes it outright.
## Requirements
### Requirement: A tab shows when its content needs attention

A cockpit tab SHALL carry a small dot after its label when the content behind it needs the owner's
attention, so a problem is visible from any tab rather than only after opening the right one.

The dot's colour SHALL be the SAME token the pod card already uses for that state, so a tab and the
card can never disagree. In practice that is `warning` for everything that wants the owner — a
requested secret, a sign-in to renew, a health issue, an available update — because the card renders
both "Update available" and "Sign-in expired" in warning amber.

An earlier version split these into amber "you must act" and sky "there is news". That distinction
existed nowhere else in the UI and the owner reported it as confusing (2026-09-06): an available
update plainly wants a click, so it was never news. A tab says WHERE to look; its content says what.

A count SHALL NOT be rendered in the tab strip: these counts are almost always one, so a number adds
width without adding information.

#### Scenario: A secret is requested while the owner is on another tab

- **WHEN** the pod has requested a secret the owner has not yet supplied
- **THEN** the Secrets tab SHALL show a warning dot, and it SHALL clear once the secret is supplied

#### Scenario: An update is available

- **WHEN** the pod is behind the current image
- **THEN** the Admin tab SHALL show a dot in the same colour the card uses for "Update available"

#### Scenario: A tab has more than one reason to want attention

- **WHEN** the pod reports a problem AND an update is available
- **THEN** the tab SHALL show ONE dot — two dots on a single tab say nothing more than one does

### Requirement: A failed status check never renders as loading

A panel that loads its state asynchronously SHALL distinguish "still loading" from "the load
failed", and SHALL NOT render a loading placeholder for a query that has settled unsuccessfully.

Gating a skeleton on "no data yet" makes a failure indistinguishable from a slow load, and because
nothing retries on its own the placeholder stays until a full page reload. This shipped twice
independently — the GitHub row and the pod-health panel — and the owner saw both as permanently
stuck (2026-09-06), which is also why a hard refresh appeared to fix them.

Retries SHALL be bounded. Where a check reaches into a pod, an unbounded or long default retry keeps
the panel in its loading state for as long as the pod is unreachable, which is exactly when the owner
most needs to be told something is wrong.

A settled failure SHALL show the panel's real controls rather than hiding them. A control removed
because its STATUS check failed leaves the owner unable to act on the very thing that is broken.

#### Scenario: A status check fails

- **WHEN** a panel's status query settles with an error
- **THEN** the panel SHALL render its error or its controls, and SHALL NOT continue to show a
  loading placeholder

### Requirement: A pod waiting on the owner for a secret says so on its card

When a pod has requested a secret the owner has not supplied, its dashboard card SHALL say so,
naming how many and where to supply them. The pod is not faulty — it is blocked — so this SHALL NOT
render as a failure state.

It is the one state where the pod is stopped and only the owner can restart it, and it was invisible
from the dashboard until 2026-09-06. It SHALL rank below a critical issue (something broken beats
something waiting) and above a login nearing expiry (which has days of slack).

The count SHALL come from the pod's own health report, which the system already reads once per pod
per poll, so marking this costs no extra per-pod call.

#### Scenario: The pod cannot be reached

- **WHEN** the pod's health cannot be read, or its agent is too old to report the count
- **THEN** the card SHALL say nothing about secrets — unknown SHALL NOT render as "none pending"

### Requirement: Doctor findings are written twice — for the CLI and for the cockpit

A health finding SHALL carry both the text `podway doctor` prints and an owner-facing text for the
cockpit. Surfaces that render to a browser SHALL show the owner-facing text.

The CLI text may name a command to run; the cockpit's reader has no terminal, so instructions like
"restart it with 'podway dev restart'" are not actionable there and read as noise (owner report,
2026-09-06). The owner-facing text SHALL say what is wrong and what the owner can do FROM THE PAGE.

The owner-facing text SHALL default to the CLI text when a check has not been given its own wording,
so an unconverted check still renders rather than showing a blank row.

#### Scenario: A finding whose CLI text names a command

- **WHEN** a finding's CLI detail instructs the reader to run a terminal command
- **THEN** the cockpit SHALL render the owner-facing text instead, naming no command

### Requirement: An operator can see and disbelieve what the fleet has learned

The platform SHALL show operators the shared fetch-memory table, ordered so the domains that keep
failing appear first — sorting by name buries the row worth looking at.

Each row SHALL carry when it was last verified and SHALL be marked when that verdict has expired. A
verdict shown without a date invites trusting a stale one.

An operator SHALL be able to force a re-check of a domain. Doing so SHALL age the verdicts rather than
delete the row: the accumulated counts are what distinguish a rung that is unreliable from one that has
never worked, and asking to re-check is not asking to discard that.

The surface SHALL state what the table holds and does not hold. It is the place an operator would
otherwise assume it records URLs, so the boundary belongs there rather than only in design notes.

An empty table SHALL explain when rows will appear, so a fresh fleet does not read as a broken feature.

#### Scenario: A domain that keeps refusing

- **WHEN** an operator opens the table
- **THEN** the domains with the most failures SHALL appear first, each with its last-verified time

#### Scenario: Forcing a re-check

- **WHEN** an operator re-checks a domain
- **THEN** its verdicts SHALL expire and its history SHALL be retained

### Requirement: Product analytics never captures the pod's contents

Where the platform sends usage analytics to a third party, it SHALL send events and properties only,
and SHALL NOT capture the contents of a pod.

Session replay is the specific hazard: the cockpit embeds a live terminal showing the owner's source
and their conversation with their agent, and the launch and settings panes accept secret VALUES. The
terminal element and secret inputs SHALL be marked as excluded from replay at their source, and input
masking SHALL be enabled globally as a backstop, so an element added later is masked by default.

Marking at the source matters because whether recording happens at all is a setting in the analytics
provider's dashboard, which anyone with access can turn on. Masking must therefore live in the code,
not in a toggle.

Outbound analytics events SHALL be scrubbed of credential-shaped values — including exception
messages, stack text and the current URL — at the pipeline, not at each call site. Whether any given
error carries a credential is a property of today's code; the protection must survive the next person
who throws an error containing a URL with a token, since that leak lands in a third-party system
nobody is watching.

Analytics SHALL NOT be able to fail or delay the operation it observes: a send that cannot be
delivered SHALL be dropped, never surfaced to the user as a failure of their action.

Non-essential (analytics) cookies SHALL NOT be set, and analytics SHALL NOT capture, until the
visitor has consented. Until then analytics run in a cookieless, opted-out mode; a consent banner
records the choice in a strictly-necessary first-party cookie, and only an explicit accept switches
analytics to persistent storage and opts capturing in. Strictly-necessary cookies (session, the
consent choice itself) are exempt. Google Ads advertising storage is behind the same Accept (owner,
2026-11-23, reversing the 2026-10-14 exception that set `_gcl_au` and doubleclick's `test_cookie` before any
choice): Google Consent Mode defaults `ad_storage`, `ad_user_data`, `ad_personalization` and
`analytics_storage` to `denied` before the Google tag loads, and only Accept grants all four. The consent surface SHALL be a non-blocking banner, not a full-screen wall.

#### Scenario: A visitor has not chosen yet

- **WHEN** a first-time visitor loads the site
- **THEN** no analytics or advertising cookies SHALL be set (no `_ga*`, `_gcl_au`, `IDE` or `test_cookie`; proven
  against the real Google tag by `e2e/consent.spec.ts`) and no analytics SHALL be captured until they accept,
  and a non-blocking consent banner SHALL offer accept/decline

#### Scenario: A visitor accepts, then returns

- **WHEN** the visitor accepts analytics and later returns
- **THEN** their choice SHALL be remembered (no re-prompt) and analytics SHALL resume; a decline SHALL
  keep analytics opted out with no analytics cookies

#### Scenario: Session replay is enabled in the analytics project

- **WHEN** replay records a page containing the terminal or a secret input
- **THEN** those elements SHALL be masked

#### Scenario: The analytics provider is unreachable

- **WHEN** an event cannot be delivered during a pod launch or a waitlist signup
- **THEN** the user's operation SHALL still report success

### Requirement: A platform-initiated restart announces itself and locks the pod

Any operation the platform performs that restarts a pod — an image update or a resize — SHALL mark the
pod as in-flight BEFORE returning to the caller, and SHALL present ONE transient state that REPLACES the
cockpit — naming what is happening, showing its stages and elapsed time, and reassuring the owner what is
preserved — rather than leaving operable-but-disabled controls in place. Mid-transition the terminal,
stats, secrets, preview and settings are HIDDEN, not merely greyed out; the cockpit returns on its own
when the operation finishes.

WHICH operation is running SHALL be recorded durably on the pod, not inferred from the text of a
progress stage. The word the owner sees must survive a refresh mid-operation, and a shared field
parsed for meaning is a contract no type checker enforces. A recorded kind SHALL be cleared on every
exit path, including success — a kind that outlives its operation mislabels the next one.

Marking before returning is the load-bearing part. A resize that awaited the whole restart held the
in-flight mark correctly for minutes and no surface ever saw it, because the page did not re-render
until the work was already over: the owner watched a pod reporting "Running" while it was down, with no
progress. Progress requires the call to come back first.

The transient view SHALL name the operation and stand alone. Disabled controls with no explanation read
as a broken page; a dedicated progress view reads as a busy pod that is working for you.

#### Scenario: Update or resize in progress

- **WHEN** an owner updates or resizes a pod
- **THEN** the cockpit SHALL be replaced by a dedicated progress view that names the operation
  (Updating/Resizing), lists the stages with the active one and total elapsed time, and reassures that
  the workspace is preserved — and the terminal, stats, secrets, preview and settings SHALL NOT be shown
- **AND** the progress view SHALL NOT repeat the release changelog: by this point the owner has already
  chosen to update, so "what's new" belongs to the pre-update dialog. Showing it here duplicated the
  decision surface AND was the one place raw commit subjects reached the owner with no summary-first
  path (2026-08-29). One reassurance line is enough — a second standalone block restating it was
  redundant with the view's own opening sentence.

#### Scenario: A suspended pod shows a dedicated resume view, not the cockpit

- **WHEN** an owner opens a pod that is suspended
- **THEN** the page SHALL show a dedicated view — the suspended state, when it was suspended and for how
  long, a few at-a-glance facts, and Resume as the single primary action — and SHALL NOT show the
  terminal, stats, secrets or preview, since a suspended pod runs nothing to operate
- **AND** the view SHALL also offer Delete (confirmed, outline destructive): a suspended pod still holds
  its slot, so it must be deletable without resuming it first (QA 2026-11-23: the view offered only
  Resume, so a pod whose Delete had failed could not be deleted at all)

#### Scenario: Delete shows progress and its errors

- **WHEN** the owner confirms Delete on a pod in any state the cockpit shows (running, waking,
  suspended, or stuck removing)
- **THEN** the button SHALL read "Deleting…" until the server answers (the action waits up to 10 s for
  the teardown, one retry included); on success the page SHALL go to the dashboard, and on failure the
  error SHALL show in a banner under the page header (or in the suspended view), never only at the
  bottom of a long tab, and Delete SHALL stay available to try again

### Requirement: The running history is running-vs-suspended, with crashes marked

A Podway pod runs 24/7 and never suspends itself; the ONLY thing that legitimately stops it is the
owner pressing Suspend. The lifecycle timeline SHALL therefore have exactly two states — **running**
and **suspended** — where suspended means a suspend the OWNER performed (`sleeping` with
`reason: "manual"`, or a bare legacy `sleeping`). Nothing else subtracts from uptime.

Updates, resizes, reboots and any other platform restart SHALL be treated as normal RUNNING, not
downtime. Concretely, a `sleeping` with `reason: "reconciled"` (the reconciler observing the machine
restart out of band) and a `reason: "idle"` (the retired Fly auto-suspend) SHALL be ignored by the
fold — they neither open a suspended stretch nor count as a suspend. The reconciler only samples pod
state on demand, so the gap between an observed sleep and the next observed wake is mostly UNOBSERVED
time, not real downtime; rendering it as any kind of "off" would be a fabricated duration.

Real trouble — an OOM kill, a failed self-repair, an error (the unplanned, critical incidents from the
incident classifier) — SHALL be shown as **crash markers** on the timeline (e.g. a red tick at the
event's time), visible as such and distinct from a deliberate suspend. A crash marker asserts only
*when* something happened, never a made-up duration.

The fold SHALL NOT infer a suspend from a wake with no recorded owner suspend: in a 24/7 world an
unrecorded gap is a restart, not a suspend. The trailing (current) interval SHALL be governed by the
pod's live status; when the log says running and the live status says suspended (no suspend was
recorded), the pod SHALL count as running until its LAST recorded event and suspended only after it —
never "lifetime running 0s" for a pod an update left off. The observation window SHALL be stated at both ends with its span, with the start
and end sitting under the ends of the bar.

#### Scenario: A pod that was updated mid-run

- **WHEN** a pod was updated (or rebooted / restarted) during a long run — recorded as
  `sleeping reason=reconciled` then `running`, with or without an `update_started`/`updated` bracket
- **THEN** the timeline SHALL show one continuous running stretch, with no suspend and no suspend count

#### Scenario: The owner suspends the pod

- **WHEN** the owner suspends the pod (`sleeping reason=manual`) and later resumes it
- **THEN** the timeline SHALL show a suspended stretch of that duration and count it as one suspend

#### Scenario: The pod is OOM-killed

- **WHEN** the pod emits a critical unplanned incident (e.g. `oom_killed`)
- **THEN** the timeline SHALL show a crash marker at that time, without turning it into a suspended band

### Requirement: Environment catalog

The dashboard SHALL list the available first-party environments, reading each environment's
definition and surfacing its display metadata. Each entry SHALL show a human **title**
(`metadata.title`, falling back to the kebab-case `name` when unset) rather than the raw id; the
`name` remains the stable id used in URLs. Invalid definitions SHALL be skipped, not crash the catalog.

The catalog SHALL group environments by `kind`: **Workspaces** (`kind: workspace` — open-ended coding
environments, e.g. bring-your-own-repo) and **Apps** (`kind: app` — a self-hosted OSS app Podway
deploys and keeps updated for the user, e.g. Baserow) SHALL each be a section of ONE page, without tabs; **Playbooks**
(`kind: playbook` — guided, outcome-driven) are hidden from the catalog for now (owner call).
An app nobody can sign in to on a fresh pod (e.g. Outline: it has no password accounts and needs outside login keys)
SHALL NOT be offered (`HIDDEN_APPS`) until the pod page guides that setup; existing pods keep running.
**Apps come first** (owner, 2026-12-28: most visitors who landed on the old Workspaces tab pressed "Apps"): a search
over every app, the popular apps (`POPULAR_APPS`), and "Show N more apps" for the others; then the workspaces, one thin
row each, with a link to them in the page's intro. The public `/start` without `tab=apps` (the /agent-computer button)
SHALL put the workspaces first. Self-host shows only the workspaces. Workspace and app cards are rendered with a visually
distinct treatment so they don't read as consumer playbooks. The former `kind: engine` is the
deprecated name for `workspace` and SHALL be accepted and normalized to `workspace` on read, so
existing env definitions keep working.
The logged-out catalog (`/start`) SHALL paint the active theme's ground (`bg-background`), like the dashboard
shell: under the light theme its cards once sat on the body's legacy navy (2026-11-15).

The page SHALL frame both options as ways to create a pod without promising that the agent is
already authenticated or that an app preview is already running. Catalog cards SHALL use concise
selection copy and customer-facing proof points; repeated implementation capabilities and internal
taxonomy tags do not help the owner choose and SHALL NOT dominate the card.

#### Scenario: Catalog lists valid environments

- **WHEN** the catalog is built from the environments directory
- **THEN** each environment with a valid `podway.yaml` SHALL appear with its name and description

#### Scenario: Catalog shows apps and workspaces on one page

- **WHEN** the owner opens the environments catalog
- **THEN** the popular apps SHALL show first and the workspaces (e.g. `byo-project`) below them, all launchable, with no tabs

#### Scenario: Opening the other apps needs no server
- **WHEN** the owner clicks "Show N more apps"
- **THEN** they SHALL show at once, without a server request, and the URL SHALL keep it (`?all=1&tab=apps`) so Back
  from a launch finds the list open at the same place

#### Scenario: Searching the apps
- **WHEN** the owner types in the search box (signed in or on the public `/start?tab=apps`)
- **THEN** the page SHALL show only the apps (popular or not) whose name or description contains the text, and say so when none
  matches (QA F21)

#### Scenario: Catalog copy sets truthful expectations

- **WHEN** an owner opens the environments catalog
- **THEN** the page SHALL explain that playbooks are guided outcomes and workspaces are open-ended
- **AND** it SHALL NOT claim that agent authentication or an app preview is already complete

#### Scenario: Invalid environment is skipped

- **WHEN** a directory has no valid `podway.yaml`
- **THEN** it SHALL be omitted from the catalog without failing the others


### Requirement: A new user's first pod starts from one short choice

On cloud, a signed-in user with no pods (gone pods do not count) who opens Create a pod without an app
in the link (`/dashboard/create`, or `/start` with no app) SHALL see "Start your first pod" instead of the
full catalog: one recommended "Start my workspace" (the empty `byo-project` workspace), the 4 most-starred
catalog apps, and "See all apps" (`/dashboard/create?all=1&tab=apps`), which opens the full catalog with every app shown. A link that
asks for every app (`/start?all=1`, the landing's "Explore all N apps") skips this screen. A user with a
pod SHALL see the full catalog as before. Self-host SHALL keep its catalog. The choice is recorded as
`first_pod_choice` (owner, 2026-11-12: the 5 sign-ups who never made a pod all landed on the full catalog).

#### Scenario: A new user without an app in mind
- **WHEN** a signed-in cloud user with no pods opens `/start?tab=apps`
- **THEN** they SHALL see "Start your first pod" with "Start my workspace" and 4 apps, and "See all apps"
  SHALL open the full catalog with every app shown

### Requirement: Owner-scoped pod list

The dashboard SHALL show the signed-in user's pods with their status and last-active time, and
SHALL NOT show pods owned by other users.

Each card SHALL show the environment's human display title, falling back to its stable id only when
the environment no longer resolves. Internal kebab-case ids SHALL NOT be the normal owner-facing
label.

The list SHALL be ordered by a STABLE, immutable key so cards do not reshuffle on refresh: first by
status rank (error pods on top, then active, then suspended, then teardown), then by creation time
newest-first, then by id. `lastActiveAt` MAY be displayed but MUST NOT determine order (it changes on
every interaction and the idle sweep, which previously made the unsorted list churn).

#### Scenario: Lists only the user's pods

- **WHEN** a signed-in user opens the dashboard
- **THEN** it SHALL display that user's pods (status + last active) and no others

#### Scenario: Another user's pod page is a real 404

- **WHEN** a signed-in user requests the cockpit (`/dashboard/pods/<id>`, and its sub-pages) or the web
  terminal (`/pods/<id>`) of a pod they do not own, or one that does not exist
- **THEN** the response SHALL carry HTTP status **404** (not a 200 page that reads "Page not found"),
  under a production build as well as `next dev`, and the owner's request SHALL return 200
- **AND** the ownership check SHALL run in the route's layout, ABOVE any loading.tsx/Suspense boundary
  (a notFound() under one is sent after streaming starts, so the status line stays 200); the dashboard
  home's skeleton therefore lives in the `(pods-list)` route group so it wraps `/dashboard` only

#### Scenario: Stable ordering across refreshes

- **WHEN** the pod list is rendered and re-rendered while pods are used (activity, idle sweep)
- **THEN** a pod's position SHALL change only when its status changes, never on interaction alone
- **AND** error pods SHALL sort above active pods, active above suspended, and newest above older
  within a group

#### Scenario: Unauthenticated visitor is redirected

- **WHEN** an unauthenticated user opens the dashboard
- **THEN** they SHALL be redirected to sign-in

### Requirement: Launch a pod from the launcher

The launcher page (`/new`) SHALL present the catalog with a launch action; on success the pod
SHALL be provisioned and persisted to the user, and the user SHALL be taken to that pod's
workspace. The launcher SHALL accept an `env` query parameter that preselects an environment,
and that parameter SHALL survive the sign-in round-trip for unauthenticated visitors.

#### Scenario: Launch provisions and navigates

- **WHEN** the user launches a valid environment and provisioning is enabled
- **THEN** a pod SHALL be created and stored under the user, and they SHALL be routed to
  `/pods/[slug]`

#### Scenario: Launch link preselects

- **WHEN** a user opens `/new?env=nextjs-starter`
- **THEN** that environment SHALL be preselected/highlighted in the launcher

#### Scenario: Provisioning not yet enabled

- **WHEN** the user attempts to launch while pod provisioning is not configured
- **THEN** the action SHALL surface a clear "not yet enabled" state and SHALL NOT create a record

### Requirement: Memorable pod slugs

Pods SHALL be identified by memorable slugs (`adjective-noun-4hex`) used as the record id and in
URLs, rather than UUIDs.

#### Scenario: Launched pod gets a slug

- **WHEN** a pod is launched
- **THEN** its id SHALL match the `adjective-noun-4hex` shape and its workspace URL SHALL be
  `/pods/<that-slug>`

### Requirement: Pod lifecycle actions

Pods run continuously. The dashboard SHALL provide owner-scoped Suspend, Resume, and Delete actions
for a pod, delegating to the control plane, and SHALL NOT auto-suspend a pod on idle — suspend and
resume are explicit user verbs. A user SHALL NOT act on a pod they do not own.

#### Scenario: Owner suspends a running pod

- **WHEN** the owner triggers Suspend on their own running pod
- **THEN** the control plane SHALL suspend it (freeing its compute) and the pod SHALL read as
  Suspended, staying suspended until the owner resumes it

#### Scenario: Owner resumes a suspended pod

- **WHEN** the owner triggers Resume on their own suspended pod
- **THEN** the control plane SHALL bring it back and the pod SHALL read as Running

#### Scenario: Owner deletes a pod

- **WHEN** the owner triggers Delete on their own pod
- **THEN** the control plane SHALL tear it down (machine, volume, and login) and the list SHALL
  reflect its removal

#### Scenario: A pod is not auto-suspended on idle

- **WHEN** a running pod is left idle
- **THEN** it SHALL keep running and SHALL only become suspended when the owner explicitly suspends it

#### Scenario: Cross-owner action is denied

- **WHEN** a user targets a pod they do not own
- **THEN** the action SHALL be denied as not-found

### Requirement: An owner can edit the pod-relevant slice of Claude settings

When Claude Code is one of a running pod's agents, the cockpit Settings tab SHALL offer a "Claude
settings" editor scoped to the settings that matter for an agent running headless / remote-controlled
and often unattended: unattended timeouts (`askUserQuestionTimeout`, `dialogExpiry`), owner-awareness
(`agentPushNotifEnabled`, `awaySummaryEnabled`), git attribution (`attribution.commit`/`.pr`/
`.sessionUrl`), and long-session health (`autoCompactEnabled`). It SHALL NOT expose settings the
Claude client owns (`model`), that podway injects (`env`), or that podway pins in the image
(`autoUpdatesChannel`). The control plane SHALL merge a validated patch into the pod's
`~/.claude/settings.json`, PRESERVING every podway-managed key (permissions, hooks), and SHALL reject
any key outside the exposed allowlist. This behavior is edition-agnostic: it uses `provider.exec`, so
it works identically on cloud (Incus) and self-host (Docker) and reaches existing pods without an
image update.

#### Scenario: Owner opens the editor on a Claude pod

- **WHEN** the owner opens Settings on their own running pod that includes Claude
- **THEN** the "Claude settings" editor SHALL show the current values read from the pod's
  `~/.claude/settings.json`, falling back to Claude's defaults for absent keys

#### Scenario: The editor is hidden when it cannot apply

- **WHEN** the pod has no Claude agent, or the pod is not running
- **THEN** the "Claude settings" editor SHALL NOT be shown

#### Scenario: Saving preserves podway-managed keys

- **WHEN** the owner saves a change (e.g. hides commit attribution or sets a question timeout)
- **THEN** the control plane SHALL merge only the exposed keys into `~/.claude/settings.json`, leaving
  podway's `permissions` and `hooks` untouched, and SHALL record a `claude_settings_changed` event

#### Scenario: A malformed or unknown key is rejected

- **WHEN** a save carries a key outside the allowlist (e.g. `model`, `permissions`) or a malformed
  value (a non-boolean toggle, an invalid duration)
- **THEN** the control plane SHALL reject the save as invalid and write nothing

#### Scenario: Cross-owner access is denied

- **WHEN** a user reads or writes Claude settings for a pod they do not own
- **THEN** the action SHALL be denied as not-found

### Requirement: A bring-your-own-repo environment offers an OPTIONAL repository at launch

An environment declaring `byoRepo` SHALL offer the user's repository at launch, marked optional: the
pod SHALL be creatable with no repository, and the launch action SHALL accept a `byoRepo` launch
without one (`~/work` then starts empty; the user adds a repo later from the pod's Settings → GitHub,
and the env's kickoff says so). Owner, 2026-10-24: an outreach link opened the BYO env, and a Create
locked behind "connect GitHub + pick a repo" lost the visitor in 5 seconds. When GitHub connect is not
configured on the deployment, the form SHALL say so instead of hiding the field.

#### Scenario: No repository picked

- **WHEN** the user opens the launch form for a `byoRepo` environment and has picked no repository
- **THEN** the field reads "Repository (optional)", the form says a repo can be added later, and
  "Create my pod" is enabled

#### Scenario: The repository picker

- **WHEN** the user's repositories have loaded
- **THEN** the field is ONE field-height control ("Choose a repository", or the chosen repo with a lock
  if private), so "Create my pod" stays on a phone screen without scrolling
- **AND** opening it shows a sheet (docked to the bottom on phones, a centred dialog on wider screens)
  with a search box over a single-select radio list, most-recently-updated first, private repos marked
- **AND** on a phone the sheet tracks `window.visualViewport` (via the dialog primitive, see "Every dialog
  and sheet stays above the on-screen keyboard"): its bottom sits on top of the on-screen
  keyboard and its height is capped to the visible area, so the title, search box and first results
  stay visible while typing and the list scrolls inside the sheet
- **AND** picking a repository closes the sheet and the field shows it; the list ORDER never changes
  on a pick (the pick is checked in place, never floated to the top)
- **AND** on the launch form, where the repo is optional, a chosen repo can be cleared from the field
- **AND** the cockpit's add-GitHub flow uses the same picker

#### Scenario: GitHub connect is unavailable

- **WHEN** the deployment has no GitHub OAuth app configured
- **THEN** the field states that this environment cannot clone a repo yet, rather than rendering nothing
- **AND** only the server's explicit "not configured" answer says this

#### Scenario: The GitHub status or repo request fails

- **WHEN** the status or repositories request fails (network error, 5xx, a blocked request)
- **THEN** the field says "Couldn't load your repositories" with a "Try again" button, never "GitHub
  isn't configured", and "Create my pod" stays usable without a repo

### Requirement: The cockpit's GitHub connection is disconnected explicitly and confirmed

The cockpit SHALL offer "Disconnect" (not "Reconnect") for a connected pod, behind a confirmation
that states the consequence, and the device-flow instructions SHALL be presented identically
wherever the flow appears.

#### Scenario: Disconnecting

- **WHEN** the owner chooses Disconnect on a connected pod and confirms
- **THEN** the pod's GitHub login is forgotten and the chip returns to the disconnected state

#### Scenario: Declining the confirmation

- **WHEN** the owner opens the confirmation and chooses to keep the connection
- **THEN** nothing changes

### Requirement: The cockpit's active tab survives a reload

The selected cockpit tab SHALL be reflected in the URL so that reloading, or opening a shared link,
restores that tab instead of resetting to the default. The default tab is **Control** (the agents —
the primary thing an owner does with a pod), shown first.

#### Scenario: Reloading on a non-default tab

- **WHEN** the user selects Stats and reloads the page
- **THEN** Stats is still the selected tab

#### Scenario: An unknown tab value

- **WHEN** the URL carries a `tab` value that is not a cockpit tab
- **THEN** the cockpit falls back to the default Control tab

### Requirement: A replaced view starts at its top, not the previous view's scroll offset

When a view is REPLACED rather than navigated to — a cockpit full-page takeover (update/resize,
Codex pairing, agent sign-in) or a launch-wizard step change —
the scroll position SHALL be reset to the top of the new content. Otherwise the new view inherits the
previous one's offset and opens already scrolled past its heading, which is the normal case on mobile:
the control that triggers the change (Update, Next) sits at the BOTTOM of a long page, which is exactly
where the user is when they tap it (owner report, 2026-08-27).

The reset SHALL target the actual scrolling element. The dashboard shell scrolls its `<main>`
container, so the window's own scroll position never moves inside the dashboard and scrolling the
window alone is a silent no-op there. The reset SHALL be instant, not animated: the content is being
swapped, so animating the outgoing view reads as a glitch rather than as motion.

#### Scenario: Opening a full-page takeover from the bottom of a long cockpit

- **GIVEN** the owner has scrolled down the cockpit on a narrow screen
- **WHEN** they press Update (or open any of the cockpit's full-page wizards)
- **THEN** the takeover renders from its beginning, not at the previous scroll offset

#### Scenario: Advancing a launch-wizard step

- **GIVEN** the owner has scrolled to the Next button at the bottom of a wizard step
- **WHEN** they advance to the following step
- **THEN** the next step renders from its heading, not at the previous step's scroll offset

### Requirement: The cockpit controls appear only once the pod is ready

While a pod is still onboarding — being created, or waiting for the owner to sign the agent in — the
cockpit SHALL show only the guided setup, and SHALL NOT show the controls tabs (Control / Settings /
Secrets / Stats / Details / Admin). Half of those controls cannot act on a pod that isn't up yet, and the setup
is the only thing the owner can act on, so the tabs would be noise. The tabs SHALL appear once the pod
reaches ready.

#### Scenario: A pod still creating or signing in

- **WHEN** the owner opens a pod that has not yet reached ready
- **THEN** the cockpit SHALL show the guided setup and SHALL NOT show the controls tabs

#### Scenario: A ready pod

- **WHEN** the pod reaches ready
- **THEN** the cockpit SHALL show the controls tabs

#### Scenario: An old pod that lost its login is not onboarding again

- **WHEN** a running pod created more than an hour ago has no recorded login (a reconnect clears the
  pod's login markers so the sign-in link can surface)
- **THEN** the cockpit SHALL show the controls tabs, with the agent card offering the sign-in — never
  the full-page guided setup, which would hide Settings → Update (t3tt, 2026-09-25)

#### Scenario: The setup step advances on a slow server

- **GIVEN** the cockpit polls the server's setup step every few seconds while onboarding
- **WHEN** one poll's page refresh takes longer than the poll interval
- **THEN** the cockpit SHALL NOT start another poll refresh until that one has been applied (or ~20 s
  have passed), so a step the server has moved on (e.g. signed in → past Connect) still reaches the page
  instead of every refresh being superseded before it lands (PR #770 CI, 2026-11-24)

### Requirement: An image update never blocks the dashboard and reports its progress

Applying a pod image update SHALL start the work and return immediately, rather than holding the
request open for the whole recreate — awaiting it serialized against the router and froze every
link and tab in the dashboard. Progress SHALL be derived from the pod's event log so the cockpit
can show the current stage and elapsed time, and a failure SHALL surface to the owner.

#### Scenario: Navigating during an update

- **WHEN** an image update is in flight and the owner selects another cockpit tab or a nav link
- **THEN** the navigation happens immediately

#### Scenario: Progress while updating

- **WHEN** an update is running
- **THEN** the cockpit shows the stage the update last reported and the seconds elapsed, and the
  Update control stays disabled until it finishes

#### Scenario: A failed update

- **WHEN** the update fails
- **THEN** the failure is recorded against the pod and shown to the owner instead of the control
  appearing to succeed

#### Scenario: An old failure is not shown after a later update

- **WHEN** a pod's last update failed, and a LATER update started or succeeded
- **THEN** the cockpit SHALL NOT show the old failure, and SHALL refresh to the pod's current version

### Requirement: The update control explains what the update contains

Next to the pod's Update control, an info affordance SHALL open a modal describing the update: the
image the pod runs now versus the image it would update to, the target's build date and size, and
its release notes. The notes are recorded per image at build time (git-derived); the modal only
reads them and SHALL degrade gracefully when an image predates the manifest or has no recorded notes.

#### Scenario: Notes are recorded

- **WHEN** the owner opens the update-info modal and the target image has recorded notes
- **THEN** the modal lists the notes, with the current→target images and the target's date and size

#### Scenario: Notes are missing

- **WHEN** the target image has no recorded notes (built before the manifest, or not yet recorded)
- **THEN** the modal still opens and states that notes aren't recorded, describing what an update does

### Requirement: The pods list can bulk-update idle pods that are behind

On cloud (`!editionOss()`), the pods list SHALL offer a single "Update N idle pods" control that
updates every pod that is genuinely idle AND behind the current image in one action. Self-host
updates are a host-level `docker compose pull`, not a per-pod dashboard action, so this control
SHALL NOT appear in the OSS edition.

Each night update SHALL record WHY the pod was eligible as a `night_update_reason` pod event — `idle`,
`stale_question` (a question unanswered over 24 hours, interrupted by design) or `inactive_unknown_status`
— with the idle minutes and the agent status, so an interrupted question can be audited (owner, 2026-10-21).

A pod is **update-eligible** for this control when ALL hold: it is behind the current pinned image
(its recorded `imageDigest` differs from the provider's pin) OR only its app bundle is behind the current
bundle (the same `bundleBehind` rule as its own Quick update), it is `running` and not already
updating or queued in a running batch, it is not excluded from auto-update (`autoUpdate !== "off"`), it is **not T3-controlled**, no running job holds its updates (an active `podway hold` — afisha crawler, 2026-11-06),
NO agent is busy/waiting/shell (except a `waiting` agent with no activity for over 24 hours — an
abandoned question, not a live one: "Keep it", 2026-10-17, sat waiting for days and never updated, so
its app stayed down; such a pod IS eligible), and it is idle by one of two arms. The idle test: at least one agent
AFFIRMATIVELY reports `idle` and has been idle for a fixed dwell (≈10 minutes, so a pod merely paused
between turns is not interrupted mid-task) — OR the agent status is UNKNOWN (null, e.g. Claude not
reporting because it is sitting at a gate) but the pod has been demonstrably inactive for a MUCH
longer window (≈4 hours), a conservative "clearly abandoned" bar that lets a genuinely-idle pod we
cannot confirm live still be updated. **T3-controlled pods are always excluded** — Claude yields its
session to T3 so its status is always null, and an update recreates the pod and would interrupt the
live T3 session; a T3 pod updates only via the per-pod Settings → Update. The idle duration — and the
idle time shown per pod in the confirmation — SHALL come from the AGENT's true idle (its session
activity, which counts remote-control and autonomous turns), NOT from a client-connection activity
timestamp that goes stale; the client timestamp MAY be a fallback only when the pod does not report
the agent idle. The control SHALL render only when at least one pod is eligible, and its label SHALL
carry the count.

**One plan, from the server (owner, 2026-11-12).** The control's visibility, its count and the
confirmation's list SHALL come from the server's bulk-update plan (`GET /api/pods/update-plan`, control-plane
`bulkUpdatePlan`) — the SAME rules the action runs; the pods list SHALL NOT keep its own copy of the
eligibility rules (a client copy drifted: "Update 4 idle pods" started 3 and the button at once read "Update 1
idle pod"). The plan is polled with the live signals and read again right after the action, so a pod the
action started or skipped never comes back as a stray button.

**Honest result.** The action SHALL decide from a FRESH read of the agents (not the ≈10 s poll cache) and
return the pods it started plus every behind pod it left, each with a plain reason: `busy`, `waiting for
you`, `a job holds updates`, `T3 drives it`, `auto-update off`, `not running`. The line under the control
SHALL name each pod the owner confirmed that did not start, with why — e.g. "Updating 3 pods. afisha
crawler is busy — it updates as soon as it's idle." — in at most two lines on a phone.

**Update when idle.** A pod left because it was busy, waiting, or held by a job SHALL be marked "update
when idle" (`pods.update_when_idle_since`, nullable). Its card SHALL show a quiet "Update when idle" chip
instead of the "Update available" invite, and the owner can still update it by hand. The gateway SHALL
update a marked pod as soon as it is idle (a sweep every ≈2 minutes, `PODWAY_UPDATE_WHEN_IDLE_SWEEP_MS`;
same eligibility rules, same handoff, same concurrency; only the marked pods). The mark SHALL clear when
any update of the pod starts, when it is no longer behind, or after 24 hours. Cloud only — self-host never
sets it.

The action SHALL recompute eligibility server-side and update only the pods that still qualify —
never a client-supplied list — and SHALL start the updates without blocking the dashboard. Each
updated pod keeps its files and login and resumes its agent after the restart, exactly as a single
Update does. The recreates SHALL run with a BOUNDED CONCURRENCY (a few pods at a time) rather than
all at once, so a large fleet updates in waves instead of a thundering herd of simultaneous recreates
on the host; each pod flips to "updating" as its recreate actually starts.

Activating the control SHALL first open a confirmation that shows WHAT the update brings and WHICH
pods it affects — the target build (like the single-pod update) with its "what's new" summary, and a
scannable LIST of the eligible pods — not a prose sentence of names. Each pod takes the same path as its
own Update button: behind the image → a full update; only the bundle behind → a Quick bundle switch
(owner, 2026-11-05: bundle-only pods showed "Update available" but got no bulk button). Each listed pod
SHALL say "Quick" or "Full restart" in the single dialog's tints, and Quick pods SHALL get their own
"Quick to <date> <version>" row with the summaries of the shipped bundles they catch up on. It SHALL state concisely what
happens (each restarts about a minute, its agent resumes, files are kept, and working/waiting/excluded
pods are skipped); the updates start only on confirm, and cancelling changes nothing.

#### Scenario: Some pods are idle and behind

- **WHEN** the owner has one or more update-eligible pods
- **THEN** the pods list shows an "Update N idle pods" control whose count matches the eligible pods

#### Scenario: Confirming the bulk update

- **WHEN** the owner activates the "Update N idle pods" control
- **THEN** a confirmation shows the target build with its "what's new" summary and a list of the
  eligible pods, and only on confirm does it start an image update on each of them (cancel starts
  nothing)

#### Scenario: Bundle-only idle pods are offered too

- **WHEN** an idle pod runs the current image and an older app bundle
- **THEN** the "Update N idle pods" count includes it, its row says "Quick", and confirming gives it a
  Quick bundle switch, not an image update

#### Scenario: A large batch updates in bounded waves

- **WHEN** the bulk action runs against many eligible pods
- **THEN** it SHALL recreate only a few at a time (bounded concurrency), starting the next as earlier
  ones finish, rather than triggering every recreate simultaneously

#### Scenario: A pod is behind but busy, recently active, or excluded

- **WHEN** a pod is behind the current image but its agent is busy, it was active within the idle
  dwell, or its `autoUpdate` is `off`
- **THEN** that pod is NOT counted by the control and is NOT updated by the bulk action

#### Scenario: A pod turns busy while the confirmation is open

- **WHEN** the owner confirms "Update 4 pods" and one of them started working a moment before
- **THEN** three pods update, the line names the fourth with "is busy — it updates as soon as it's idle",
  no "Update 1 idle pod" control appears, and that pod's card shows "Update when idle"

#### Scenario: A pending pod catches up

- **WHEN** a pod marked "update when idle" has been idle for the dwell
- **THEN** the gateway updates it (with the handoff) and clears the mark; a mark older than 24 hours, or
  on a pod no longer behind, is dropped without an update

#### Scenario: Self-host edition

- **WHEN** the dashboard runs in the OSS/self-host edition
- **THEN** the "Update N idle pods" control does not appear

### Requirement: A pod can be excluded from auto-update

On cloud (`!editionOss()`), the pod's Settings tab SHALL offer an "Include in pod updates" toggle (renamed 2026-11-15 from "Auto-update" and again 2026-11-26, so it is not confused with "Automatic app updates"; it sits under the Settings tab's "Advanced · rarely needed" heading with Claude settings) (on/off) that
sets the pod's `autoUpdate` between `inherit` (on — included in the bulk "update idle pods" action)
and `off` (excluded — never touched by the bulk action; the owner updates it deliberately from the
pod's own Update control). The toggle reflects the current state, its change is durable on the pod
record (surviving a reload), and it defaults to on (`inherit`). This control is cloud-only and SHALL
NOT appear in the OSS edition.

#### Scenario: Owner excludes a service pod

- **WHEN** the owner sets a pod's Auto-update to off (e.g. a pod running a long-lived service)
- **THEN** the pod is durably marked `autoUpdate: "off"` and is skipped by the bulk idle-update
  action, while remaining individually updatable from its own Update control

### Requirement: The owner can turn the "Made with Podway" badge on or off per pod

On cloud, the pod's Settings tab SHALL offer a "Made with Podway badge" switch ("Shows a small badge
on your public site. Visitors can hide it.") showing the EFFECTIVE state — the owner's stored choice,
else the plan default (on for a free pod, off for a paid one). Flipping it stores an explicit
`pods.badge` through an owner-gated server action; the gateway picks it up within a minute. The row
and the action are cloud-only (self-host refuses the action and shows no row).

#### Scenario: Owner turns the badge off

- **WHEN** the owner of a free pod switches the badge off
- **THEN** `pods.badge` is false, the switch stays off across a reload, and the public site stops carrying the badge within a minute

### Requirement: A running pod's config is kept in sync automatically, without a restart

A running pod's config layer — the `.claude` layer, skills, the managed `settings.json` slice, and
rules — SHALL be kept current AUTOMATICALLY: when it drifts from the env's current resolved layer
(because the env changed or a newer pod-base shipped), the control plane SHALL re-apply the current
layer in place WITHOUT recreating the instance or restarting the agent, with no owner action. The
re-apply uses the same idempotent, never-clobber-a-user-edit logic used at boot; live-reloadable
layers (permissions/hooks, skills) reach the running agent at once, while rules in `CLAUDE.md` apply
at the agent's next compaction. A pod on an image that predates the in-pod refresh has the content
delivered but needs an image update to apply it. There SHALL be no manual "Sync config" button — the
sync is a background reconcile behavior, not an owner control. (Mechanism: openspec control-plane
"Automatic config-drift reconciliation".)

#### Scenario: No manual sync control in pod Settings

- **WHEN** the owner opens a running pod's Settings tab
- **THEN** there SHALL be no manual "Sync config" control — config sync is automatic

#### Scenario: A drifted running pod is re-synced without owner action

- **WHEN** a running pod's config layer has drifted from the env's current resolved layer
- **THEN** the current layer SHALL be re-applied in place, with no recreate and no agent restart,
  and without any owner action

### Requirement: Restarting controls warn that a live agent session is interrupted

Every cockpit control that restarts or stops the pod — Update and Suspend — SHALL show, in its
confirmation modal, a visually distinct caution (the amber `warning` token, not the destructive one)
stating that any running agent session stops and that work in progress which is not saved or
committed can be lost. Existing reassurance about what survives (files, agent plan, agent login)
SHALL be kept, because the risk being communicated is precisely the difference between the pod's
durable state and the agent's in-flight work. The caution SHALL be brief enough to be read.

#### Scenario: Owner opens the Update confirmation

- **WHEN** the owner clicks Update on a running pod
- **THEN** the confirmation SHALL state that the pod restarts and its files/login are kept, AND
  SHALL show the amber session-interruption caution before the confirm action

#### Scenario: Owner opens the Suspend confirmation

- **WHEN** the owner clicks Suspend on a running pod
- **THEN** the confirmation SHALL show the same amber session-interruption caution alongside the
  explanation that the pod stays suspended until Resume

### Requirement: In-flight image updates are reflected from the backend on every surface

Whether an image update is in progress SHALL be durable on the pod record (a timestamp set when the
update starts and cleared when it finishes or fails), NEVER client-only state. Every surface — the
pods list card and the pod cockpit — SHALL render "updating" from that backend field, so navigating
away and back, or refreshing, still shows the update in progress. While updating, the "Update available"
affordance SHALL be suppressed in favour of the progress indication.

#### Scenario: Navigating away during an update

- **WHEN** an update is started and the user navigates to the pods list
- **THEN** that pod's card shows "Updating…", not "Update available"

#### Scenario: Re-entering the cockpit during an update

- **WHEN** the user reopens the cockpit of a pod whose update is in flight
- **THEN** the Update control shows "Updating…" (disabled) with the current stage and elapsed time,
  derived from the backend — not a reset "Update" button

#### Scenario: Update completes

- **WHEN** the update finishes and the record's in-flight flag is cleared
- **THEN** both surfaces stop showing "updating" and reflect the new image (cockpit "Up to date")

### Requirement: The pods-list card is consistent with the cockpit and surfaces action errors

The list card SHALL follow the same rules as the cockpit for a failed pod: when the pod's
environment no longer exists it SHALL hide "Try again" (retry can't rebuild it) and offer only
Delete. A card action (retry, delete, resume) that fails SHALL show the error to the user inline,
never swallow it to the console. The card SHALL NOT carry unwired display props.

#### Scenario: A failed pod whose environment is gone

- **WHEN** an error pod's environment no longer resolves
- **THEN** its card shows Delete only, not "Try again"

#### Scenario: A card action fails

- **WHEN** a resume/retry/delete from the card returns an error
- **THEN** the card shows that error inline

### Requirement: The pod card is state-first (signal card)

The dashboard card SHALL lead with the pod's live state, derived from signals the pod actually
reports — never invented. For a running pod that answers, the card SHALL show: the agent CLI's own
activity (`busy` → working, `waiting` → waiting for the owner, `shell` → in the terminal, `idle` →
idle; a reported blocking dialog → "Needs you"), written in words on an agent line with that agent's
mark; and a colour spine on the card's edge encoding the same state so a stack of cards scans
at a glance (a running-shell command counts as Working, not a separate state). An IDLE Claude that still
runs background tasks (the pod-agent's `agentBackgroundTasks`) SHALL read Idle, with a small muted line
"⟳ N background task(s)" under the agent line — on the card and on the pod page's Claude row (owner chose
design A, 2026-11-11). Codex has no live
state file, but it DOES have an activity signal derived on the pod from how recently it wrote to its
rollout log — so a Codex pod shows the SAME vocabulary as Claude (Working / Idle), never a bare
"Running". Its paired devices list as inline pills on the Codex line (that carries the pairing info,
so the chip doesn't). Its primary action is opening the cockpit (there is no "Open in Codex").
Claude's activity signal SHALL never be applied to a Codex-only pod, and vice-versa.

Resuming a suspended pod SHALL confirm first (it resumes compute and re-counts a slot) — the card and
the cockpit use the same confirmation. The full-screen web terminal SHALL NOT overlay the support-chat
launcher.
A Claude pod's primary action is opening the session, carrying the Claude mark.

A pod that does NOT answer (unreachable, suspended, older image) SHALL fall back to its lifecycle
status alone and SHALL NOT claim any live state it didn't hear from the pod. A live critical
problem (pod unreachable, disk full, repair gave up) SHALL ride a visible ribbon on the card.

The Preview control SHALL tell the truth about :3000: offered when the pod reports something
serving; HIDDEN when the pod reports nothing serving (a status line — "No app on :3000" — says why,
so there is no dead or disabled control); and behaving as before (offered with the URL) when the
pod cannot say — unknown is not "no app". When the preview is owner-only, the card SHALL mark it
with a lock, matching the cockpit's preview card. Live signals for the cards SHALL be fetched off
the dashboard's render path (client-side), so navigating to the dashboard is not blocked on an
N-pod health sweep. The card and the
cockpit's preview card SHALL derive this from the SAME source (the pod's app-port listening probe),
so they never disagree — including on an image that predates the cheap health-report field, where
both fall back to the metrics probe. The cockpit's preview card SHALL likewise offer its **Open**
action only when something is serving (or while the probe is still unknown) — never when the pod
reports nothing serving, so Open never leads to the 503 page — and it carries no manual reload
control (the listening state auto-refreshes on its own).

Every preview response the proxy sends for an UNAVAILABLE or DENIED state SHALL be UNIFORM: the
semantically-correct HTTP status ALWAYS (so monitors, caches and crawlers behave), with a body
content-negotiated by `Accept` — a small, correctly **UTF-8-encoded** HTML card for browsers, and plain
UTF-8 text for API/`fetch` callers (never HTML-with-200, which would report a down preview as healthy).
The status mapping: a missing pod OR a private pod requested by a non-owner → **404** (never 403, which
would confirm the pod exists to a stranger); an owner-only preview for a signed-out browser → redirect
to sign in; a **suspended**, **starting/provisioning**, or **app-not-serving-:3000** pod → **503** (a
temporarily-unavailable service, not a 4xx), with `Retry-After` and an auto-retrying page for the
cases that recover without a human (starting, no-app) but NOT for suspended (the owner must resume — the
page links to the dashboard instead).

Because the cockpit FRAMES an owner-only preview in an iframe on the dashboard's domain while the
preview lives on a DIFFERENT registrable domain (the app/preview domain split), the owner's session
cookie is third-party in that frame and cannot authenticate it — so a naive frame hits the sign-in
redirect above and shows the sign-in page INSIDE the card instead of the app. To prevent that, the
cockpit page (which holds the session) SHALL mint a one-time preview **bridge token** and give the
iframe a URL carrying it (`?__pw_t=`); the gateway consumes the token, sets a host-only Partitioned
preview cookie, and serves the app — no cross-site session cookie required. This applies ONLY to a
private cloud preview; a public preview, a delegated-auth preview, or a same-origin self-host preview
frames with the plain URL. The visible "Open" link and the copyable address stay token-free.
When that frame later reaches the app's preview sign-in hop (`/preview-auth`) WITHOUT a session (the
preview cookie expired or the browser blocked it), the hop SHALL NOT render the sign-in page inside the
frame (Google/GitHub refuse to load framed). A framed request (`Sec-Fetch-Dest: iframe`) SHALL get a small
"This preview is private · Open preview in a new tab" page whose link opens the same hop top-level; a
top-level request keeps the sign-in redirect. Each such miss SHALL send a `preview_auth_no_session` event
(framed yes/no, whether a session cookie arrived — by name only — and the browser family).

Beyond owner-only and public, a THIRD preview visibility — **delegated-auth** (`previewAppAuth`) — SHALL
forward the preview as public transport WITHOUT requiring a podway session, for a pod running an
agent-harness backend (e.g. T3 Code) that guards its OWN endpoint with a pairing token. A podway cookie
would block the third-party app, which carries only its own token, so the UPSTREAM app is the gate. It
is DISTINCT from `public` so the UX can label it honestly ("guarded by the app's own login") and a
backend flavor sets it, rather than the owner flipping a generic public toggle; the gateway treats it
like `public` for transport but the two are separate flags on the pod.

#### Scenario: Agent working

- **WHEN** a running pod reports `agentStatus: busy`
- **THEN** its card shows a working state and the agent line says so in words

#### Scenario: Nothing serving the preview port

- **WHEN** a running pod reports `appListening: false`
- **THEN** the card shows no Preview button, and a "No app on :3000" status line explains why

#### Scenario: A preview request when nothing is serving :3000

- **WHEN** a preview request reaches a pod whose app port has nothing listening
- **THEN** the proxy SHALL return 503 with a short "nothing is serving this preview yet" page,
  not a bare error and not a 4xx

#### Scenario: A suspended pod's preview

- **WHEN** a preview request reaches a suspended pod
- **THEN** the proxy SHALL return **503** (not 409, not 2xx) without auto-waking the pod, and a browser
  gets a "suspended — resume it" card linking to the dashboard (no auto-retry)

#### Scenario: A private preview requested by a non-owner

- **WHEN** a signed-in user who is not the owner requests a private preview
- **THEN** the proxy SHALL return **404** (as if the pod does not exist), never 403

#### Scenario: Preview errors are UTF-8 and content-negotiated

- **WHEN** any preview-error response is served
- **THEN** a browser (`Accept: text/html`) receives an HTML card with `Content-Type: text/html;
  charset=utf-8`, and an API/`fetch` caller receives `text/plain; charset=utf-8` — never a mis-encoded
  string, and never an HTML page carrying a 200

#### Scenario: Older image

- **WHEN** a running pod's image predates the live-signal fields
- **THEN** the card shows lifecycle status only and the Preview control behaves as before

#### Scenario: Live critical trouble

- **WHEN** a running pod reports a critical pod-level issue or does not answer at all
- **THEN** the card carries a visible ribbon naming the problem

### Requirement: The pod list is hand-ordered (manual order only)

The owner SHALL be able to reorder pod cards by dragging ANYWHERE on the card: a press that moves
8 px starts the drag (mouse), a plain click still opens the pod, the release after a drag SHALL NOT open it,
and card text SHALL NOT get selected while dragging. On TOUCH, a tap SHALL open the pod, a 0.4 s
long-press SHALL pick the card up (it visibly lifts) and a move then reorders, and a swipe SHALL scroll
the page; the long-press SHALL NOT open the iOS link preview. The grip remains the keyboard handle. (The grip
alone, 24 px, was "almost impossible to grab" — a press beside it selected the name, 2026-09-29.) The order SHALL persist server-side per pod and survive reload and
device changes. There SHALL be NO automatic grouping of the list; hand order wins over any default
sort. A pod created after the owner last sorted SHALL appear ABOVE the hand-ordered pods (easy to
find and drag into place) rather than buried by a default sort.

Every pod SHALL be assigned a concrete order position AT CREATION (placed above the owner's existing
pods), so the hand order is authoritative for the whole list. A card SHALL NOT change position in
response to its own lifecycle status or agent activity: once placed, it moves only when the owner
drags it. Leaving a pod unpositioned is what previously let a card sort itself by status rank and
physically move as its pod went Working → Waiting → Idle (owner report, 2026-08-27).

#### Scenario: Drag to reorder

- **WHEN** the owner drags a card to a new place and reloads the dashboard
- **THEN** the cards render in the dropped order

#### Scenario: A new pod after sorting

- **WHEN** the owner has hand-ordered pods and then creates a new one
- **THEN** the new pod appears at the top, above the hand-ordered cards, with a persisted position of
  its own — not as an unpositioned card that floats

#### Scenario: A status change never reorders the list

- **GIVEN** the owner has hand-ordered their pods
- **WHEN** a pod's lifecycle status or agent activity changes (e.g. it starts working, begins waiting
  for input, goes idle, or errors)
- **THEN** its card SHALL stay exactly where the owner placed it

### Requirement: A rejected sign-in code is never a dead end

During a pod's FIRST Claude sign-in, the code field (step 2) SHALL appear only after the owner has opened the
sign-in link in that view (remembered per pod for the browser session). When the CLI rejects a code
("OAuth error: Invalid code … Press Enter to retry"), the pod-agent SHALL press Enter itself so the CLI
asks for a code again — at most 3 times per 10 minutes, at least 10 s apart; never for an already-authed
agent's re-login, which stays an owner decision. (Claude 2.1.296 keeps the SAME link on that retry; older
CLIs could start a fresh login with a new link.) While a submitted code is pending the cockpit SHALL keep
polling the persisted sign-in link. The pod-agent SHALL count each rejected code it sees (the oauth-retry
gate) and send the count as `codeRejections` in every terminal status frame. The card SHALL say "That code
didn't work." with the way back (step 1: "Sign in with Claude again…"; step 2: "Open Claude again…") and clear the paste box when the link
changes (then the new link must be opened), or when `codeRejections` rises after Submit. A pod-agent that
does not send `codeRejections` (older image) falls back to a guess: still at the sign-in step 20 s after
Submit.
(A real visitor pasted a non-code before opening the link and the pod sat at the retry screen for 4 h,
2026-10-15.)

#### Scenario: A wrong code

- **WHEN** a new owner submits a code the CLI rejects
- **THEN** the pod-agent presses Enter on the retry screen and its `codeRejections` count rises, and the
  card shows the error at once (an older image: on a new link, or after 20 s) with an empty box

### Requirement: A Claude Team/Enterprise login is told why Remote Control is off

Remote Control on a Claude Team or Enterprise plan stays off until an Owner of the Claude organization
turns it on (claude.ai/admin-settings/claude-code). The pod SHALL report the login's plan (`plan`, read
from ONE field of the credentials file, never the token) and whether Claude refused Remote Control with
"disabled by your organization's policy" (`rcOrgDisabled`, sticky until RC comes up). The Claude
sign-in step SHALL offer "Claude Team / Enterprise" in its "Other ways to connect" line; the link opens
the Team help window (see "Team and Enterprise help opens from the sign-in step"). When a signed-in Team/Enterprise login (or one Claude refused for org policy) has
Remote Control off, the "Starting your agent" step and the Claude card SHALL say why and link the admin
setting instead of "couldn't be verified", and the card SHALL offer Restore. Because Claude reads the
org policy only when it starts, a Restore after an org refusal SHALL restart Claude (the conversation
resumes) rather than retype `/remote-control`. (A new user, 2026-10-17, waited on a spinner with no reason
given.)

#### Scenario: Team plan with Remote Control off
- **WHEN** the pod reports `plan: "team"` and Remote Control is not active
- **THEN** the card SHALL name the plan, link Claude Code admin settings, and offer Restore

#### Scenario: Restore after the Owner turned it on
- **WHEN** the owner clicks Restore after Claude refused Remote Control for org policy
- **THEN** the pod SHALL restart Claude, which re-reads the policy and turns Remote Control on

### Requirement: The sign-in link survives a refresh mid-login

The Claude sign-in (OAuth) URL shown during a pod's first login SHALL be captured to durable state
(the pod row) by the gateway from the terminal links frame — the same path that already captures the
session URL — so the cockpit's Sign-in step renders it from the backend and survives a
navigate-away/refresh, not client-only. It SHALL be cleared once the pod is authed (the URL is spent).

While the pod is at the sign-in step and no captured value is yet shown, the cockpit SHALL POLL the
persisted value from the backend, not rely solely on the page-load prop or a live terminal frame — so
a value captured server-side AFTER the page loaded (notably a Codex device code, which reaches the
client via no frame) appears without a manual refresh. Polling stops as soon as a value lands, and
resumes while a submitted code is pending (a rejected code brings a new link).

#### Scenario: Refresh during sign-in

- **WHEN** a pod is at the sign-in step with a captured auth URL and the user reloads the cockpit
- **THEN** the sign-in link is still shown, served from the pod row

#### Scenario: Code captured after the page loaded

- **GIVEN** the cockpit is open at the sign-in step showing "Getting your sign-in code…"
- **WHEN** the gateway captures the code to the pod row while that page stays open
- **THEN** the cockpit's poll surfaces the code with no manual refresh

#### Scenario: After login

- **WHEN** the pod becomes authed
- **THEN** the stored sign-in URL is cleared and no longer shown

#### Scenario: Reconnecting a previously-authed pod re-surfaces its sign-in URL

A pod that was signed in before carries `authedAt` and a session URL from that login. When its login is
later wiped or expires and the agent returns to `/login` with a FRESH sign-in URL, the backend MUST
detect that authed→unauthed transition, reset the stale authed markers + dead session URL, and capture
the new URL — otherwise the onboarding capture (gated on first-login) never runs and the wizard hangs
on "Getting the sign-in link…" while the URL sits unread. The wizard SHALL read the sign-in URL from
BOTH the live agent state and the persisted pod row, so a lag in either path still surfaces it.

- **GIVEN** a pod with `authedAt` set (a prior login) whose agent is now unauthed with a fresh sign-in URL
- **WHEN** the backend reconciles it
- **THEN** it SHALL clear the stale `authedAt`/session URL, persist the fresh sign-in URL, and the wizard
  SHALL surface it (from the pod row or the live state) rather than hang

#### Scenario: The reconnect wizard does not close on the still-authed agent it starts from

- **WHEN** the owner opens the reconnect wizard for an agent whose login is only EXPIRING (still authed)
- **THEN** the wizard SHALL NOT treat that initial authed state as "done" and close — it stays open
  through the wipe, and only returns to the cockpit once the re-login actually completes

#### Scenario: Re-auth opens the reconnect wizard

The cockpit's re-auth affordance (both the "expiring soon" prompt on a still-valid login and the
"Reconnect" action on an expired one) SHALL open the RECONNECT wizard, a full session-interrupting
re-login, directly (no confirm dialog); the wizard itself states the session interrupt. (The
non-destructive setup-token "Renew" wizard was T3-only and was removed with T3 Code, 2026-11-26.)

- **WHEN** the owner triggers re-auth on any pod
- **THEN** the reconnect wizard SHALL open directly, labelled "Reconnect", stating the session interrupt

#### Scenario: The pasted code is validated against the LIVE agents, not stale stored config

The cockpit shows an agent's sign-in step by reading that agent from LIVE health, so accepting the
pasted code MUST validate against the same live truth — not the pod row's stored `agents` list, which
a legacy pod (created before that field was tracked) can have empty while genuinely running the agent.

- **GIVEN** a running pod whose stored `agents` list is empty/unknown, but whose live health reports
  `claude-code` running with a sign-in URL the cockpit is showing
- **WHEN** the user pastes the code for `claude-code`
- **THEN** the code SHALL be delivered to that agent's window (NOT rejected with "this pod does not run
  claude-code"); the guard only refuses when a KNOWN, non-empty agent set positively excludes the agent

### Requirement: The admin pod drill-in surfaces oversight data without impersonation

The backoffice per-pod view SHALL present read-only oversight of any pod without exposing the owner's
live terminal or session: the owner's email, the preview URL with its public/owner-only status,
current resource metrics (CPU/mem/disk/net) when the pod is running, whether each declared secret is
SET (never its value), sign-in / remote-control status, lifecycle, and any bound repo. The shortcut
to the owner-scoped cockpit SHALL appear only when the admin owns the pod (it 404s otherwise, by the
cockpit's ownership gate).

#### Scenario: Admin views another user's pod

- **WHEN** an admin opens `/admin/pods/[id]` for a pod they don't own
- **THEN** they see owner email, preview link + visibility, resources, secret set-status, and
  onboarding/lifecycle info — and NOT the "owner cockpit" shortcut

#### Scenario: Secret values are never exposed

- **WHEN** the admin view lists a pod's secrets
- **THEN** it shows only which keys are set, never any value

### Requirement: The sign-in step is agent-aware (Claude vs Codex)

The onboarding sign-in step SHALL match the pod's agent. Claude uses an auth URL + a code pasted
BACK into the CLI. Codex signs in by default with "Paste the link" (the same two steps as Claude: sign
in with ChatGPT from inside a card that shows the error page coming next, then paste that page's address —
agent-credentials; a "With a link" | "With a code" switch tops the step, defaulting to the code on a phone); its
fallback "With a code" is the device-code flow: a one-time code entered on OpenAI's site, nothing
pasted back — the gateway captures that code from the pod's terminal output (gated on the
`codex/device` marker) and persists it so the cockpit shows it, refresh-safe. Copy names the correct
agent and subscription throughout onboarding.

#### Scenario: A Codex pod signs in

- **WHEN** the sign-in step renders for a pod whose agent is Codex on the device-code fallback
- **THEN** it says "Connect your ChatGPT account", names the ChatGPT plan, shows the captured one-time code
  as a one-click copy control with a visible copy affordance (the same control the GitHub device flow
  uses), with a link to OpenAI's device page, and has NO paste-back field

#### Scenario: A Claude pod signs in

- **WHEN** the sign-in step renders for a Claude pod
- **THEN** it shows the two Connect steps: "Sign in with Claude", then "Paste your code"

### Requirement: Reaching "ready" is agent-aware (Codex has no remote control)

The onboarding "Start agent" → "Ready" transition SHALL account for the agent. Claude lingers on
"Start agent" until its remote-control session URL is captured or a best-effort RC window elapses.
Codex has NO remote-control session URL, so it SHALL move to "Ready" after just a short respawn grace
once logged in — never sit on the full RC fallback window (which left the cockpit on "Starting your
agent" while Codex was already answering in the terminal). The derivation is durable-state driven so a
refresh agrees, and the client's flip uses the same agent-aware wait. In the ready state, the Claude
remote-control hand-off copy (session list / `/remote-control`) SHALL NOT be shown for a Codex pod;
Codex shows a plain "open the terminal" affordance instead.

#### Scenario: A Codex pod finishes signing in

- **WHEN** a Codex pod has just logged in and has no session URL
- **THEN** the cockpit moves to "Ready" after a short grace (not the 90s RC window), and the ready
  state shows an "open the terminal" affordance with NO `/remote-control` hand-off copy

#### Scenario: A Claude pod finishes signing in

- **WHEN** a Claude pod has logged in
- **THEN** it waits for its remote-control session URL (or the RC window) before "Ready", unchanged

### Requirement: A Codex pod's ready state offers a pairing wizard

Because Codex has no clickable session URL, a Codex pod's ready state SHALL offer a pairing wizard
(the codex analog of Claude's "Continue in Claude") rather than a hand-off link. It SHALL explain the
in-app path to the pair screen for the phone and desktop apps (which differ) via a platform picker
that shows ONE platform's steps at a time (not both stacked), and the device name the pod registers
under, and let the owner generate a short-lived pairing code on demand, shown with a
live countdown to its expiry and a control to generate a fresh one. It SHALL surface a readable error
with a retry when the code can't be minted (daemon still starting, pod needs updating, or
unreachable), and note that remote control requires the pod to stay awake.

It SHALL NOT claim the pod is connected: pairing is recorded server-side by the Codex service and
nothing on the pod reveals it. (The daemon's `remote_control_enrollments` row looks like such a signal
but is its own self-enrollment — identical on paired and unpaired pods — and keying a "Connected"
badge off it told users they were paired before they had done anything. Shipped and reverted
2026-07-27.) The wizard states where the code lands instead.

#### Scenario: The owner opens a ready Codex pod

- **WHEN** the cockpit shows a ready Codex pod
- **THEN** it presents the pair-screen guidance + device name and a control to generate a pairing
  code — no Claude session-URL hand-off

#### Scenario: The owner generates a code

- **WHEN** the owner generates a pairing code
- **THEN** the code is shown as a one-click copy control with a countdown to expiry and a "new code"
  control; a failure shows a retryable error instead

#### Scenario: QR for the phone flow on a wide viewport

- **WHEN** a code is shown, the Phone platform is selected, and the cockpit is on a desktop-sized
  viewport
- **THEN** a QR encoding `https://chatgpt.com/codex/pair?pairing_code=<code>` is shown to scan with
  the phone; on the Desktop platform (no scanner) or a narrow viewport, only the code is shown

### Requirement: The cockpit ready-state renders one self-contained card per agent

Once a pod is ready, the cockpit SHALL render one card per agent the pod hosts. Nothing about one
agent renders inside another's card. The only pod-level action in the ready state is the preview
link; the terminal is NOT an access method here — it lives in the Admin tab, and appears in a card
only as a transactional sign-in step that deep-links to that agent's named terminal tab.

Each card is an explicit state machine — starting → needs sign-in → connected (Claude: with/without
a hand-off link · Codex: remote control on/off) — showing one status line and one primary action for
the CURRENT state, so the owner always knows where they are and what happens next. **No card state
may direct the owner to the terminal.** The terminal is the Admin surface; anything a card needs
done, the pod does itself or the card does inline. State comes from
the pod's per-agent report; when a pod's image predates that report, the card SHALL say state is
unavailable and point at the software update, rather than guessing.

#### Scenario: Two agents, two cards

- **WHEN** a pod runs Claude and Codex
- **THEN** the cockpit SHALL show a Claude card and a Codex card, each with its own status dot,
  status line, and state-appropriate action — never interleaved rows

#### Scenario: A just-added agent is acknowledged and signed in from the card

- **WHEN** an agent is added to a live pod
- **THEN** its card SHALL first show it starting, then (unauthenticated) an explicit "not signed in
  yet" state carrying the SAME sign-in flow the onboarding wizard uses — Claude: its captured OAuth
  link plus a paste-the-code-back box; Codex: its one-time device code plus the OpenAI link — scoped
  to that agent's own window. The terminal SHALL NOT be part of the sign-in flow; the pasted code is
  delivered to that agent's window server-side, never typed over the terminal socket (which follows
  the ACTIVE window and can land on the wrong CLI)

#### Scenario: Adding an agent opens its sign-in at once

- **WHEN** the owner confirms "Add Codex", also on a pod that is still starting its app
- **THEN** the agent's sign-in page SHALL open at once and show "Starting sign-in…" while the agent is added, never a
  busy button on the pod page. The add and the page's polled reads (agent states, app listening) SHALL be route
  requests, not server actions: those run one at a time per page, so a slow poll delayed the add by minutes, and
  leaving the page dropped it

#### Scenario: Claude's hand-off stays direct

- **WHEN** a Claude session URL is available for THAT agent
- **THEN** the Claude card SHALL offer "Continue in Claude" as its one-click action, using the
  agent's OWN captured link (an added Claude's link is its own, not the primary's)

#### Scenario: Remote control is enabled for the owner, not by the owner

- **WHEN** a Claude agent (primary or added) becomes signed in without remote control yet enabled
- **THEN** the pod SHALL enable it in that agent's own window, and the card SHALL report it as in
  progress — it SHALL NOT instruct the owner to run `/remote-control` in a terminal

#### Scenario: Degraded honestly on an old image

- **WHEN** the pod's image predates per-agent state reporting and legacy signals can't resolve a
  card's state
- **THEN** the card SHALL say state is unavailable and point at the pod software update — not render
  a guessed state

### Requirement: The update offer says what it contains

The Software row SHALL summarise the pending update — how many changes and which parts of the pod
they touch — rather than only that one exists, so the owner can judge whether a restart is worth it
without opening anything.

Opening the update SHALL present ONE dialog that both explains and confirms: what each build is
(identified by DATE first, a short id second — never "<hash> → <internal build alias>"), what
changes, what is kept (files, agent plan and history, sign-in, secrets), what happens (the pod hands
off, restarts, the agent resumes), the session-interruption warning, and the action itself. It SHALL
NOT be split into an informational dialog and a separate confirmation: that forces the owner to open
both to decide, and duplicates copy that must then be kept in sync. No fact SHALL appear twice within
the dialog.

#### Scenario: Deciding in one place

- **WHEN** the owner opens the update
- **THEN** a single dialog SHALL carry the changes, the consequences and the confirm action, and
  cancelling it SHALL change nothing

#### Scenario: An update with changes

- **WHEN** release notes were recorded for the target image
- **THEN** the row SHALL show the change count and affected areas, and the dialog SHALL list the
  changes

#### Scenario: An update with nothing new

- **WHEN** the target image contains no changes to what the pod runs
- **THEN** both the row and the dialog SHALL say so plainly, instead of implying a benefit

### Requirement: The preview is presented as a live preview card

The pod's preview SHALL be presented as a card — a browser-chrome bar carrying the URL (copyable)
and its visibility (public / owner-only), a view of the running app, and an Open action — rather than
a lone button. The card SHALL remain informative when the app view is not available (app not started,
crashed, still building): the URL, the visibility, and Open SHALL always be present, and a blank
frame SHALL never be the only thing the card communicates. The card SHALL decide whether to warn from
the pod's own report of whether anything is LISTENING on the app port — and SHALL stay silent when the
app is up, rather than captioning a working page with a permanent "blank?" hedge.

The app view SHALL be a LIVE scaled-down iframe of the running app (owner preference: a live view is
more useful than a static thumbnail). The card SHALL NOT render any app view until liveness is
CONFIRMED (`appListening` true) — never optimistically while still checking — so it never flashes a
view it is about to hide. After the app comes up the view refreshes itself twice (at 5 s and 13 s —
an app that runs database migrations on first boot answers its port before its first render, so the first load can be stale), and the
manual Reload does the same, WITHOUT a visible flash: a refresh loads in a hidden frame and replaces the
shown one only after it has loaded and had a moment to paint; exactly one frame is visible at all times
(owner, 2026-10-11).

The pod-side self-screenshot (the pod-agent shoots its own loopback `:3000` at 1200×750 with the image's
prebaked headless Chromium, letting the page's JS run first, and serves a PNG on `/preview-shot`) is shown
as a 16:10 thumbnail on the RIGHT of each dashboard pod card when the card itself is wide enough
(container query) and the app is serving; no shot → no image box, never a broken image.

#### Scenario: Running pod

- **WHEN** the pod is running and a preview URL exists
- **THEN** the card SHALL show the live app view, the URL, its visibility, and Open

#### Scenario: The app is serving

- **WHEN** the pod reports something listening on the app port
- **THEN** the card SHALL show the live app view with NO warning caption, and SHALL NOT have flashed it
  before liveness was confirmed

#### Scenario: Still confirming liveness

- **WHEN** the pod is running but whether anything is listening is not yet known
- **THEN** the card SHALL show a light "checking" placeholder, NOT an app view it may immediately hide

#### Scenario: Nothing is serving

- **WHEN** the pod reports nothing listening on the app port
- **THEN** the card SHALL say so and what to do about it

#### Scenario: Stopped pod

- **WHEN** the pod is not running
- **THEN** the card SHALL say the preview is live only while the pod runs, instead of framing a
  dead URL

#### Scenario: The URL is readable and copyable at any width

- **WHEN** the card is rendered
- **THEN** the URL SHALL be shown in full where it fits and ellipsized where it does not (never
  hard-clipped mid-character), its copy affordance SHALL stay visible so a click gives visible
  feedback, and the page SHALL NOT scroll sideways
- **AND** on a narrow viewport the URL SHALL take its own full-width row rather than being squeezed
  between the visibility chip and the actions

### Requirement: The owner sees what Podway did to their pod

Podway can suspend, resume, change the image of, roll back and repair any pod. Those actions
currently delegate to the same paths the owner uses, which made them indistinguishable from the
owner's own. Every action Podway takes on someone's pod SHALL be recorded distinctly and SHALL be
visible to that pod's owner.

Only actions that CHANGED something SHALL be recorded — a check that repaired nothing is not an
event. The principle: if we are comfortable doing it, we should be comfortable saying it; if we are
not comfortable saying it, that is the signal not to do it.

#### Scenario: Podway resumes a pod the owner suspended

- **WHEN** an operator resumes someone's pod
- **THEN** the owner's cockpit SHALL show that Podway resumed it, and when

#### Scenario: The owner acts on their own pod

- **WHEN** the owner suspends or updates their own pod
- **THEN** nothing SHALL be attributed to Podway

#### Scenario: A pod nobody touched

- **WHEN** Podway has never acted on a pod
- **THEN** the cockpit SHALL say so plainly rather than showing an empty area

### Requirement: A pod shows ONE state, and its timestamp says what it measures

A pod SHALL present a single current state. An in-flight image update SHALL REPLACE the pod's status
rather than sit beside it: showing "Running" and "updating…" together presents two competing truths
and leaves the owner unsure which applies. The update state SHALL read as transitional (amber,
pulsing), like the pod's other mid-transition states.

A relative timestamp on a pod SHALL say what it measures. A bare "8h ago" beside a status badge reads
as the age of the status, or of the pod, or of the update; it is the last time anything happened
inside the pod, and SHALL be labelled as such.

#### Scenario: An update is in flight

- **WHEN** a pod is running and an image update is underway
- **THEN** the card and the cockpit SHALL show the updating state INSTEAD of Running, and SHALL NOT
  show both

#### Scenario: An update is merely available

- **WHEN** an update is available but not started
- **THEN** the pod's real status SHALL remain shown, alongside the separate "Update available" marker

### Requirement: Resource charts are a timeline the owner can zoom

Resource history SHALL be presented over selectable windows (1h, 3h, 8h, 24h, 7d, 30d), each served at
its own resolution (up to 24h at the 1-minute tier, then 5-minute, then hourly). Alongside the selection the surface SHALL state what the pod ACTUALLY holds —
how many points, covering how long — because a "30 days" button on a pod that booted yesterday
otherwise implies a month of history that does not exist.

Gaps SHALL be drawn as breaks, never bridged: a suspended pod records nothing, and a line drawn
across that gap claims activity that did not happen.

Network SHALL be drawn as two series in one chart — in and out, on the `--net-in` / `--net-out` data
tokens (no status colour) — with a legend carrying each current value. When the pod reports per-core
CPU, the CPU card SHALL also show, under the line chart, a per-core heatmap over the window (a row label
per core; 0% very light → 100% the full CPU colour), and one labelled row per core ("Core 1", a bar, the
current % in tabular numbers) in core order — past 8 cores only the busiest 8, with a "+N more" toggle; a pod that does not report it (pod-agent older than per-core sampling, or a cgroup-limited
self-host pod) SHALL show the total only, with no error. Owner cockpit (cloud and self-host) and the
admin Usage tab render the same component.

#### Scenario: A pod on an older image
- **WHEN** the samples carry no `cpuCores`
- **THEN** the per-core view is hidden and the total CPU chart renders as before

#### Scenario: A young pod viewed over a wide window

- **WHEN** the owner selects a window longer than the pod's history
- **THEN** the charts SHALL show what exists and state the real coverage rather than implying more

### Requirement: Usage is a timeline, and always states its window

A pod's running history SHALL be presented as the running/suspended stretches it is made of, not as
totals alone, on both the owner and operator surfaces. Totals answer "how much" and never "when", and
"when" is what connects a suspend (or a crash marker) to the resource charts beside it.

The span the figures cover SHALL be stated. The event log begins the day instrumentation shipped and
is not backfilled, so an unlabelled total reads as a lifetime figure for a pod whose history starts
last week.

The stretches SHALL come from the same fold that produces the totals, so the picture and the numbers
printed beside it cannot disagree. Durations SHALL be rendered at a resolution that matches the
drawing — a stretch shown as a tenth of the bar must not be labelled the same as one shown as most of
it.

#### Scenario: A pod suspended and resumed

- **WHEN** a pod has been suspended and resumed
- **THEN** the history SHALL show the running and suspended stretches in proportion, with the
  observation window stated

### Requirement: The operator's view stays live while something is moving

While a pod is in a transient state — updating, provisioning, starting, stopping — the admin drill-in
SHALL keep itself current, and SHALL show elapsed time advancing. An operator watching a stuck update
on a page that never changes cannot tell a slow update from a dead page.

It SHALL NOT poll on the happy path. This surface reconciles against the provider on every load, so
an unconditional heartbeat would mean a provider call per open tab forever, and a backgrounded tab
must not keep a machine warm.

#### Scenario: Watching an update

- **WHEN** an operator has the drill-in open for a pod that is updating
- **THEN** the stage and elapsed time SHALL advance without the operator reloading

#### Scenario: An idle pod

- **WHEN** the pod is in a settled state
- **THEN** the page SHALL NOT poll

### Requirement: An operator can resize a pod, and the owner is told

The admin drill-in SHALL allow changing a pod's size. "Memory is near the ceiling" is a support
request, and an operator who can suspend, update, roll back and delete but NOT resize must hand the
one useful remedy back to the user.

A resize SHALL be recorded as an admin action in the OWNER's activity, named in the size's human
label rather than its tier id. It changes what the owner is billed, and an unexplained bill change is
worse than the problem it fixed. A resize to the size the pod already has SHALL be a no-op — it would
otherwise cut a live agent session for nothing.

#### Scenario: Operator resizes someone else's pod

- **WHEN** an operator changes a pod's size
- **THEN** the owner SHALL see an entry naming the new size in words

### Requirement: Provisioning failures are diagnosable from the screen

Where a pod's provisioning has retried, or a build lease is recorded, the admin drill-in SHALL show
the attempt count and the lease — including whether the lease is still HELD or has EXPIRED. A pod
stuck behind an expired lease has nobody building it, and that state was previously invisible on
every screen.

These SHALL be hidden on the happy path so they read as a signal rather than another row.

#### Scenario: A pod stuck behind an expired lease

- **WHEN** a lease timestamp is in the past
- **THEN** the surface SHALL say no worker is building the pod

### Requirement: An operator can repair, not only observe

The admin drill-in SHALL offer doctor — the active check — and the ability to apply its SAFE fixes.
An operator who can see that a pod is broken but cannot act on it has to hand the problem back to the
owner, who has the fix button but not the context.

Invasive repair (replacing files) SHALL remain owner-only, and SHALL be refused by the admin action
itself rather than merely hidden from the operator's screen: replacing a user's files is a decision
for the person whose files they are, and a hidden button is not an access control.

The operator's health view SHALL be single-sourced on doctor, the same source the owner's is. The
passive report and doctor apply different filters, so rendering the passive one here let a single pod
show the owner nothing and the operator several problems.

Successful self-repairs SHALL be shown, not only the give-ups: a pod that has quietly restarted an
agent nine times is reporting something, and only the failures were visible before.

#### Scenario: Operator finds a fixable problem

- **WHEN** doctor reports a safely fixable finding on another user's pod
- **THEN** the operator SHALL be able to apply the safe fix

#### Scenario: Operator faces a finding that needs files replaced

- **WHEN** the only remedy replaces files
- **THEN** the admin surface SHALL NOT offer it, and the admin action SHALL refuse it if called

### Requirement: One pod is described the same way to both audiences

Where both surfaces state the same fact — whether an update is available, an image digest, what a
destructive control will do — they SHALL derive it from ONE shared definition.

Duplicated predicates drift, and the drift surfaces at the worst moment: mid-update, one audience was
told an update was available while the other was told the pod was up to date. Digests SHALL be
abbreviated identically on both, so the two people can match the string by eye.

Copy describing a CONSEQUENCE SHALL be shared, not re-worded per surface, and SHALL NOT name a
specific agent where the pod may run another one. The warning that a control ends a live agent
session SHALL appear on both surfaces — an operator acting on someone else's pod cannot see what its
agent was doing, so the warning matters more there, not less.

#### Scenario: A pod is mid-update

- **WHEN** an update is in flight
- **THEN** both surfaces SHALL indicate an update is in progress, and neither SHALL report the pod as
  up to date

### Requirement: An operator and an owner see the same pod the same way

The admin drill-in SHALL render pod resources through the SAME component the owner's cockpit uses,
not a parallel operator rendering. Two renderings of one pod drift, and then an operator and an owner
describe the same machine differently — which is the expensive kind of confusion during an incident.

Agent activity SHALL be shown as a timeline with its shares on the legend, not as a sentence of
percentages, on both surfaces.

#### Scenario: Operator opens a pod they do not own

- **WHEN** an operator views another user's pod
- **THEN** the resource charts SHALL load through an admin-scoped read and show the same history the
  owner sees

### Requirement: Activity is measured by time, not by sample count

Agent-activity shares SHALL be weighted by the time each sample stands for. Samples from a coarse
rollup tier represent far more time than recent ones, so counting samples equally would let a recent
busy minute outweigh a quiet hour.

Time the pod was suspended SHALL be excluded rather than attributed to the last known state — the
pod recorded nothing across a gap, and carrying a state over it would assert knowledge we lack.

#### Scenario: A wide window spanning several tiers

- **WHEN** activity is summarised over a window whose samples come from more than one tier
- **THEN** each sample SHALL count for the time it represents

### Requirement: The cockpit groups read-only monitoring into one Insights tab

The pod cockpit SHALL present its read-only monitoring — live resource metrics, the pod's activity
history, and its static details (image, region, skills, rules, preview URL, replay walkthrough) — as a
single **Insights** tab, so the tab strip (Control · Settings · Secrets · Insights · Admin) stays short
enough to fit a phone without horizontal scroll. Within Insights the three are **sub-tabs**
(Metrics · Activity · Details) that show one view at a time (defaulting to Metrics), so the page never
grows into one long crowded scroll. The retired `?tab=stats`, `?tab=activity`, and `?tab=details`
deep-links SHALL resolve to the Insights tab — on the matching sub-tab — so old links, shared URLs, and
guided-tour anchors do not dead-end.

#### Scenario: An old ?tab=stats link still resolves

- **GIVEN** a shared or bookmarked cockpit link with `?tab=stats` (or `?tab=activity` / `?tab=details`)
- **WHEN** the owner opens it
- **THEN** the cockpit SHALL open on the Insights tab rather than falling back to the default tab

### Requirement: Cockpit reads run in parallel, so one slow read can't freeze the others

The cockpit's polled reads — the live-signals feed, the Secrets tab, the Insights tab's metrics — SHALL be served
by HTTP Route Handlers (`GET /api/...`) consumed via `fetch`, NOT by Next.js server actions. Server
actions run one-at-a-time per client on a single serialized lane; the always-on live-signals poll can
stall on a wedged pod's health probe and monopolize that lane, leaving every other read stuck in its
loading skeleton until a full page reload resets the client's action queue. Route Handlers run on the
parallel HTTP lane, so a slow poll can never starve a tab's read. Each read stays owner-scoped (the
service authorizes by the session user) and never returns a secret's value, only whether it is set.

#### Scenario: A wedged pod does not freeze the cockpit's other tabs

- **GIVEN** one of the owner's pods is unresponsive, so its health probe is slow
- **WHEN** the owner opens the Secrets or Insights tab while the live-signals poll is mid-sweep
- **THEN** that tab's data SHALL load on its own parallel request rather than queue behind the poll and
  stick in a skeleton until a manual refresh

### Requirement: The live-signals sweep is bounded, deduplicated, and fails fast

The dashboard card poll reads every running pod, so its cost is the thing that decides whether the
dashboard feels alive or stuck. Five rules bound it. They were added together after the owner
reported the UI "getting slow or even feels stuck from time to time" during fleet updates
(2026-09-07); at rest the baseline was already fine, which is why a rest-only measurement had missed
it.

1. **One sweep per owner, shared.** Reads SHALL be cached per owner AND deduplicated in flight: a
   caller arriving while a sweep runs SHALL await that sweep instead of starting another. The cache
   alone does not achieve this — while a sweep runs the cached value is still stale, so at the
   client's 3s transitioning-poll a 30s sweep accumulates roughly ten concurrent sweeps of the whole
   fleet, each doing identical work. The in-flight entry SHALL be cleared even when the sweep
   throws, so a failure cannot wedge the owner.
2. **A worker pool, not a batched barrier.** Probes SHALL run through a fixed number of lanes each
   pulling the next pod, so a slow pod delays only its own lane. The same applies to the admin fleet
   sweep. A barrier finishes each group at the pace of its slowest member, which on a fleet sweep is
   the normal case, not the exception.
3. **A short probe budget for user-facing paths.** A probe serving a dashboard request SHALL use a
   seconds-scale timeout and report the pod UNKNOWN on expiry. The long default remains for
   control-plane callers, where no human is waiting.
4. **No probe for a pod mid-update.** When the row records an update in flight, signals SHALL come
   from the row and no probe SHALL be issued. Its card already reads `updating`, while it is the
   probe most likely to hang — the machine is being recreated underneath it.
5. **A per-pod circuit breaker.** After a bounded number of consecutive failures for the same pod,
   the sweep SHALL report it unknown and back off with a bounded, growing retry, closing on the
   first success. A pod reported from the breaker SHALL be reported UNKNOWN and never as its last
   known-good value — a dashboard that keeps showing "healthy" through an outage is worse than the
   slowness this fixes.

#### Scenario: Polls stack up during a fleet update

- **GIVEN** a live-signals sweep for an owner is already running
- **WHEN** further polls for that owner arrive before it finishes
- **THEN** the fleet SHALL be probed once for the whole group and every caller served that result

#### Scenario: One wedged pod among healthy ones

- **GIVEN** more running pods than there are lanes, one of which never answers
- **WHEN** the sweep runs
- **THEN** pods behind the wedged one in the queue SHALL complete before it, not after

#### Scenario: A pod being recreated

- **GIVEN** a pod with an update in flight
- **WHEN** the sweep runs
- **THEN** no probe SHALL be issued for it, and its row SHALL report `updating` and NOT `unreachable`

#### Scenario: A pod whose agent has been dead for hours

- **GIVEN** a pod whose probe has failed consecutively past the breaker threshold
- **WHEN** subsequent polls run
- **THEN** it SHALL be reported unknown without paying the probe timeout, until the backoff elapses


### Requirement: The live-signals sweep records what it actually cost

The control plane SHALL record the duration of each dashboard sweep, along with how many pods it
held, how many it probed, and how many the circuit breaker skipped, and SHALL expose a summary
(p50/p95/max plus recent samples) on an admin-authenticated read.

This exists because the sweep's cost was optimised against a synthetic bench with a mock provider.
That models the mechanism but not real contention on the host, so a claim about production could
not be supported by anything measured. Without this, the only available check is asking the owner
whether the dashboard feels faster.

The record SHALL be bounded, and only slow sweeps SHALL be logged — at the client's fast poll a log
line per sweep would bury the signal it exists to surface, and unbounded history would make the
instrumentation itself a leak.

#### Scenario: Measuring a real fleet update

- **WHEN** an operator reads the timing summary during a fleet update
- **THEN** it SHALL report real sweep durations, with the probe and breaker counts for each

#### Scenario: A long-running process

- **WHEN** many sweeps have run
- **THEN** the retained history SHALL stay bounded

### Requirement: Switching cockpit tabs keeps you oriented

Cockpit tab panels differ in height by hundreds of pixels, and the dashboard's scroll container
CLAMPS to the shorter panel's maximum — so switching from a tall tab to a short one silently moved
the reader to the top of the page. Switching SHALL leave the owner looking at the tab strip they just
used, and panels SHALL keep a minimum height so the page does not collapse between tabs.

The correction SHALL be computed AFTER the incoming panel has laid out. Aligning against the outgoing
panel's height overshoots — the strip settles just above the viewport, which is the same "where did my
tabs go" failure in a subtler form, and it only reproduces once panel height has grown with real
content.

#### Scenario: A tall panel followed by a short one

- **WHEN** the owner scrolls to the bottom of the tallest tab and switches to the shortest
- **THEN** the tab strip SHALL remain on screen, neither below the fold nor above the viewport

### Requirement: The cockpit surfaces pod health only when it is bad

The cockpit's main (ready) surface SHALL be reserved for problems the OWNER would notice or must act
on (alerts option B, owner 2026-11-15). The health strip SHALL render only a WHITELIST
(`apps/web/lib/owner-issues.ts`), and NOTHING otherwise — the strip's presence is itself the signal:
the session is dead or could not be restarted; an agent stopped (exited to a shell, or the watchdog gave
up on it, or it did not come back after an update); the dev server (the owner's app) keeps crashing; the
disk is critically full; an agent is stopped at a prompt (`agent-menu-stuck:*`). Each problem is ONE card:
one plain sentence of what is wrong and what Podway already did, and ONE button (Open terminal, Open in
Claude, or Resize…) — never a CLI command. Sign-in expired / needs sign-in and Remote Control down stay on
the agent's card, which already carries their one button (Reconnect / Restore remote control). An agent's
own background job (`repair-gave-up:startup:<slug>`, not the dev server) is NEVER on this surface, nor on
the dashboard card's red status, regardless of the severity an older bundle reports. Warn-level
machinery (low disk, low memory, a scheduler) stays in Admin. The health strip is a live signal and
self-clears when the condition clears; it is not dismissible. The incident banner owns its own spacing,
so a banner that hides itself leaves no gap above the pod name.

The full check list (warn and info included) and an explicit healthy result SHALL live in the Admin
tab, drawn from ONE source so that opening the tab and running the check on demand can never disagree:
routine use never meets the machinery, but someone who asks the question gets an answer rather than
silence.

#### Scenario: Healthy pod

- **WHEN** the pod reports no live critical pod-level problems
- **THEN** the ready state SHALL show no health strip

#### Scenario: A live-critical problem

- **WHEN** the pod is unreachable, out of disk, or auto-repair has given up
- **THEN** the strip SHALL name it with its consequence, its severity visible at a glance, and it SHALL
  NOT be dismissible (it is a live signal that clears when the condition clears)

#### Scenario: A warn-level live problem stays off the main surface

- **WHEN** the pod reports a warn-level pod problem that is not "the pod is down"
- **THEN** the main ready surface SHALL NOT pin it, and it SHALL remain visible in the Admin health panel

#### Scenario: Asking explicitly

- **WHEN** the owner opens the Admin tab's health panel on a healthy pod
- **THEN** it SHALL say no problems were found, rather than showing an empty area

#### Scenario: An agent stopped at a prompt
- **WHEN** the pod reports `agent-menu-stuck:claude-code`
- **THEN** the Control tab SHALL show one card, "Claude is stopped at a question in its terminal and is
  waiting for your answer.", with one "Open terminal" button

#### Scenario: An agent's own job keeps failing
- **WHEN** the pod reports `repair-gave-up:startup:t01-shadow`
- **THEN** the Control tab SHALL show nothing, and Admin › Pod health SHALL show a grey row "t01-shadow
  keeps exiting · Claude was told · <time ago> · nothing for you to do" with no fix button

### Requirement: Past incidents are dismissible and retraceable in an Activity log

Anything that already happened and recovered — an OOM that restarted the agent, a background process
that was killed, a completed update/resize/repair — is NOT a live "the pod is down" signal and SHALL
NOT pin permanently to the cockpit. Such incidents SHALL be surfaced as a **dismissible** banner and
SHALL be retraceable afterwards in a dedicated **Activity** tab that lists what actually HAPPENED —
real events, newest first, grouped by day with the relative age on the day heading (not repeated on
each event) — including events the owner has dismissed (marked as such). Momentary "logging"
statuses that are a step WITHIN an operation (e.g. "Updating…", "Resizing…") are NOT events and
SHALL be excluded; only the completed event (updated, resized) appears, attributed to the actor
(today "You updated…"; a future automatic update would read "Podway updated…").

Dismissal SHALL be durable and cross-device (recorded server-side on the event), and a single dismiss
SHALL clear the **whole current pile** of banner-worthy incidents on that pod — not one at a time — so
a pod that failed repeatedly does not require repeated dismiss-and-reload. A **new** occurrence after a
dismissal (an incident newer than what was dismissed) SHALL surface again, so a recurring problem is
never silently swallowed.

#### Scenario: An OOM restarts the agent

- **WHEN** the pod emits a critical unplanned incident that already recovered (e.g. `oom_killed`)
- **THEN** the cockpit SHALL show a dismissible banner (not a permanent pinned strip), and the incident
  SHALL appear in the Insights tab's activity feed

#### Scenario: Dismissing a pile of repeated incidents

- **WHEN** the pod has accrued several undismissed incidents over time and the owner dismisses the banner
- **THEN** every banner-worthy incident at or before that one SHALL become dismissed in a single action,
  and SHALL remain visible (marked dismissed) in the Insights tab's activity feed

#### Scenario: A new incident after dismissal

- **WHEN** a fresh incident occurs after the owner has dismissed the earlier ones
- **THEN** the banner SHALL surface again for the new incident

### Requirement: The Codex card owns pairing and the remote-control switch

The Codex card's status line SHALL name the confirmed paired devices (self-reported at
pair time — pairing is recorded server-side by OpenAI and is not observable from the pod). Removing
a device from that list edits ONLY Podway's record: the Codex CLI exposes `start`/`stop`/`pair` and
no revoke, so the pod CANNOT disconnect a paired device. The control SHALL therefore confirm first
and state plainly that the device stays connected and must be removed in the Codex app — it SHALL
NOT present as a disconnect; a generic "remote control is on" sentence with the devices buried in the wizard is
not acceptable. The pairing wizard SHALL open ONLY from an explicit open control (never on its own —
see below), SHALL have an explicit close, and SHALL collapse/close after a confirmed pairing.

A Codex card with at least one paired device is DONE: its wizard SHALL stay collapsed and the card
SHALL offer exactly ONE control — "Pair another device". No disclosure that merely reveals another
button. There is deliberately NO
"turn remote control off" control — switching it off only breaks the owner's own devices, and
forgetting a device is the actual remedy. "Turn remote control on" exists solely as RECOVERY from a
stopped/dead daemon (the off state names the consequence: paired devices can't reach the pod).
Claude's remote control has no external switch (it is governed in-session by `/remote-control`);
the Claude card SHALL state the fact rather than fake a toggle.

#### Scenario: Removing a device is honest about what it does

- **WHEN** the owner removes a device from the card's paired list
- **THEN** they SHALL be told, before it happens, that this only updates Podway's record and that
  the device stays connected until they remove this pod in the Codex app

#### Scenario: Devices in the status line

- **WHEN** Codex remote control is on and devices have been confirmed
- **THEN** the card's status line SHALL list them by name, each with an inline forget control, and
  the wizard SHALL NOT repeat the list

#### Scenario: Paired card is collapsed

- **WHEN** Codex remote control is on and at least one device is paired
- **THEN** the card SHALL show its status line (devices inline) and a single "Pair another device"
  control, with the wizard collapsed

#### Scenario: An empty or loading device list is not a readiness gate

- **WHEN** Codex remote control is on and the owner's remembered-device list is empty, still
  loading, or the pod's agent report hasn't arrived yet — including across a reload, a delayed
  Codex-live update, or completing another agent's onboarding
- **THEN** the pairing wizard SHALL NOT open on its own: an empty/unloaded list means "Podway
  remembers no labels," not "nothing is paired" (OpenAI-side enrollment is invisible to Podway) and
  not "onboarding is incomplete"; the normal cockpit SHALL remain visible with its explicit "Pair a
  device" control until the owner clicks it

#### Scenario: Recovering a stopped daemon

- **WHEN** the daemon is down while Codex is signed in
- **THEN** the card SHALL show the off state with its consequence and a single
  "turn remote control on" recovery action

#### Scenario: Pairing an additional device

- **WHEN** the owner opens the pairing flow from the card
- **THEN** it expands in place with a fresh code and an explicit close, and collapses once the
  pairing is confirmed

### Requirement: Adding GitHub to an existing pod authorizes, chooses a repo, and clones it

Connecting GitHub to an already-running pod SHALL be a guided flow that authorizes the account, lets
the owner choose one of their repositories, and then places that repository in the pod — not merely a
token authorization. After authorization the flow SHALL present a repository picker (the owner's
repositories for the pod's connection) and, on selection, SHALL clone the repository into the pod's
`~/work`. The outcome SHALL be surfaced to the owner: a success when the repository is placed, or the
"one pod, one repo" refusal when `~/work` already has code. Only the pod's owner SHALL be able to
initiate the clone.

#### Scenario: Connect and clone on an empty pod

- **WHEN** the owner connects GitHub to a pod whose `~/work` is empty and picks a repository
- **THEN** the repository SHALL be cloned into `~/work` and the cockpit SHALL confirm it

#### Scenario: Connect on a pod that already has code

- **WHEN** the owner picks a repository for a pod whose `~/work` already contains a workspace
- **THEN** the cockpit SHALL show that the pod already has a workspace and no files SHALL be changed

### Requirement: The cockpit relay row explains itself

> SYNCED from `openspec/changes/relay-egress-tunnel` on 2026-08-04.

The relay row SHALL carry a short, plain-language explanation the owner can open in place (an ⓘ),
stating what the relay does AND its limits: on only while they run it; public web only, never their
private network; logged for them with the platform keeping the site name only; rate-limited per site;
and signed-in access opt-in per site. It SHALL say plainly that it is not an anonymous proxy. The
owner SHALL NOT have to read external documentation to decide whether to run it.

#### Scenario: Owner opens the relay explanation

- **WHEN** the owner opens the relay row's ⓘ
- **THEN** they SHALL see what the relay does and each of its limits, without leaving the app

### Requirement: The cockpit relay indicator reflects REAL liveness, not a stale flag

The cockpit's relay indicator SHALL report "connected" only while the relay link is actually live —
driven by real proof-of-life (the gateway's ping/pong on the relay socket), NOT by a timer that keeps
asserting "connected" after the socket has gone half-open. A half-open link (owner's machine slept,
a network blip with no FIN/RST) SHALL be detected and reflected as disconnected, so the owner is never
shown "connected" while their pods actually time out. When the link has dropped/flapped recently, the
indicator SHALL surface that instability (a recent-drop signal) rather than showing an unqualified
"connected" — the flapping that was previously invisible as "connected, 0 errors."

#### Scenario: The relay link goes half-open

- **WHEN** the relay socket dies without a clean close (sleep/wake, network blip)
- **THEN** the gateway's liveness heartbeat SHALL detect it within its ping/pong window and the cockpit
  SHALL report the relay as not-connected, instead of "connected" while pod traffic silently fails

#### Scenario: The relay has flapped recently

- **WHEN** the relay reconnected after one or more recent drops
- **THEN** the cockpit relay indicator SHALL surface the recent instability, not a bare "connected"

### Requirement: Relay oversight covers both consumers

> SYNCED from `openspec/changes/relay-egress-tunnel` on 2026-08-04.

The admin relay view SHALL show BOTH relay consumers — pages fetched AND connections tunnelled —
including connections carried and data moved, broken down **per domain, per relay owner, and per pod**,
so an operator can see what a relay is actually being used for and who is driving it. Per-owner and
per-domain figures MAY accumulate for the life of the gateway process; **per-pod attribution SHALL be
derived from connections open at that moment only**, so it disappears when the traffic stops and is
never accumulated or persisted. The view SHALL remain domain-level throughout: never a URL, never
content. A pod that only tunnels SHALL still appear in the per-pod view. The view SHALL also show, per
owner, whether that relay's tunnel is currently known to work. A gateway that predates the tunnel SHALL
degrade to the fetch-only view rather than erroring.

#### Scenario: A relay carrying tunnelled traffic

- **WHEN** an operator opens the relay view while pods are egressing through relays
- **THEN** it SHALL show open tunnels, data moved, and per-domain connection counts alongside fetch
  activity, with no URL or content

#### Scenario: Attributing tunnel load to an owner and a pod

- **WHEN** an operator opens the relay view while a pod is tunnelling
- **THEN** the owning relay SHALL show its connection and byte totals and its tunnel health, and the pod
  SHALL appear with its open connections — even if that pod has fetched nothing

#### Scenario: The tunnelling stops

- **WHEN** every tunnelled connection for a pod closes
- **THEN** that pod SHALL drop out of the per-pod view, because per-pod attribution is live-only

### Requirement: The cockpit says whether the tunnel actually works

> SYNCED from `openspec/changes/relay-egress-tunnel` on 2026-08-04.
> AMENDED 2026-08-05: the row is near-realtime by POLLING the last-known health, and drops the manual
> re-check button. Rendering a dashboard must never open a connection through the owner's machine, so a
> "re-check" button — which did exactly that on click — was the wrong affordance. The connect-time
> canary plus live traffic keep the state fresh; the row just reads it.

A connected relay is not the same as a working tunnel: the websocket can be up while connections
through it fail. The cockpit relay row SHALL therefore distinguish the two, showing whether a real
connection through the tunnel is known to succeed. The platform SHALL verify this automatically once
when a relay connects; the row SHALL then keep itself current by polling the last-known result on a
short interval, rather than requiring the owner to press anything.

Reading the row SHALL NOT open a connection through the owner's machine — polling returns only the
last-known health, so watching the dashboard costs the owner nothing. The connect-time verification
SHALL be a single connection to a **platform-owned** host — never a third party — because proving the
tunnel works must not spend the owner's connection on a site they did not choose, and it SHALL appear
in the owner's own relay log like any other connection. Verification SHALL NOT be performed on a
repeating schedule.

A failure observed from ordinary traffic SHALL NOT be reported as the tunnel being broken (one
unreachable target is not a broken tunnel); ordinary traffic MAY only confirm that it works. When the
platform cannot be reached to answer the question, the row SHALL say the state is unknown rather than
report a failure.

The row SHALL also show that owner's own tunnel usage headline (connections carried and data moved).
The per-site breakdown SHALL stay on the owner's machine.

#### Scenario: Relay connects

- **WHEN** an owner's relay connects
- **THEN** the platform SHALL verify the tunnel once against its own host, and the relay row SHALL
  report whether it works

#### Scenario: The row stays current on its own

- **WHEN** the owner is viewing the cockpit and the relay's state or usage changes
- **THEN** the row SHALL reflect the change without the owner pressing anything, and SHALL NOT open a
  connection through their machine to do so

#### Scenario: One unreachable target

- **WHEN** a tunnelled connection to some site fails while the tunnel itself is fine
- **THEN** the relay row SHALL NOT report the tunnel as broken

### Requirement: An action updates the page the user performed it on

A pod action SHALL leave the view it was performed from showing the RESULT of that action, not
the state that preceded it. Server-side success is not the deliverable: a user who clicks
Suspend and watches the badge keep saying "Running" has been told the action failed, and will
click again.

Actions whose controls live on the pod's own page SHALL therefore invalidate that page, not
only the dashboard list — including on the ERROR path, where a stale page is worse still: it
renders a pod that looks untouched beside a message saying something went wrong.

#### Scenario: Suspending from the cockpit is reflected there

- **WHEN** the owner confirms Suspend on the pod's page
- **THEN** that page SHALL show the suspended state without a manual reload

#### Scenario: Clearing a secret is reflected there

- **WHEN** the owner clears a stored secret from the pod's secrets panel
- **THEN** that panel SHALL show the secret as unset, without a manual reload

#### Scenario: Analytics cannot prevent the action

- **WHEN** a lifecycle control is used (suspend, resume, update, add agent, delete) and the
  analytics client is unavailable, blocked, or throws
- **THEN** the action SHALL still be performed — instrumentation SHALL NOT sit between the
  user's click and the work, and a lost metric SHALL never surface as a control that appears
  to do nothing

#### Scenario: A failed action still refreshes the view

- **WHEN** a pod action fails after server state may already have moved
- **THEN** the page SHALL still be invalidated, so the owner is never shown a stale pod
  alongside an error describing it

### Requirement: The cockpit offers no T3 Code control

The cockpit SHALL NOT offer T3 Code (removed 2026-11-26; see `agent-harness-toggle`): no enable/turn-off
row, no T3 status chip on the card or header, no "Managed by T3" agent rows, no enabling takeover and no
T3 Connect wizard. The control-plane T3 code stays dormant; the one backend behaviour still reachable is
the destroy-time cleanup below, which only acts on a pod that was linked before the removal.

#### Scenario: Destroying a T3-linked pod frees its T3 account slot

- **WHEN** a pod connected to the owner's T3 account (or under T3 control) is destroyed
- **THEN** its T3 Connect environment SHALL be unlinked from the relay (freeing the per-account
  environment/tunnel slot) BEFORE the machine is torn down — a best-effort step that RETRIES the
  relay's transient failures and NEVER blocks teardown if it cannot complete. Orphaned env links
  otherwise accumulate and exhaust the account's tunnel quota, which makes new connects be refused.

### Requirement: The dashboard card reflects an expired agent login

A logged-out agent reads as "idle" from its activity signal, so the dashboard pod card MUST NOT show
a signed-out pod as merely idle. When any agent on a running pod reports `loginExpired`, the card
SHALL show a "Sign-in expired" state (a needs-you amber chip, outranking activity) so the owner sees
it from the dashboard grid, not only inside the cockpit.

#### Scenario: A card surfaces an expired login instead of "idle"

- **WHEN** a running pod's agent has `loginExpired: true` while its status signal reads idle
- **THEN** the card SHALL render "Sign-in expired", not "Idle"

### Requirement: An expiring-but-valid login can be reconnected from the Control tab

A login has a hard expiry (`expiresAt`, the refresh token's end) past which no auto-refresh is
possible. While it is STILL VALID but within the expiring-soon window, the dashboard warns "expires in
~Nd — reconnect soon in the Control tab"; the Control tab MUST therefore actually offer a reconnect for
that state, not only once the login has already expired. Because a reconnect is a full re-login that
INTERRUPTS the running session (a refresh token cannot be extended past its hard expiry without signing
in again), the action SHALL be OPTIONAL and SHALL open the full-page reconnect wizard directly — no
separate confirm dialog (owner call, 2026-10-07: it was a redundant extra click). The wizard SHALL state
that reconnecting signs the agent out and interrupts running tasks.

#### Scenario: The dashboard warning has a matching Control-tab action

- **GIVEN** an agent that is signed in and working but whose login hard-expires within the warning window
- **WHEN** the owner opens the pod's Control tab
- **THEN** it SHALL show an optional "Reconnect" for that agent — so the dashboard's "reconnect soon in
  the Control tab" is never a dead end

#### Scenario: Reconnecting an expiring login goes straight to the wizard

- **WHEN** the owner triggers that reconnect
- **THEN** the reconnect wizard SHALL open with no confirm dialog first, and SHALL state that
  reconnecting interrupts running tasks while files stay safe

### Requirement: The Control tab exposes actionable Claude RC recovery

The Claude row SHALL render the shared `rcState` classification rather than deriving bridge health
from `authed` plus a historical session URL. `active` SHALL offer the live session; `recovering` SHALL
show bounded progress; `down` with a valid login SHALL offer **Restore remote control**;
`login-required` SHALL offer **Reconnect Claude**; and `unknown` SHALL say that RC could not be
verified and offer diagnosis rather than claiming success. The restore action SHALL call the same
bounded recovery primitive as doctor, prevent concurrent attempts, and render the observed state after
reclassification rather than assuming command submission succeeded. On a pod image that predates this
classification (`rcState` absent), the row SHALL fall back to today's `authed` + session-URL signal
rather than showing any of these new states.

An authed Claude agent whose login CANNOT drive Remote Control at all (an api-key or setup-token
login — Claude refuses RC on anything short of a full-scope subscription OAuth login) SHALL be
reported via a `rcCapable: false` flag on the pod's per-agent state, independent of `rcState`. The
Control tab SHALL treat this as its own outcome, distinct from and taking precedence over both
`login-required`/expired and `down`: neither **Reconnect** (a full re-login on the same incapable
mode) nor **Restore remote control** (retrying a bridge that can never come up) is the real fix.
Instead it SHALL offer **Sign in to your Claude account**, which switches the pod to a subscription
login and opens the same subscription sign-in flow reconnect uses. Because this restarts the Claude
session, the action SHALL be confirmed first, using the same session-interrupt warning as other
interrupting reconnects. When `rcCapable` is absent (a pod image that predates this flag), the agent
SHALL be treated as capable — unchanged behavior.

#### Scenario: An inference-only login gets the real fix, not a spinning restore

- **GIVEN** Claude is authed on an api-key or setup-token login (`rcCapable: false`)
- **WHEN** the Control tab renders, regardless of the concurrent `rcState` (including `down` or
  `login-required`)
- **THEN** it SHALL show **Sign in to your Claude account** instead of Restore remote control or
  Reconnect, and invoking it SHALL confirm first, then switch the pod to a subscription login and
  open the subscription sign-in flow

#### Scenario: Valid login plus RC-down is actionable

- **GIVEN** Claude reports `rcState: "down"` with a valid login and control is not yielded to T3
- **WHEN** the Control tab renders
- **THEN** it SHALL show **Restore remote control**, and invoking it SHALL show bounded recovery
  progress followed by the reclassified result

#### Scenario: Blocked authentication offers Reconnect

- **GIVEN** current Claude state is `login-required`, including a recognized blocking OAuth retry
  dialog despite a still-present credential file
- **WHEN** the Control tab renders
- **THEN** it SHALL offer **Reconnect Claude**, SHALL NOT offer RC restore, and SHALL NOT remain on
  "Signed in — turning on remote control…"

#### Scenario: Unknown is not an endless transition

- **GIVEN** current CLI evidence cannot establish whether RC is live or down
- **WHEN** the Control tab renders
- **THEN** it SHALL report that RC could not be verified and offer diagnosis without claiming active,
  repeatedly restoring, or showing an unbounded turning-on state

### Requirement: Cockpit and pod-list data is near-realtime, renders immediately, and never gets stuck

The dashboard pod list and the pod cockpit SHALL present live data that is near-realtime, renders
without a jarring empty-then-populate jump, refreshes in the background, and never leaves a surface
stuck on a loading state when a fetch fails or is slow.

#### Scenario: Data is shown immediately, not after a fetch round-trip

- **WHEN** the owner opens a pod's cockpit, or switches to a cockpit tab, they have viewed this session
- **THEN** the surface renders its last-known data immediately from cache rather than a blank/loading
  first paint, and updates in place once fresh data arrives (a genuine cold first load shows a skeleton)

#### Scenario: Displayed data stays near-realtime, never silently stale

- **WHEN** a surface is shown from cache
- **THEN** it refetches in the background right away so what is displayed reflects the current state
  within about a second — it SHALL NOT present cached, minute-old data as if it were current

#### Scenario: A failed or slow fetch never sticks on loading

- **WHEN** a data fetch rejects, times out, or returns a transient empty result
- **THEN** the surface does not hang on a loading placeholder forever — it retries (bounded), keeps
  the last-known data visible rather than clobbering it with an empty result, and surfaces an error
  state only when there is genuinely nothing to show

#### Scenario: Switching tabs does not lose or wrongly reset data

- **WHEN** the owner navigates away from a cockpit tab and back
- **THEN** that tab shows its data immediately (not "Status unavailable" / a fresh loading spinner),
  because the data is cached rather than cold-refetched from scratch on every switch

### Requirement: Loading placeholders are skeletons, not blank space or a bare spinner

While a surface has no data to show yet (a first-ever load with no cache/prefetch), it SHALL present a
skeleton that mirrors the shape of the content, not an empty panel or a lone centered spinner.

#### Scenario: First load shows a skeleton

- **WHEN** a pod card, or a cockpit tab, has no cached or prefetched data yet
- **THEN** it renders a skeleton placeholder matching the content layout, replaced in place when data
  arrives

### Requirement: Agent sign-in and reconnect run as a full-page wizard

When an owner signs a pod's Claude agent in (or reconnects it) from the Control tab, the cockpit SHALL present a **full-page takeover** flow that replaces the normal cockpit tabs (the same pattern as pod update), not a block squeezed inside the agent card. It SHALL follow the set-up page's Connect screen (create-wizard-v1, owner 2026-10-18): "Cancel" on the "← Dashboard" row (right), the pod name, then the shared step title and hint — "Connect your Claude account" (sign-in) or "Reconnect your Claude account" with "About 30 seconds. This signs Claude out and starts a fresh sign-in." plus the session-interrupt warning (reconnect) — and the same `ConnectAgent` steps (open the sign-in page, paste the code, "Connect Claude"; Codex: copy the code with its expiry, open OpenAI). A fresh link or code is offered inside step 1 ("Link expired or not working? Get a new one"). After the code is submitted it SHALL show "Signing in…", and SHALL return to the cockpit automatically once the agent reports authed. The sign-in mechanics (OAuth URL, code submission, reconnect action) are unchanged — only the presentation.

#### Scenario: Signing in takes over the cockpit and returns on success

- **WHEN** the owner starts (or reconnects) Claude sign-in on a running pod
- **THEN** the cockpit SHALL replace its tabs with the full-page sign-in wizard (open-sign-in-page + paste-code + "Signing in…"), and SHALL return to the normal cockpit automatically once the agent is authed

#### Scenario: The wizard omits the removed reassurance copy

- **WHEN** the Claude sign-in wizard renders
- **THEN** it SHALL NOT show a "files/git/settings are untouched" reassurance line or a "safe to close this tab" note

### Requirement: Codex pairing runs as a full-page wizard

Connecting the ChatGPT app to a pod's Codex agent SHALL be presented as a **full-page takeover** wizard (like update), not an inline card block. It SHALL keep the existing Phone/Desktop step-1 pairing instructions (how to reach the pair screen and enter the code, with the QR on a wide viewport + Phone), a **step 2 "Open your session"** that renders the shared "continue this Codex session" guidance (below), and SHALL refer to the **ChatGPT app** (not "Codex app"). It SHALL NOT show a "Remote control needs the pod awake…" footer line.

#### Scenario: Pairing takes over the cockpit and keeps the pairing steps

- **WHEN** the owner opens Codex pairing on a running pod
- **THEN** the cockpit SHALL show the full-page pairing wizard with the Phone/Desktop step-1 pairing instructions intact and step-2 "Open your session" showing the shared continue-session guidance, and no "pod awake" footer

The full-page wizard SHALL await and inspect the owner-confirmation ("I've paired this") action's
result, the same as the inline card panel it wraps. On success it SHALL invalidate/refetch the shared
confirmed-device query and return to the normal cockpit, where the newly confirmed device pill is
visible. On failure it SHALL remain open with the entered device label intact and display the action's
error — it SHALL NOT mimic success (first10 incident: the device was recorded server-side but the
full-page wrapper never closed or refetched, because it did not forward the panel's completion
callback).

#### Scenario: Successful confirmation returns to the cockpit with the device pill

- **WHEN** the owner enters a device label in the full-page wizard and "I've paired this" succeeds
- **THEN** the wizard SHALL close, returning to the normal cockpit, and the Control tab SHALL show
  that label as a confirmed-device pill without a manual page reload

#### Scenario: A failed confirmation stays put

- **WHEN** "I've paired this" returns an error
- **THEN** the wizard SHALL remain open with the entered label unchanged and the error shown, and
  SHALL NOT add or display a confirmed-device pill

### Requirement: One shared "Continue this Codex session" guidance

The guidance for continuing a Codex session in the ChatGPT app SHALL be defined ONCE and rendered verbatim by BOTH the Codex info "(i)" modal and the Codex pairing wizard's "Open your session" step, so the two cannot drift. It SHALL be titled "Continue this Codex session" and cover the **ChatGPT app** on mobile and desktop: on **mobile**, once paired the pod appears automatically under Remote → Projects as a project named "work" with the pod name shown underneath, and the owner taps it; on **desktop**, the pod is added once as a remote project (+ next to Projects → Remote → name it after the pod → pick the pod as Remote host → set Source folder to `work`, replacing the `/home/dev` default → Add project), and thereafter opened from the sidebar. The pod name SHALL be interpolated wherever "[pod name]" appears.

#### Scenario: The info modal and the pairing wizard show identical continue-session copy

- **WHEN** the owner opens the Codex "(i)" info modal OR reaches step 2 of the pairing wizard
- **THEN** both SHALL render the same "Continue this Codex session" mobile + desktop guidance from a single shared source, referring to the ChatGPT app and naming the pod where "[pod name]" appears

### Requirement: The app shell's height follows the real viewport, not a cached one

The dashboard shell SHALL be anchored to the viewport with `position: fixed` at the top (like the
terminal page), NOT a normal-flow box, and scroll a single inner pane. Anchoring matters
independently of the height: a flow box whose height goes stale-tall overflows and scrolls the BODY,
stranding the top above the fold; a shell fixed at `top: 0` keeps the top reachable and leaves the
body with nothing to scroll even while a stale height is being corrected. Its height SHALL be driven
by a measured value that is refreshed when the viewport can have changed — including on `pageshow`
(the back/forward-cache restore), on returning to a backgrounded tab, and on window `focus` /
`visualViewport` changes — with a viewport unit only as the first-paint fallback. Because iOS can
report a stale inner height at the moment such an event fires, the refresh SHALL re-measure after the
layout settles (a following frame and a short delay), not only synchronously.

`dvh` alone is not sufficient: iOS Safari does not reliably recompute it after a bfcache restore, so
the shell keeps the height it had when the browser chrome was in a different state. A shell taller
than the viewport puts the top of the scroller above the fold, so the page cannot be scrolled to its
own heading, and leaves dead space below the last row — reported by the owner 2026-09-07, cured only
by a reload.

The measurement SHALL come from the window's inner height rather than the visual viewport, because
the visual viewport shrinks when the on-screen keyboard opens and would collapse the shell while the
owner is typing.

#### Scenario: Returning to a page left open in the background

- **WHEN** the page is restored after the viewport height has changed
- **THEN** the shell SHALL match the current viewport, so the top of the content is reachable and no
  dead space appears below it

#### Scenario: The on-screen keyboard opens

- **WHEN** a text field is focused and the keyboard covers part of the screen
- **THEN** the shell's height SHALL NOT collapse to the reduced visual viewport

### Requirement: Every dialog and sheet stays above the on-screen keyboard

iOS Safari keeps the layout viewport full-height under the on-screen keyboard, so a `position: fixed`
dialog centred in it (or a sheet docked to its bottom) sits partly under the keyboard while the owner
types. The shared dialog primitives (`components/ui/dialog`, `components/ui/alert-dialog`) SHALL track
`window.visualViewport` while open and expose the visible area to their content (`--vv-top`,
`--vv-bottom`, `--vv-height`), so no screen needs its own wiring: a centred dialog SHALL centre in, and
cap its height to, the visible area and scroll inside; a phone bottom sheet (the repository picker)
SHALL dock its bottom on the keyboard; a full-screen sheet (the "Sign in to Claude" pod-browser viewer)
SHALL fill only the visible area, so its typing box stays on screen. Without a visual viewport the
viewport-unit fallbacks apply. (The terminal's Paste box is already inside the terminal's own
visual-viewport-sized wrapper.)

#### Scenario: Typing in a dialog on a phone

- **WHEN** a dialog or sheet with a text input is open on a phone and the keyboard leaves 400px visible
- **THEN** the dialog's bottom edge SHALL be at or above 400px, with its input and the first item
  below it inside the visible area

### Requirement: An in-flight button keeps its size

A button whose label changes while its action runs ("Clone to ~/work" → "Cloning…") SHALL stay ONE
button that changes its label and is disabled, with no change in width: the shared `Button` takes
`pending` + `pendingLabel` and reserves the wider of the two labels (both share one grid cell, the
inactive one invisible and hidden from assistive tech). A shrinking label used to move a right-aligned
button's left edge mid-press, and iOS Safari left a ghost of the old, wider button beside the new one
(owner, iPhone, 2026-11-22).

#### Scenario: Tapping Clone on the GitHub page

- **WHEN** the owner taps "Clone to ~/work"
- **THEN** exactly one button SHALL show, labelled "Cloning…" and disabled, in the same box the Clone
  button occupied, overlapping nothing

### Requirement: The cockpit tab strip sticks directly below the header

The tab strip SHALL stick flush beneath the mobile header, with a rule separating it from the block
above that is REMOVED once it sticks, and clear space beneath it.

Two things make this easy to get silently wrong, and both were shipped:

- A sticky child measures its offset from the scrollport's CONTENT box, so top padding on the
  scroll container ADDS to every sticky offset inside it. The strip asked for 60px and stuck at
  136px, leaving a band in which the page heading sat half-hidden behind it. Padding intended to
  clear a fixed header therefore MUST NOT live on the scrollport itself.
- `overflow: clip` on an ancestor makes that ancestor the containing block for a sticky descendant,
  so horizontal-overflow guards MUST NOT be placed on an ancestor of a sticky element. The page's
  no-horizontal-scroll guarantee belongs on the scroll container.

#### Scenario: The same page on desktop

- **WHEN** the strip sticks on a viewport with no fixed header
- **THEN** it SHALL keep the page's normal top spacing rather than sitting flush against the edge —
  a mobile-only correction MUST NOT change the desktop resting position

#### Scenario: Scrolling a long cockpit tab on mobile

- **WHEN** the owner scrolls a tab whose content is taller than the viewport
- **THEN** the strip SHALL come to rest immediately below the header, with no band of content
  trapped between them

#### Scenario: The strip is stuck

- **WHEN** the strip is stuck
- **THEN** the rule above it SHALL NOT be drawn, so it does not read as a seam over moving content

### Requirement: Switching a cockpit tab does not re-render the page

Selecting a tab SHALL update `?tab=` in the address bar without performing a navigation. The tab is
client state; the query parameter exists only so a refresh or a shared link opens on the right tab.

A router navigation re-runs the page on the server and rebuilds the whole tree, which tore down and
remounted the preview block — including its iframe — on every tab switch, and could return the
reader to the top of the page. An earlier attempt treated the jumping as a SCROLL problem and had to
be rolled back because it broke desktop; the scroll was a symptom of the re-render, not the cause.

#### Scenario: Switching tabs with the preview open

- **WHEN** the owner switches cockpit tabs
- **THEN** the preview block SHALL NOT be re-created, and the scroll position SHALL be preserved

#### Scenario: Sharing or refreshing a cockpit link

- **WHEN** a cockpit URL carrying `?tab=` is opened or refreshed
- **THEN** it SHALL open on that tab

### Requirement: The relay is presented once, at the account level

The relay is a single owner-level capability shared by all of an owner's pods, and SHALL be
presented in the owner's settings rather than on an individual pod. In particular, relay usage
figures are account-wide totals and MUST NOT be rendered against one pod, where they read as that
pod's traffic.

The owner's settings SHALL carry EVERYTHING the per-pod surface carried — connection state, the
signed-in domains, tunnel health, and traffic. Consolidating a surface must not delete the
information it held: moving the relay to one place while showing less there is a regression wearing
the clothes of a cleanup.

#### Scenario: Viewing a pod's settings

- **WHEN** the owner opens a pod's settings
- **THEN** relay state and usage SHALL NOT appear there

### Requirement: A deleted pod takes its custom domains with it

When a pod is deleted (by its owner or an admin), every custom domain attached to it SHALL be removed:
its edge certificate revoked first, then its row deleted, so no certificate outlives the pod and the
hostname is free to connect to another pod. A cleanup failure SHALL be logged and SHALL NOT block or
undo the pod's deletion.

#### Scenario: Deleting a pod with a custom domain
- **WHEN** the owner deletes a pod that has `app.acme.com` connected
- **THEN** the certificate for `app.acme.com` SHALL be revoked, the domain row SHALL be gone, and
  `app.acme.com` SHALL be addable to another pod

### Requirement: A live custom domain is the pod's address

When a pod has an `active` custom domain, the preview surface SHALL lead with that domain, and SHALL
continue to offer the preview URL as a secondary address — the preview URL works regardless of the
owner's DNS and must remain reachable. A domain that is not yet active MUST NOT be promoted, because
it has no certificate and would present a TLS error rather than a page.

#### Scenario: A pod with a live custom domain

- **WHEN** the owner opens the cockpit
- **THEN** the primary address shown SHALL be the custom domain, with the preview URL still offered

### Requirement: A custom domain keeps the preview public

Adding a custom domain SHALL make the pod's preview public, and the domain wizard SHALL say so before
the owner continues ("Your app becomes public: anyone who opens this address sees it."). While any
custom domain is attached (live or not), the system SHALL refuse to make the preview private, and the
Settings "Preview access" row SHALL disable "Make private" and name the domain that locks it. Removing
the domain SHALL NOT change the preview's visibility. (Owner decision 2026-10-27; it replaces the
2026-09-07 rule that attaching a domain must not change privacy, under which a private pod's domain
showed every visitor a 404.)

#### Scenario: The owner adds a domain to a private pod

- **WHEN** the owner adds `app.acme.com` in the domain wizard
- **THEN** the preview SHALL become public, and "Make private" SHALL be disabled with "Locked while
  app.acme.com is attached."

#### Scenario: A request to make the preview private while a domain is attached

- **WHEN** a request to make the preview private arrives while a domain is attached
- **THEN** it SHALL be refused with "Remove app.acme.com first. A custom domain needs a public preview."

### Requirement: A bare domain and its www name on one pod

A pod has ONE address, but its custom domain MAY be a pair (owner, 2026-10-18): when the owner enters a
bare domain (`acme.com`) or its www name (`www.acme.com`), the wizard SHALL offer the other one ("Also use
www.acme.com — it sends visitors to acme.com"), on by default. The name the owner typed is the main one;
the second is stored with `redirect_to` = the main hostname. Both names get their own DNS records (shown
together) and their own certificate. A bare domain's records SHALL include an AAAA record to the edge's IPv6
(`PODWAY_DOMAIN_ANYCAST_IP6`) besides the A record — Fly will not issue its certificate on the A record
alone — and the DNS check SHALL name a missing AAAA record as the reason; the pair is live when both are. The gateway SHALL answer a request for
the second name with a 308 to `https://<main><path>` and SHALL never serve the pod on it. Removing the main
name removes the second. Connecting Cloudflare writes both names' records. So an owner can move a whole
site (bare + www) to Podway without keeping another host just for the redirect.

#### Scenario: Moving a site off another host
- **WHEN** the owner enters `www.ulpan-ivrit.de` and keeps "Also use ulpan-ivrit.de" on
- **THEN** both names get HTTPS, `www` serves the pod, and `https://ulpan-ivrit.de/path` answers 308 to
  `https://www.ulpan-ivrit.de/path`



### Requirement: Concurrent live-signals reads share ONE fleet sweep
The dashboard's live-signals read MUST be cached server-side per owner AND MUST deduplicate reads
that arrive while a sweep is already running: a caller arriving mid-sweep waits for the running
sweep's result rather than starting its own.

A cache alone does not satisfy this. While a sweep runs the cached value is still stale, so every
poll during it misses and starts another full-fleet sweep — at a 3s poll against a 30s sweep that is
roughly ten concurrent sweeps doing identical work. That stampede, not the absence of a cache, is
the stall.

#### Scenario: Polls arriving while a sweep is in flight
- **WHEN** several live-signals requests for the same owner arrive while a sweep is running
- **THEN** the provider is probed once for the whole group, and every caller is served that result

#### Scenario: A failed sweep does not wedge the owner
- **WHEN** an in-flight sweep throws
- **THEN** the in-flight entry is cleared, and the next request starts a fresh sweep

### Requirement: One slow pod does not delay the others
Health probes MUST run through a worker pool with a fixed lane count, not a batched barrier. A slow
or unreachable pod MUST delay only its own lane.

#### Scenario: A stalled pod among healthy ones
- **WHEN** one pod's probe takes far longer than the rest
- **THEN** the other pods' signals are gathered at their own pace, and the slow pod does not hold back
  pods that would otherwise have completed

### Requirement: A probe serving a user-facing request fails fast
When a health probe is made in service of a dashboard request, it MUST use a short timeout (on the
order of seconds) and report an unknown status on expiry. The longer socket timeout MUST remain for
control-plane operations where no human is waiting.

#### Scenario: The instance API is unresponsive during a fleet update
- **WHEN** the provider does not answer within the user-facing budget
- **THEN** that pod reports unknown and the response returns, instead of the request being held open

### Requirement: A pod that is mid-update is not probed
When a pod's row already records that an update is in flight, live signals MUST take that from the
row and MUST NOT probe the pod.

#### Scenario: Signals during a fleet update
- **WHEN** a pod has an update in flight
- **THEN** its signals reflect the recorded state, and no probe is issued to the instance being
  recreated

### Requirement: A repeatedly unreachable pod stops costing a full timeout
After a bounded number of consecutive probe failures for the same pod, live signals MUST report that
pod as unknown and back off from probing it, retrying on a slower schedule.

#### Scenario: An agent that never answers
- **WHEN** a pod's probe has failed consecutively past the threshold
- **THEN** subsequent polls report it unknown without paying the timeout each time

#### Scenario: An unreachable pod is never reported healthy
- **WHEN** a pod is being served from the breaker or from cache after failures
- **THEN** it is reported as unknown, never as its last known-good value

### Requirement: Pages that list pods never wait on one slow pod

A page that lists the owner's pods (dashboard, billing) SHALL wait at most 800 ms for the
reconciles of pods in transition before it renders; slower reconciles SHALL finish in the
background and appear on the page's next refresh. Rationale: a frozen guest makes the VM state
call take ~4 s, and every dashboard and billing load sat on skeletons for it (2026-09-29).

#### Scenario: A frozen pod is waking
- **GIVEN** one of the owner's pods is "waking" and its VM state call takes 3 s
- **WHEN** the owner opens the dashboard
- **THEN** the pod list SHALL render within about 1 s

### Requirement: A pod rename persists when the owner leaves the cockpit

When the owner confirms a new pod name, the dashboard SHALL send an owner-scoped save request that can complete even if the owner immediately navigates away or reloads. The new name SHALL be durable in the pod record and appear in the dashboard and the owner's fleet roster. If the save fails while the cockpit remains open, it SHALL restore the prior name and show the error.

#### Scenario: Leave immediately after renaming

- **WHEN** the owner enters a new pod name and immediately navigates to the pod list before the save responds
- **THEN** the save completes and the new name appears on the pod card after the list reloads

### Requirement: Idle pods can update themselves at night

"Update idle pods automatically at night" SHALL be ON for every account unless its owner switches it off
(`user.night_update_off`; default false, owner 2026-10-15). When on, the platform SHALL run the
existing idle bulk update for that account once a night between 03:00 and 05:00 in the owner's
timezone, with the same eligibility rules (behind, running, idle, not T3, per-pod auto-update not off).
It SHALL send the owner one summary email, greeting them by first name, with ONE plain sentence per reason and pod names in bold: what was updated; which were busy (retried tonight); which had a job running, naming the job (held — retried tonight); which are driven by T3 Code or not running (skipped); and which have auto-update off (theirs to update — never promised a retry). It SHALL send NO email unless a pod was updated or a busy pod will be retried, so pods that are never touched do not mail the same lines every night. The owner's timezone is the browser's (`user.night_update_tz`): the dashboard reports it once a session and it is stored while none is known; switching the setting also stores it. Until a timezone is known the window is 03:00–05:00 UTC. Settings → Updates SHALL also offer a timezone
picker (the browser's list of IANA zones, the stored zone preselected, or the browser's when none is stored);
a pick is stored in the same column (QA F23). A pod set to auto-update "off" is still skipped. Cloud only.
"Once a night" SHALL be durable: before the run the platform records the owner's local date in `user.night_update_ran_on` with a conditional write that only one gateway can win, and an owner whose recorded date is tonight is not run again, so a gateway deploy or restart inside the window (or two machines overlapping during a rolling deploy) never repeats the update or re-sends the summary (2026-11-15: a deploy at 12:52 UTC sent one owner the email twice).

One night SHALL update at most 10 pods per box (`PODWAY_NIGHT_UPDATE_MAX_PER_BOX`), image updates and bundle
switches together, counted per owner's local date over all owners. A pod over the cap SHALL NOT be marked
queued and SHALL get no event; it is still behind, so the next night takes it. No update SHALL START after
the owner's window ends (05:00 local): a pod whose turn has not come loses its queued mark, with no event;
an update already running is finished. Owners are read one after another and passes never overlap. The
summary email SHALL be sent when the owner's batch has ended and SHALL name as updated only pods that
really updated; eligible pods that did not update are "still waiting for the update", never busy or failed,
and an owner whose pods only wait gets no email. The owner's own bulk or single Update is neither counted
nor capped. `PODWAY_NIGHT_UPDATE_ONLY` (pod ids, comma-separated) limits the run to those pods, to try it on
one pod; the update-when-idle and update-when-ready sweeps are then off.

#### Scenario: More pods are due than one night may update

- **WHEN** 12 eligible pods on one box are due in one night and the cap is 10
- **THEN** 10 are updated, the other 2 show no queued or failed state, and the next night updates them

#### Scenario: The owner's window ends while pods wait

- **WHEN** it is 05:00 for the owner and some of their pods have not started
- **THEN** those pods are not updated, lose their queued mark, and are tried again the next night

#### Scenario: A gateway restart inside the night window

- **WHEN** the night run already ran for an owner tonight and the gateway restarts before 05:00 local
- **THEN** the next sweep SHALL NOT run that owner again or send a second summary email

#### Scenario: A pod is busy at night

- **WHEN** the night run finds a pod whose agent is busy
- **THEN** it SHALL skip that pod and list it as "busy" in the summary

#### Scenario: Setting off

- **WHEN** the account setting is off
- **THEN** no pod of that account is updated without a click

### Requirement: A failed automatic update is retried quietly; the owner is told only when Podway cannot fix it

An AUTOMATIC update — the night run, the update-when-idle and update-when-ready sweeps, and the night
bundle auto-apply — that fails SHALL record a quiet `update_deferred` pod event (meta: raw `error` for logs,
plain `message`, `attempt`, `touched`; `kind: "bundle"` for a bundle) and SHALL NOT record `update_failed`,
so it never raises a cockpit banner or failure line. An image update is "touched" once the provider reported
its first stage (stopping); a failure before that left the pod running its old version. An untouched failure
SHALL be retried ONCE more in the same run, after the batch (default 10 minutes later), and only when the pod
is still eligible (idle, not held); later nights retry it naturally, because the pod is still behind. The
pod is restarted after a failure only when the update touched it. (2026-11-30 01:12–01:24 UTC: 14 night
updates died on `incus GET … timed out` on an overloaded box before any pod stopped, and each raised a
critical "A pod update failed" banner with no action.)

The owner SHALL get ONE email (an `update_attention` event records it; at most one per pod and issue per
24 h) only when: automatic updates of a pod failed on 3 separate nights (failures within 12 h count as one
night) with no `updated` since (`update-keeps-failing`; says the pod still runs the old version when the
failures left it untouched; action: open the pod and click Update), or any failed update (automatic or the
owner's) left the pod off because the restart after it failed (`update-left-pod-off`; action: restart it
from Settings). Self-host without a mail sender records the event only.

A failed restart is NOT proof the pod is off: a busy box often brings it up minutes later, and a timed-out
update may roll back or finish on its own. The control plane SHALL look again 10 min later and send
`update-left-pod-off` only when the provider reports the pod not running or its agent unreachable; when it
cannot ask the provider it sends nothing. Two failure paths racing for the same pod SHALL send at most one
email (an in-flight guard around the 24 h check). (2026-12-01: 12 owners, customers included, were told
"did not start again" while every one of those pods was running; one pod got two emails in the same second.)

An update the OWNER started that fails records `update_failed` with the same meta. The cockpit SHALL show
only plain words for it (`meta.message`; never the raw provider error), SHALL NOT show its banner once a
later `updated` event exists, and the cockpit's failure line SHALL ignore a dismissed `update_failed` and
one followed by any later update or resize event.

#### Scenario: The box is overloaded during the night run

- **WHEN** a pod's automatic update fails before the pod was stopped
- **THEN** the pod keeps running its old version, an `update_deferred` event is recorded, no banner shows,
  and the update is tried once more after the batch

#### Scenario: Three failed nights

- **WHEN** a pod's automatic update has failed on 3 nights with no success between
- **THEN** the owner gets one email that the pod still runs the old version, with one action (Update)

#### Scenario: A failed update leaves the pod off

- **WHEN** an update fails after it stopped the pod, the restart after it fails, and 10 min later the
  provider still reports the pod not running (or its agent unreachable)
- **THEN** the owner gets one email to restart the pod from Settings

#### Scenario: The restart failed but the pod came up

- **WHEN** the restart after a failed update throws (`guest agent not ready after start`, a timed-out
  update that rolled back) and the re-check finds the pod running with its agent reachable
- **THEN** no email is sent

### Requirement: A running job holds automatic updates

A pod that reports an active **update hold** (`updateHolds` in its live signals: a `podway hold`, or a
scheduled background job that is running) SHALL NOT be updated by the bulk idle update, the night run,
or the update-when-ready sweep, however idle its agent is; a hold whose `until` has passed does not count,
and a pod on an image that reports no holds is judged as before. The night email SHALL list a held pod
with the hold's reason ("had a job running (…)") and retry it the next night. The owner's manual Update
SHALL still work on a held pod, but its confirm SHALL warn with the job's reason and how long it has held
("A job is running: <reason>, held 1h40m. Updating restarts the pod and stops it.") in place of the
generic interrupt warning. (afisha crawler, 2026-10-28: its nightly crawl was killed by update restarts
while the agent sat idle.) Edition parity: the field is optional; self-host passes it through when the
pod reports it and has no night run.

#### Scenario: An idle pod with a running job at night
- **WHEN** the night run finds a behind pod whose agent is idle past the dwell but which reports an active hold
- **THEN** it SHALL NOT update the pod, and the email SHALL name the pod and the hold's reason

#### Scenario: An expired hold
- **WHEN** the pod's only hold has an `until` in the past
- **THEN** the pod SHALL be eligible exactly as if it had no hold

#### Scenario: The owner updates a held pod by hand
- **WHEN** the owner clicks Update on a pod with an active hold
- **THEN** the confirm SHALL name the running job and how long it has held, and confirming SHALL update the pod

### Requirement: A busy pod's agent is asked to get ready, and updates at its own safe point

**Off by default (owner, 2026-10-20):** this path runs only when `PODWAY_UPDATE_WHEN_READY=1` on the
gateway. The afisha crawler's agent said "ready" while a nightly crawl ran inside its own service, and the
update killed the crawl two nights running; with the path off, a busy pod is skipped at night, as before.

When the night run cannot update a behind pod because its agent is busy (auto-update on, running, not
driven by T3), the platform SHALL type ONE request into that agent — once per target image, recorded as
an `update_requested` pod event — that SHALL say the update erases everything outside the home folder
(naming /tmp), and ask it, at its next safe point, to move every file it still needs into ~ and commit open
work, write its handoff note, and only then create `~/.podway/update-ready` (plain `touch`, so a pod on any image can answer), and to wait if its
owner is talking with it. A sweep every 15 minutes, all day, SHALL update a pod whose ready file is newer
than the request (event `update_when_ready`). The night email SHALL say the busy pods' agents were asked,
and list pods updated since the last email because their agent was ready. A pod never asked is never
updated by a stray ready file. (Owner, 2026-10-18: always-busy pods never went idle at night, so they
never updated. The first request text did not mention /tmp, and the afisha crawler's agent lost its
uncommitted work there in the update, 2026-10-19.)

#### Scenario: An always-busy pod
- **WHEN** the night run skips a busy pod that is behind
- **THEN** its agent SHALL get the request once, and the pod SHALL update within 15 minutes of the agent
  creating the ready file

#### Scenario: A ready file older than the request
- **WHEN** the ready file predates the request (e.g. left from an earlier update)
- **THEN** the pod SHALL NOT be updated

### Requirement: Google Ads measures sign-ups on cloud

On cloud, every page SHALL load the Google Ads tag (`AW-18501280601`) through the existing Google tag, with
Google's advertising storage, like analytics storage, denied until the cookie Accept (owner, 2026-11-23); before
Accept the tag sends only cookieless Consent Mode signals. The dashboard SHALL send sign-up measurement only for
the session that created the account (session started within 60 s of the account, at most 24 h ago) —
never for a returning sign-in — with GA `method` from the account's provider (`github` / `google` /
`email`). Because the post-sign-up landing is a full page load on which the Google tag loads AFTER the
page's effects, the dashboard SHALL wait for the tag before sending, and SHALL mark each event sent (per
account, per browser) only once it was actually sent: the Google Ads sign-up conversion as soon as the tag
is up (cookieless until Accept), and GA `sign_up` only once analytics consent is granted (retried on Accept and on later loads within
the 24 h). The cookie policy SHALL say this. A successful "Create my pod" SHALL send one `pod_created`
event (with the environment), likewise only with analytics consent, so the GA digest can count created
pods next to sign-ups (2026-10-19). No GA event is sent without analytics consent.
Self-host loads no Google tag.

#### Scenario: A new account's first dashboard page

- **WHEN** a visitor who accepted analytics finishes sign-up and lands on the dashboard
- **THEN** exactly one `sign_up` (with `method`) is sent once the Google tag has loaded, and not again on later pages

#### Scenario: No consent, or a returning sign-in

- **WHEN** the visitor has not accepted analytics, or signs in to an account they created earlier
- **THEN** no `sign_up` is sent (a not-yet-consented sign-up stays queued until they accept)

### Requirement: The set-up screens show one step at a time under the step bar

After "Create my pod", the cockpit SHALL show the set-up as wizard screens (create-wizard-v1, owner
2026-10-18): the step bar on top (Name it · Build · Connect · Start · Ready), "Delete pod" on the
"← Dashboard" row (right; see "Set-up offers another AI account instead of deleting the pod"), no status chip and no "active …" line in the header, and ONLY the
current step — its title, a one-line hint with the time, and its content: "Build your pod" (build
progress), "Connect your Claude account" (Codex: "Connect your ChatGPT account"; the Connect steps), and
"Open it in the Claude app" (Codex: "Start Codex"; turning on Remote Control). Completed steps are shown
only in the step bar, never as content. When the pod is ready, the page gives way to the ready cockpit,
whose agent card holds "Open in Claude".

#### Scenario: Connecting after the build
- **WHEN** the pod is built and waits for the sign-in
- **THEN** the page shows the step bar and only "Connect Claude" with its steps — not the
  finished build step

### Requirement: Opening Connect asks the pod to start the login

A pod runs no login until asked, so the set-up page's Connect step and the sign-in wizard SHALL call
`connectAgent` as soon as they open, and show the link from its answer. `connectAgent` SHALL start a login only for
an agent the pod reports as `connected: false` with no login running; for any other pod it does nothing, so an older
pod's login is never restarted. Meanwhile the step SHALL show "Getting your sign-in link…" with the seconds. The 30 s
paste timer SHALL start only when a code is sent, and a code for a login that has ended SHALL read as expired at once.
When the pod ended the login, the step SHALL offer "Get a new link" and never the dead one; the stored link SHALL be
cleared. The dashboard card and the admin page SHALL show such a pod as "not connected".

#### Scenario: Sign in from the cockpit

- **WHEN** the owner presses "Sign in to Claude" on a pod whose Claude is not connected
- **THEN** the pod SHALL be asked at once, not after the wizard's 8 s stall retry, and the link SHALL appear

#### Scenario: The owner comes back to an old Connect step

- **WHEN** the pod stopped the login while the page was open
- **THEN** the page SHALL say it expired and offer "Get a new link"

### Requirement: Connecting Claude is one component with two steps in place

Every Claude sign-in SHALL render one component (`ConnectAgent`): the set-up page, the sign-in / reconnect
wizard (agent-card Reconnect, Sign in again, expired or needs-login). It renders its
own title. Step 1: eyebrow "Step 1 of 2" on set-up (none on a reconnect), title "Connect Claude" (reconnect:
"Sign in to Claude again"), "Ask in plain words, and Claude does the work on your pod. You need a Claude Pro or Max
plan." (owner, 2026-12-29; reconnect: "Uses your Claude Pro or Max plan.") with
"Pro or Max" linking to Claude's plans, ONE primary "Sign in with Claude ↗" that opens the sign-in link in a new
tab, three short lines ("Sign in and tap Authorize", "Copy the code Claude shows", "Come back to this tab and paste it"), and
"Other ways to connect: Claude Team / Enterprise". Once the link was opened (remembered per pod/link for the
browser session, so a reload resumes), the same place SHALL switch to step 2, moving focus to its title: "Paste
the code from Claude", "Claude shows the code after you tap Authorize. Copy it, then paste it here.", ONE primary "Paste code" that reads the clipboard inside
the click, trims it, fills the box and submits at once, then "or type it" and the code field (Enter, or a small
"Connect" once text is present), and "No code yet? Open Claude again ↗". When the clipboard can't be read
(denied, empty, in-app browser) it SHALL say "Couldn't read the clipboard. Type or long-press to paste the code
below." (aria-live) and focus the field; without the clipboard API the Paste button is hidden. Each Paste
press SHALL send `agent_signin_paste_clicked` with `ok` and `reason`. After the code is sent the step shows
"Code sent. Connecting Claude…"; when the sign-in lands, set-up shows "✓ Claude connected". Wrong-code
handling SHALL work as before (a new link returns to step 1 with "That code didn't work"). The Codex variant
shows (1) copy the code, (2) open OpenAI's device page, (3) the page continues by itself.

#### Scenario: Opening the link
- **WHEN** the owner taps "Sign in with Claude"
- **THEN** the step switches in place to "Paste your code" with focus on its title

#### Scenario: Pasting the code
- **WHEN** the owner copied the code on claude.ai and taps "Paste code"
- **THEN** the trimmed code reaches the pod without another press

#### Scenario: The clipboard is blocked
- **WHEN** reading the clipboard fails
- **THEN** the error shows and focus moves to the code field

#### Scenario: The paste is clearly not a code
- **WHEN** the owner pastes or types fewer than 10 characters into the Claude code box (a real code is about
  90; Senkat sent 3, 2026-11-10)
- **THEN** the box SHALL NOT send it and SHALL say "That isn't the code. Copy the whole code Claude shows, then
  paste it here."

#### Scenario: Reconnect uses the same steps
- **WHEN** the owner reconnects a pod's Claude
- **THEN** the same two steps show, titled "Sign in to Claude again", with no step count

### Requirement: Team and Enterprise help opens from the sign-in step

The Connect steps SHALL end with "Other ways to connect: Claude Team / Enterprise" (no Codex — see the
next requirement). "Claude Team / Enterprise" SHALL
open a window titled "Team or Enterprise account?" that says Remote Control is off on those plans until an
Owner turns it on, and lists: (1) an Owner opens Claude Code admin settings (a button to
claude.ai/admin-settings/claude-code), (2) they switch on Remote Control, (3) come back and sign in, or, if
already signed in, click Restore on the Claude card. It SHALL offer "Copy link" for a non-Owner to send,
say a personal Claude Pro or Max account works right away, and link Anthropic's Remote Control guide.

#### Scenario: A Team user opens the help
- **WHEN** the owner clicks "Claude Team / Enterprise"
- **THEN** the window shows the three steps, the admin-settings button, and "Copy link"

### Requirement: An app pod opens on its running app; Claude is optional

On cloud, a pod from a `kind: app` environment SHALL have no Connect step (owner, 2026-11-10: users who
came for an app left at the agent sign-in). Its step bar SHALL read Name it → Build → Ready; it SHALL stay
on Build until the pod runs and then open the cockpit, not the set-up screens. While Claude was never
signed in, the cockpit SHALL lead with its first screens (owner, 2026-12-29; see
the scenario below), whose optional AI admin card's "Connect Claude…" opens the same 2-step Claude connect every
sign-in uses. The Claude agent card SHALL read "Not connected · Optional"
with a neutral dot, never a warning, and the header SHALL show no agent-activity chip next to the pod name. A login that existed and was lost keeps the normal reconnect state.
No copy on this page SHALL say Claude provides the backups, checks or weekly safe updates: they run without it.
A "start from scratch" pod and self-host keep the Connect step.

#### Scenario: A new owner creates a listmonk pod
- **WHEN** the pod finishes building on cloud and Claude is not signed in
- **THEN** the cockpit shows "Your listmonk is ready", "Open listmonk ↗" and the optional AI admin card, with no Connect step

#### Scenario: A scratch pod
- **WHEN** a new owner creates a pod from "Start from scratch"
- **THEN** the set-up screens show the Claude Connect step as before

#### Scenario: The app generated its admin sign-in
- **WHEN** the env marks a `generate: true` secret as the app's first sign-in (`signIn: { user: admin }`,
  or `signIn: {}` for a password or token alone)
- **THEN** step 2 "Sign in as <user>" SHALL show "Sign in as **<user>**" (or "Sign in with this
  password/token") with a masked value and "Reveal" + "Copy" buttons, which call the Secrets tab's own
  owner-gated reveal action (each fetch audited as `secret_revealed`; the value is kept in memory only).
  An app with no generated sign-in shows step 2 "Create your admin account".

#### Scenario: An older app pod has no stored sign-in secret
- **WHEN** the env declares the generated sign-in but THIS pod has no value stored for that secret (it was
  created before the app generated it)
- **THEN** the landing SHALL NOT show the sign-in line (its Reveal could only fail) and step 2 reads "Create
  your admin account". The page reads only whether the secret is set, never its value

#### Scenario: The first screens of a new app pod: one screen, one job (owner, 2026-12-29)
- **WHEN** the owner opens an app pod's cockpit and Claude was never signed in
- **THEN** it SHALL show one of three screens:
  1. **Wait** (the env's set-up still runs, or nothing listens on the app port): "Setting up <app>" ("<app> is
     starting" after the pod's first 10 minutes), a spinner, "You don't need to do anything." and the set-up's own
     progress line in plain words. No Open button, no sign-in, nothing to tick.
  2. **Open** (the app answers, never opened): "<app> is ready", the generated sign-in (an eye button inside the password field, Copy) or "Open it and
     create your admin account.", and one button "Open <app>".
  3. **Use** (opened once on any device, the `app_opened` pod event): "<app> is running", the same sign-in and
     button, the app's first in-app action (`lib/host-pages.ts` `firstStep`) if it has one, then the rest below.
- **AND** in the pod's first 10 minutes, on screens 1 and 2 the tabs SHALL be hidden behind a quiet "Pod settings"
  button (a `?tab=` link shows them at once), and no welcome tour covers these screens.
- **AND** on screen 3, for an app with AI admin jobs (`lib/app-jobs.ts`:
  listmonk, Uptime Kuma, Ghost, Paperless-ngx, Actual Budget, Glance, changedetection.io, OpenClaw), a card
  "Your AI admin, for the jobs that take an evening" (owner picked variant A, 2026-12-06) SHALL list three
  quoted jobs, each with "You give it: …" (never a file upload: "paste it, or a share link"), then
  "Connect Claude…" and, when the pod can run Codex, "Connect ChatGPT…" (the same connect flows), the line
  "Needs your own paid plan: Claude Pro or Max, or ChatGPT Plus, Pro or Business." (Claude only without
  Codex), "Your <app> works the same without it." and the app's own note if any (OpenClaw: its replies
  still use its model key). Once Claude or Codex is signed in the card SHALL read "Your AI admin is
  connected" with the jobs as copyable prompts and no Connect buttons. An app with no jobs shows no card.
  Analytics: `app_ai_card_view {app, signed_in}`, `app_ai_connect_click {app, agent}`. Last, a quiet strip
  "Already running for you": the 5-minute app check with restart + email (only while Watch app is on),
  nightly encrypted off-site backups (7 daily + 4 weekly), safe weekly updates with a restore point and
  rollback (only while Automatic app updates is on).

#### Scenario: The app starts to answer while the owner waits
- **WHEN** the waiting screen is open and the app answers (`getPodAppListening`, polled every 4 s while waiting, 10 s
  after) and its set-up is done
- **THEN** the page SHALL move to the next screen without a reload. A set-up that did not finish SHALL say so, with no
  spinner. The screen SHALL NOT show dev-server advice.

### Requirement: The dashboard card of an app pod opens its app

On cloud, the dashboard card of a `kind: app` pod whose Claude was never signed in SHALL NOT read as
onboarding (owner, 2026-11-17): no "Setup" chip, no "Last step: connect your Claude account." ribbon and no
"Finish setup"/"Cancel". Once its app answers on :3000 it SHALL show the normal running state (the
lifecycle "Running" badge), one quiet line "Claude · optional, not connected", and the preview button
labelled "Open <app> ↗" (primary when there is no Claude session to open, otherwise outline). While the app
has not come up yet the chip SHALL read "Setting up" and the card keeps "Finish setup"/"Cancel". A critical
issue or a requested secret still shows its ribbon. Agent-first pods (start from scratch, a BYO project)
and self-host keep the onboarding card.

The onboarding card's "Cancel" SHALL ask first (the canonical `useConfirm`): "Delete this pod?" / "Its app
and data are removed." with a destructive "Delete pod" and "Keep it".

#### Scenario: A listmonk pod without Claude on the dashboard
- **WHEN** the owner opens the dashboard and their listmonk pod runs with Claude not connected
- **THEN** its card shows "Running", "Claude · optional, not connected" and "Open listmonk ↗", not "Finish setup"

#### Scenario: Cancel on a pod in setup
- **WHEN** the owner taps "Cancel" on a card in setup
- **THEN** a confirm asks "Delete this pod?"; "Keep it" keeps the pod and "Delete pod" deletes it

### Requirement: Set-up offers Claude only; Codex is added later

On cloud, sign-up and set-up SHALL offer Claude only (owner, 2026-11-10: the Codex device code lost 2 of 3
new users who picked it). The create wizard SHALL show no agent picker when only one agent is offered and
say "Your pod runs Claude Code. You can add Codex later from your pod's page."; the Claude Connect step
SHALL offer no switch to Codex; the set-up delete confirm SHALL offer no "Use Codex instead". Codex SHALL
be added only from the cockpit's agent cards ("Enable Codex…"), after the pod exists. Existing Codex-primary
pods keep their Codex Connect steps. Self-host keeps its full agent choice at create (its provider cannot
add an agent later, so dropping Codex there would remove it entirely).

The top-right set-up action SHALL read "Delete pod" (muted, destructive on hover). Its confirm (the
canonical `useConfirm`) SHALL read "Delete this pod?" / "It removes the pod and everything on it." with a
destructive "Delete" and "Cancel".

#### Scenario: A new owner creates a first pod
- **WHEN** a new owner opens the create wizard and then the Connect step on cloud
- **THEN** no Codex choice is shown anywhere in set-up, and Claude's Connect steps are the only way on

#### Scenario: Adding Codex later
- **WHEN** the owner clicks "Enable Codex…" on the pod's agent cards
- **THEN** Codex is added and its sign-in starts, as before

#### Scenario: Deleting from set-up
- **WHEN** the owner clicks "Delete pod" then "Delete"
- **THEN** the pod is deleted and the owner returns to the dashboard; Cancel or Escape keeps it

### Requirement: Custom-domain record Names are relative to the real DNS zone

The domain wizard SHALL show each DNS record's Name relative to the zone the owner manages at their DNS
provider. The zone SHALL be found from DNS (the first name, walking up from the hostname, that has NS
records), not guessed from the last two labels, so multi-label endings such as `co.il` and `co.uk` work.
When DNS gives no answer, the last two labels are the fallback.

#### Scenario: A co.il subdomain
- **WHEN** the owner adds `crm.ogo.co.il`, whose zone is `ogo.co.il`
- **THEN** the CNAME Name reads `crm` and the TXT Name reads `_podway-challenge.crm`

### Requirement: The domain wizard shows progress per record and per step

While a custom domain is not live, the wizard SHALL re-check its records every 15 seconds and show:
three steps (address record, ownership, HTTPS certificate), a Found / Not found status on each record,
where a misplaced TXT record was found when the owner typed a wrong Name, and when the last check ran.
When both records are found, the wizard SHALL confirm the domain at once, so the HTTPS step starts
without waiting for the background poller. There is no manual re-check button.

A `pending` domain (new, records not visible yet) SHALL read as waiting, never red: the wizard shows a
spinner line "Waiting for DNS… This usually takes a few minutes. We check again automatically." and its
missing records/steps read "Not found yet" in neutral; the Settings row shows a neutral "Waiting for DNS"
tag. Only an `error` domain shows red: the wizard shows its error (the reason and the fix) in a red box and
"Not found" on the missing records, and the row shows "Needs attention" with that error. Above the record
cards the wizard SHALL say why these record types: a subdomain (`pod.example.com`) needs a CNAME named
`pod`, not an A record; a root domain needs A (and AAAA) records named `@` and can't use a CNAME.

The button that removes a domain SHALL read "Cancel setup" before the domain is live and "Disconnect
domain" after, and SHALL ask to confirm, saying that the records stay at the owner's DNS provider.

#### Scenario: A TXT record at the wrong name
- **WHEN** the owner's TXT challenge is at `_podway-challenge.crm.ogo.ogo.co.il`
- **THEN** the TXT record shows "Not found" and names the place it was found, with the right Name

#### Scenario: A domain added a minute ago
- **WHEN** the owner adds `pod.example.com` and has not created the records yet
- **THEN** the wizard shows "Waiting for DNS…" and "Not found yet", with nothing red

### Requirement: The night run also applies the current app bundle (fast-ship-loop, off until configured)

When `PODWAY_BUNDLE_BASE_URL` AND `PODWAY_BUNDLE_AUTO_APPLY=1` are set on the gateway (the base URL alone
says where pods fetch bundles; auto-apply is its own switch, off by default — 2026-11-03) and a bundle is
current, the night auto-update SHALL,
after its image step, apply the current app bundle to the owner's pods whose IMAGE is current and whose
bundle is behind (`bundleBehind`, below; an image older than the bundle's `requiresImageMin` is left to
the image update).

`bundleBehind` is ONE rule for every bundle path — the night run, the image update's follow-on bundle,
the cockpit Quick update offer and click, the bulk update, and the admin test route. A pod is behind a
bundle ONLY when the bundle's VERSION is higher than the newest code the pod runs: the higher of its
image's version and the version of the bundle it reports, compared as numbers (0.8.99 < 0.8.100). Bundle
ids only say "different": an image carries its own newer baked bundle, so on 2026-11-18 an id-only rule
put current bundle 0.8.116 onto 34 pods on images 0.8.122/0.8.123 — a downgrade. Any version that is
unknown (the bundle's, the pod image's, or the pod's reported bundle's) means NOT behind: no apply. No
path SHALL apply an older bundle over newer code; the admin test route refuses (409) a named bundle that
is not newer than the pod's code. It SHALL use exactly the image auto-update's
eligibility (running, auto-update on, no T3, no update hold, idle for the dwell, not busy) and its
concurrency. A pod behind the pinned image SHALL get only the image update. Pods it applied to count as
updated in the night summary. Without both settings the night run is unchanged.

Every bundle update (the night run, the owner's Update click, the admin test route) SHALL take one per-pod
guard first: a pod that is already updating, by image or by bundle, is skipped by the night run and the
Update click is refused with "This pod is already updating." So a pod is never switched twice at once.

#### Scenario: Two updates of one pod overlap
- **WHEN** a night sweep is switching a pod and a second sweep, or the owner's Update click, reaches it
- **THEN** the second one does not switch it: the sweep skips it and the click shows "This pod is already updating."

#### Scenario: An idle pod on the current image
- **WHEN** a new bundle is current and an idle pod with auto-update on runs the current image
- **THEN** the night run switches it to the bundle and stores the bundle it now runs

#### Scenario: An older current bundle and a newer image
- **WHEN** the current bundle is 0.8.116 and a pod runs image 0.8.123 (with its own baked bundle, or with
  bundle 0.8.116 already applied)
- **THEN** the pod is not behind: the night run applies nothing and the cockpit offers no Quick update

#### Scenario: A newer current bundle
- **WHEN** the current bundle is 0.8.125 and a pod runs image 0.8.123
- **THEN** the pod is behind and the night run (or a Quick update) applies 0.8.125

#### Scenario: A version that cannot be read
- **WHEN** the pod's image or reported bundle is not recorded, or a version is missing
- **THEN** the pod is not behind and nothing is applied

#### Scenario: A held or auto-update-off pod
- **WHEN** a pod's updates are on hold, or its auto-update is off
- **THEN** the night run does not apply the bundle to it

### Requirement: One Update button for quick and full updates (owner-approved UI, 2026-11-02)

The cockpit Software row SHALL keep ONE Update button and its existing text ("Update available ·
<from> → <to> — <summary>"); bundle and image releases share one version number. When the pod's image
is current and only its app bundle is behind (and the image meets the bundle's `requiresImageMin`), the
update is QUICK; otherwise it is FULL. The update dialog SHALL show one extra row under "Updates to":
`Type` → "Quick · about 1–2 minutes" (success tint) or "Full restart · about 1 minute" (warning tint). Its
footer note SHALL be: a running job's hold warning when one is active; else for a quick update the
success-tinted "Your apps keep running. Claude and Codex restart and resume where they left off."; else
the session-interrupt warning. The confirm button reads "Update". The click SHALL pick the path
server-side from the same rule (`updatePodImage` → `startPodBundleUpdate` or `startPodImageUpdate`); a
quick update reports progress and failure through the same `updatingSince` / `updated` / `update_failed`
contract as an image update. A finished image update clears the pod's recorded bundle (the new image runs
its own). Quick updates are offered only when the gateway serves bundles (`PODWAY_BUNDLE_BASE_URL`) and
never on self-host. A quick update's "What changes" list SHALL show every shipped bundle (current or
superseded, never a candidate or retired one) newer than what the pod runs, up to the target, newest
first; each line of a multi-line list SHALL say "Quick" or "Image". The pod card SHALL show the same
"Update available" tag for a quick update as for an image update. The `<from>` and `<to>` versions (and the
bulk modal's "Updates to" version) SHALL name the NEWER of the image's version and the bundle's
(`releaseVersion`): a bundle older than the image under it never names the release, and a full update's
target counts the current bundle only when it is newer than the target image.

#### Scenario: A bundle-only update
- **WHEN** the pod runs the current image and an older bundle
- **THEN** the row offers one Update; its dialog says "Quick · about 1–2 minutes" and the calm note, and the
  click switches the bundle in place

#### Scenario: A pod several bundles behind
- **WHEN** the pod runs image 0.8.78 and bundles 0.8.81, 0.8.84 and 0.8.85 shipped since
- **THEN** "What changes" lists 0.8.85, 0.8.84 and 0.8.81, and its pod card shows "Update available"

#### Scenario: An older bundle on a newer image
- **WHEN** the pod runs image 0.8.123 with bundle 0.8.116, and the pinned image is 0.8.124 with current bundle 0.8.116
- **THEN** the row reads "Update available · v0.8.123 → v0.8.124 — …", never "v0.8.116 → v0.8.116"

#### Scenario: An image update
- **WHEN** the pod is behind the pinned image
- **THEN** the dialog says "Full restart · about 1 minute" with the session-interrupt warning, and the click
  starts the image update

### Requirement: Pod progress is an ordered step log that never goes backwards

Each image update, resize and quick update SHALL be recorded as one operation with a fixed, ordered
list of steps for its kind. A step SHALL only move forward (pending, active, then done, skipped or
failed), and a write for an earlier step SHALL be ignored. The progress screen SHALL render that log:
each step's state, its duration, and, for a skipped or failed step, the reason in plain words.

An image update's last step SHALL be "Latest app files": when a current app bundle exists that the new
image can take (`bundleBehind`, incl. `requiresImageMin`), it SHALL be applied right after the recreate,
inside the same operation, so one Update ends fully current (owner, 2026-11-05: a bulk image update left
3 pods showing "Update available" again). The step is skipped ("already current") when there is none. A
failed switch SHALL NOT undo the image: the update still ends ok, the step reads skipped with a reason,
and the pod then offers its Quick update. The update dialog for a full update SHALL name that final
version in "Updates to" and list the bundles after the image (marked Quick) above the image builds.

#### Scenario: An image update ends on the current bundle
- **WHEN** a pod behind the image is updated and a current bundle exists
- **THEN** it ends on the new image AND that bundle, with "Latest app files" done, and shows no
  "Update available"

#### Scenario: The bundle switch fails after the image
- **WHEN** the image update succeeds but the bundle switch fails
- **THEN** the update still ends ok, "Latest app files" reads skipped with the reason, and the pod offers
  the Quick update

#### Scenario: Resize shows each real step in order

- **WHEN** the owner resizes a running pod
- **THEN** the screen shows Hand off, Snapshot, Stop, Resize the machine, Boot and Wait for the agent
  in that order, and a step that is done never becomes active again

#### Scenario: The hand-off always runs and shows its outcome

- **WHEN** an update or resize starts on a running pod, even with an idle agent
- **THEN** the agent is asked to hand off, and the Hand off step shows "Handoff written",
  "Handoff skipped: <reason>" (no agent window, or its window is not accepting input), or
  "Handoff timed out after 75 s", and the operation continues

#### Scenario: Out-of-memory warning

- **WHEN** the pod ran out of memory at least once in the last 24 hours
- **THEN** the progress screen says how many times, with a hint that steps can be slow

#### Scenario: A page loaded mid-operation shows the real steps at once

- **WHEN** the owner opens or reloads the cockpit while an operation runs
- **THEN** the first paint already shows the operation's steps (never a guessed stage first), and the
  page renders without a hydration mismatch (clock-derived times appear once the page is live)

#### Scenario: A quick update never looks like an image update

- **WHEN** a quick (bundle) update runs
- **THEN** the screen shows Download, Switch, Restart the agent and Wait for the agent, and does not
  show "Handing off" or "new pod image"

### Requirement: Pod operations end only when the agent is ready, within honest time budgets

An operation SHALL be finished only when the pod's agent reports ready. Each step SHALL have a usual
time and a hard cap. Past the usual time the screen SHALL say the step is taking longer than usual.
Past the hard cap the step SHALL fail with a reason, and the operation SHALL fail or roll back; it
SHALL NOT stay "updating" silently.

#### Scenario: A slow stop

- **WHEN** the Stop step runs longer than its usual time
- **THEN** the screen says it is taking longer than usual, and still counts the elapsed time

#### Scenario: An interrupted operation

- **WHEN** Podway restarts while an operation is open
- **THEN** the operation is marked interrupted with the pod's real state, and the owner sees that

### Requirement: The reconciler does not report on a pod during its own operation

While a pod has an open operation, the reconciler SHALL NOT change the pod's status or record
status events for it, because the stop and start are part of the operation.

#### Scenario: No false "suspended" during a resize

- **WHEN** a resize stops the pod's machine
- **THEN** no "suspended" or "back online" event is recorded for that stop

### Requirement: One canonical app host

The web app SHALL serve on `podway.io` only. It SHALL redirect `www.podway.io` and the old
`podbay.cloud` / `www.podbay.cloud` to `podway.io`, keeping any port. `podway.cloud` and
`www.podway.cloud` were retired on 2026-11-04 (no certificates, no DNS records, no redirect).

#### Scenario: A retired host
- **WHEN** a request arrives for `podway.cloud`
- **THEN** the app does not redirect it (the host no longer resolves)

#### Scenario: Nothing live names the retired domain
- **WHEN** any non-comment line in `apps/`, `packages/`, `scripts/` or `environments/` (tests
  excepted) names `podway.cloud`
- **THEN** `apps/web/test/retired-domain.test.ts` fails — previews are `*.podway.site`, the gateway
  `gw.podway.site`, the app `podway.io`

### Requirement: A swipe opens the menu on a phone

On phone widths, a horizontal swipe on any dashboard page that shows the menu button SHALL open the menu
drawer (swipe right) or close it (swipe left), except on a pod's own pages, where the terminal and preview own
horizontal gestures. A swipe counts only when it is clearly horizontal (more than 60 px, and more than twice
its vertical travel). A touch that starts within 16 px of the left edge (the browser's back gesture), in a field,
or in a block that scrolls sideways (code, tables, the terminal) SHALL NOT open the menu. With reduced motion,
the drawer opens without the slide. The phone menu SHALL be a modal dialog named "Menu" on the shared Dialog
primitive (QA F09): it moves focus inside when it opens, closes on Escape or a tap outside, and returns focus to
the menu button. While the cookie bar shows, the dashboard shell and the phone menu SHALL be shortened by the
bar's height (`--consent-h`), so the account menu is never under it (QA F10).

#### Scenario: Swipe right on the pods list
- **WHEN** the owner swipes right across the pods list on a phone
- **THEN** the menu drawer opens, and a swipe left closes it

#### Scenario: A swipe inside a code block
- **WHEN** the owner swipes sideways inside a code block that scrolls sideways
- **THEN** the menu stays closed


### Requirement: An agent row shows one forward-only progress while it signs in, reconnects or restarts

After a sign-in wizard finishes, after a restart, or after Retry, the agent's row in the Control tab SHALL show
three compact steps — Sign in · Start · Connect — with check marks, instead of the agent's raw state, until the
agent is Ready; then it SHALL collapse into the normal one-line row ("Ready · open it in the Claude app",
"Ready · paired devices can reach this pod", or "Ready · remote control off (setup token)"). The steps SHALL
only move forward within one operation, so a lagging poll never shows an earlier state or "couldn't be
verified". While an operation runs, the row SHALL poll every 2 s and the pod header SHALL read "Starting".
If the agent is signed in but not Ready 2 minutes later, the row SHALL show "Remote control didn't start"
with one Retry button. The same pattern SHALL apply to Claude and Codex. At rest, an unverified remote
control SHALL read as one calm line, "Ready · checking remote control". There SHALL be no separate
"connected" pill beside the row (owner, 2026-11-12).

#### Scenario: A signed-in agent whose window is a bare shell is not started (2026-12-01)
- **WHEN** the pod reports an agent signed in but `exited` (its window fell to the PODWAY-AGENT-EXITED shell)
- **THEN** its row SHALL read not running with a Start button, and the steps SHALL NOT tick Start (Codex showed
  Start ✓ over a dead window on dedistock.com)

#### Scenario: A pod too old to run Codex says Update (2026-12-01)
- **WHEN** the pod reports `codex-runtime-missing` (its software has no Codex standalone build to install)
- **THEN** the Control tab SHALL show one amber card, "Codex can't connect on this pod until the pod is
  updated.", with an Update… button to Settings, and SHALL NOT also show "Codex stopped running — Podway could
  not restart it on its own" for the same pod

#### Scenario: A scheduled chat job held over an hour names itself (2026-12-02)
- **WHEN** the pod reports `job-held` (a chat job held back over 60 minutes; its title is the pod's one line,
  e.g. "Morning brief is waiting: Claude has an open question")
- **THEN** the Control tab SHALL show one amber card with that line and the open-in-Claude button (podway ops:
  the 07:30 brief sat 3 h behind an unanswered question with nothing on the dashboard naming it)

#### Scenario: A Claude reconnect
- **WHEN** the owner finishes a Claude reconnect and remote control takes a while to come back
- **THEN** the row SHALL show Sign in ✓ · Start ✓ · Connect (in progress), never an earlier step or "couldn't be verified", and then "Ready · open it in the Claude app"

#### Scenario: Remote control does not come back
- **WHEN** the agent is signed in but not Ready 2 minutes after the sign-in
- **THEN** the row SHALL show "Remote control didn't start" and a Retry button

### Requirement: A new deploy never reloads a page the owner is using

An open tab whose page came from an older deploy SHALL still be brought onto the new build (so it stops
calling server actions the new build lacks), but it SHALL NOT reload while the owner is using it. The tab
checks the server's build id when it becomes visible and every 5 minutes; on a difference it SHALL reload
only when the tab goes hidden, or after 2 minutes with no input, no non-empty focused text field and no open
dialog. Before reloading it SHALL save the scroll position (the dashboard scrolls `<main>`, not the window)
for that URL, and after the reload restore it once the content is tall enough, unless the owner scrolls or
types first. The cockpit tab survives because it lives in `?tab=`. Saving or sharing a secret and live
status changes re-render in place (soft refresh) and SHALL NOT move the page (owner, 2026-11-16). A page with any
field the owner has typed into (a real `input` event hit it) that is still on the page and still holds text
SHALL NOT reload at all, hidden or not, until that text is saved or cleared: switching tabs to copy a secret's
value lost the half-filled key name (owner, 2026-11-20). Comparing a field's value with its default does NOT
detect this — React keeps a controlled input's value attribute equal to its value — so the first fix never
held a reload (owner, 2026-11-22). Text the page itself filled in does not hold a reload.

#### Scenario: A deploy lands while the owner works in the cockpit
- **WHEN** the owner is scrolled down in the Secrets tab and the server reports a newer build
- **THEN** the page SHALL NOT reload while they keep using it
- **AND WHEN** they switch to another tab, it SHALL reload in the background and, on return, show the Secrets tab at the same scroll position

#### Scenario: The owner switches tabs mid-way through adding a secret
- **WHEN** the owner has typed a key name, switches to another tab to copy its value, and a newer build is reported
- **THEN** the page SHALL NOT reload, and on return the typed key name SHALL still be there
- **AND WHEN** they clear the field and switch away again, the stale page SHALL reload

#### Scenario: Saving or sharing a secret, or a status change
- **WHEN** the owner saves a secret, shares one with another pod, or the agent's activity changes while they are scrolled down
- **THEN** the page SHALL NOT reload and the scroll position and tab SHALL stay where they were

### Requirement: The pod page tells the truth through its lifecycle

From the podway ops pod's live lifecycle test (2026-11-23):

- **Free pod wording.** The cockpit learns whether billing ever charges for the pod (control-plane
  `loadPodFree`, the same rule as the badge default: no card on file, or the account's free pod). The Resume
  dialog SHALL say a free pod costs nothing ("It's your free pod, so there's nothing to pay"), a paid pod
  that billing resumes at its monthly price, and self-host neither. The Resize dialog SHALL mark the pod's
  current size "Current · free" for the free pod and "Current" otherwise.
- **Restart app.** An app pod (env `kind: app`, either edition) SHALL offer "Restart app" in the Admin tab:
  an outline button confirmed through `useConfirm`. The Secrets tab SHALL offer the same button (an app
  reads its keys when it starts). It first gives the app its keys (pod-secrets "Keys from the Secrets tab reach the app"), then runs
  `docker compose restart <APP_SERVICE>` of the app's compose project, or `up -d` when the keys changed, through
  the provider `exec` channel doctor and app watch already use (cloud Incus and self-host Docker both
  implement it; no pod-agent route, no image). It is owner-scoped, needs a running pod, records an
  `app_restarted` event (meta `by: "owner"`), and a failure shows the output's last lines. A workspace pod
  has no such row.
- **Starting states.** While nothing answers on an app pod's port, the preview card SHALL say "Your app is
  starting…" with a spinner, not the dev-server advice. While a pod is `waking` (resuming), the cockpit
  SHALL be replaced by a full-page "Resuming…" state (the PodUpdating pattern), never the set-up wizard.
  In an app pod's first 10 minutes, its Open link and preview SHALL say "The first start can take a few minutes".
- **Phones.** On a phone an empty preview state is a short strip (not the 220 px frame height), and a
  `?tab=` link SHALL scroll the tab strip into view when it starts below the fold.
- **Doctor.** The healthy doctor line SHALL say what is true about agents: "Pod healthy · no agent
  connected" when none is signed in, "… agent connected …" when one is, and nothing about agents in the
  operator view, which does not know.

#### Scenario: Resuming an app pod
- **WHEN** the owner resumes a suspended app pod and it is `waking`
- **THEN** the page SHALL show "Resuming…" and SHALL NOT show the set-up wizard or its Delete pod
- **AND WHEN** the pod answers, the cockpit SHALL come back by itself

#### Scenario: A hung app
- **WHEN** the owner taps Restart app on an app pod and confirms
- **THEN** the app's service SHALL restart, the row SHALL say it restarted, and the pod's events SHALL hold `app_restarted`

#### Scenario: A phone opens ?tab=admin
- **WHEN** a 390×664 screen opens the pod page with `?tab=admin`
- **THEN** the Admin tab SHALL be in view without scrolling by hand

### Requirement: The dashboard says what a long suspend removes

The suspend dialog SHALL say that after 3 days programs installed outside the home folder are removed only
when `PODWAY_DROP_SUSPENDED=1` is set on web, and never on self-host. A suspended pod whose machine was removed SHALL say so and SHALL say
that resuming takes minutes, not seconds. Its resume SHALL show the operation's real steps; a failed one SHALL
return to the suspended page with "Your files are safe. Click Resume to try again."

#### Scenario: The switch is off

- **WHEN** `PODWAY_DROP_SUSPENDED` is not `1` on web
- **THEN** the suspend dialog does not mention the 3 days

#### Scenario: Resume after 3 days

- **WHEN** the owner resumes a pod whose machine was removed
- **THEN** the page shows "Resuming" with the steps of the `resume` operation, then the cockpit

### Requirement: Agentic behavior has a wake schedule screen

The cockpit's Control tab "Agentic behavior" dialog (both editions) SHALL offer the wake schedule screen and
the single "Unanswered questions" choice described in `relentless/spec.md`. Weekday selection SHALL use the
shared `components/ui/day-chips.tsx` primitive (toggle buttons with `aria-pressed`, Monday first). The
dialog SHALL fit a 390 px phone without sideways scrolling.

#### Scenario: Owner sets a weekday schedule
- **WHEN** the owner picks the Weekdays quick pick, chooses "Pick the recommended option" and saves
- **THEN** the row SHALL read "Unanswered questions: pick recommended after 10 min" and the stored setting
  SHALL survive a reload

### Requirement: Support chat from the sidebar

On cloud, when `CHATWOOT_URL`, `CHATWOOT_WEBSITE_TOKEN` and `CHATWOOT_HMAC_SECRET` are all set, the dashboard
sidebar SHALL show a "Support" item (lucide `MessageCircle`) directly above the account menu, on desktop and
in the phone menu. Self-host (`PODWAY_EDITION=oss`) and an unconfigured cloud SHALL NOT show it, and its
server action SHALL return nothing there. Chatwoot's SDK SHALL load only on the first click (no page pays
for it before), with Chatwoot's own floating bubble hidden; the click SHALL open the chat window. The user
SHALL be identified with `setUser(userId, { email, name, identifier_hash })`, where `identifier_hash` is
HMAC-SHA256 of the user id keyed by `CHATWOOT_HMAC_SECRET`, computed on the server (the secret never reaches
the browser), and the Chatwoot inbox SHALL require it, so one user can never open another's conversation.
The only custom attribute sent is the user's pod count. Conversations, including images, are kept by the
self-hosted Chatwoot on the "podway support" pod (support.podway.io); its bridge forwards each user message
to the podway GTM pod, which answers directly until a conversation reaches the approval threshold (default
7 messages) or a person is assigned — then its replies are saved as private notes for the owner to send.

#### Scenario: A user opens support
- **WHEN** a signed-in cloud user taps Support
- **THEN** the chat window SHALL open with their verified identity, and a second tap SHALL reuse the loaded widget

#### Scenario: Self-host
- **WHEN** the edition is `oss`
- **THEN** no Support item SHALL render and `supportChatSession()` SHALL return null

### Requirement: A lost connection and a slow reveal say what happens
When a page crashes with the browser's network error (a refresh whose answer broke), the error page SHALL say
"Connection lost", check `/api/version` every 2 seconds and reload by itself once it answers, at most once a minute
per tab (then it asks the person to reload). Other crashes keep "Something went wrong". Reveal and Copy of a stored
secret SHALL be disabled with a spinner while the value loads, and SHALL say so when the request fails (2026-12-25:
people pressed Reveal up to 17 times in a minute).

#### Scenario: The network drops while the pod page refreshes
- **WHEN** a page refresh fails with a network error and the connection returns
- **THEN** the page reloads by itself, and a second such crash within a minute does not reload in a loop

### Requirement: Pages survive the browser's page translation

Every page SHALL keep working while the browser translates it (Chrome and Edge replace each text node with
`<font>` wrappers). `apps/web/lib/translate-guard.ts`, installed before hydration on both editions, SHALL make
`removeChild` and `insertBefore` act on the wrapper when React's own node is gone, instead of throwing. A node
that is in place SHALL take the native path. Translation SHALL NOT be turned off for a whole page: many owners
rely on it; `translate="no"` is only for small parts that make no sense translated (ids, values to copy).

#### Scenario: The pod page is translated while the agent's status changes
- **WHEN** the browser has translated the pod page and React removes or replaces a translated text
- **THEN** the page SHALL keep working, with no "Something went wrong" screen

#### Scenario: Claude is connected on a translated page
- **WHEN** the browser has translated the set-up page or the sign-in wizard, and the link arrives, a code is sent, is
  rejected or signs in, or the pod ends the login
- **THEN** each step SHALL show, the waiting seconds SHALL keep counting, and the page SHALL NOT crash
