# control-plane Specification

## Purpose

The control plane orchestrates a `SandboxProvider` against a `PodStore`: it launches pods,
persists a durable record for each, and exposes ownership-scoped lifecycle, resize, image-update,
secret, and status-reconciliation operations. Pods run 24/7 (always-on) — there is no automatic
idle-to-sleep or auto-wake sweep for go-forward pods; suspend and resume are explicit user verbs.
The service never handles end-user credentials; each pod performs its own agent login.

## Requirements

### Requirement: Pod status is refreshed on a timer, not by page views

The platform SHALL re-check pod status against the provider periodically, independently of anyone
opening a page.

Without this, status is only refreshed when a dashboard is viewed, a pod is in a transient state, or an
operator opens a drill-in. A pod that crashed keeps
reading "running" and a pod that recovered keeps reading "suspended", and every consumer of status
inherits that staleness: the control sockets and fleet health alike.

There SHALL be exactly ONE timed reconcile pass per process (the gateway's, every 90 s by default,
`PODWAY_RECONCILE_SWEEP_MS`; self-host's serve loop reconciles every 15 s and disables the gateway's).
Each pass SHALL re-check every non-terminal pod, a bounded number (6) at a time, because re-checking
talks to the provider per pod and a large fleet must not become one burst. Two passes SHALL NOT run at
once: a tick that finds a pass still running is skipped. A pod whose re-check fails SHALL NOT prevent the
rest of the pass. (Until 2026-12-04 a second, rotating 10-pods-a-minute sweep ran the same per-pod work
on top of the full pass — about a fifth of the gateway's reconcile load for no extra coverage.)

Terminal states SHALL be excluded — there is nothing to learn about a pod that is gone.

#### Scenario: A pod crashes between page views

- **WHEN** a running pod stops responding and nobody opens a dashboard
- **THEN** a later sweep SHALL re-check it and correct its status

#### Scenario: A fleet larger than the concurrency bound

- **WHEN** more pods exist than are re-checked at once
- **THEN** one pass SHALL still re-check all of them, in batches, and a tick that lands while that pass
  is running SHALL be skipped rather than start a second pass

### Requirement: Pod persistence via a store abstraction

The control plane SHALL persist pod records through a `PodStore` abstraction (create, get,
list-by-owner, update, delete, and append/list lifecycle events). The service SHALL depend on the
interface, not a concrete store, so it runs against an in-memory store in tests and a database
store in production, and it SHALL accept any `SandboxProvider`.

#### Scenario: Records survive and are retrievable

- **WHEN** a pod record is created in the store
- **THEN** it SHALL be retrievable by its id and appear in its owner's list

#### Scenario: Service is store- and provider-agnostic

- **WHEN** the `PodService` is constructed
- **THEN** it SHALL accept any `PodStore` implementation and any `SandboxProvider`

### Requirement: Launch creates a durable provisioning record

`launchPod(ownerId, environmentName, opts)` SHALL resolve a first-party environment (via
`@podway/shared`), then create and persist a pod record in status `provisioning` linking the pod
to its owner and environment BEFORE any machine exists. The record SHALL be durable and
URL-addressable the instant launch returns; it does not create a provider machine synchronously.
The record's row itself is the provisioning job.

#### Scenario: Successful launch returns a provisioning record

- **WHEN** `launchPod` is called with a valid environment name
- **THEN** a record SHALL be stored with the owner, environment, pod id, chosen lifecycle, chosen
  compute size (defaulting to Small), and status `provisioning`, and that record SHALL be returned
  without waiting for a machine to be built

#### Scenario: Unknown or unsafe environment is rejected

- **WHEN** `launchPod` is called with an environment that does not resolve or whose name is unsafe
- **THEN** it SHALL fail without creating any provider resource or store record

#### Scenario: Launch persists validated secrets

- **WHEN** `launchPod` is given secret values for keys the environment declares
- **THEN** unknown keys SHALL be rejected, blank values dropped, and the accepted values SHALL be
  stored encrypted in the secret vault against the new pod id for the provisioner to inject

### Requirement: Durable, retryable provisioning worker

A background provisioner worker SHALL claim pods stuck in `provisioning` via a race-safe lease
(so multiple gateway instances never double-build), reconstruct the `createPod` inputs from
durable state (resolved environment plus vault secrets), and build the machine. Building SHALL be
idempotent by pod id (a partial machine is adopted, not duplicated), and failures SHALL be
retried with backoff up to a maximum attempt count before the pod is marked `error`.

#### Scenario: A claimed provisioning pod is built and marked running

- **WHEN** the provisioner claims a `provisioning` pod and the machine boots and its agent is
  reachable
- **THEN** the record SHALL be updated to `running` with its machine id, region, and image digest,
  and a `running` event SHALL be emitted

#### Scenario: Provisioning retries then fails durably

- **WHEN** building a claimed pod throws
- **THEN** the worker SHALL shorten the lease for a retry until the max attempt count is reached,
  after which it SHALL best-effort tear down any partial machine and set the pod to `error` with
  the failure recorded

#### Scenario: A failed pod can be retried

- **WHEN** the owner retries a pod in status `error`
- **THEN** its job state SHALL be reset to a fresh unleased `provisioning` claim so the worker
  rebuilds it, and retrying a non-error pod SHALL be rejected

### Requirement: Every pod record names its provider explicitly

A pod row SHALL record which provider hosts it, and that value SHALL always be written explicitly by
the caller from its configured default. The column SHALL carry NO database default: no single value
is correct across editions (cloud is `incus`, self-host is `local`), and a default naming a provider
that cannot be resolved mislabels a row silently instead of failing.

Until 2026-09-04 the column defaulted to `fly` and the service fell back to `fly` when no default
provider was configured. The Fly provider was deleted that day, so both named something
unresolvable.

#### Scenario: A row is written without a provider

- **WHEN** an insert reaches the store without a provider value
- **THEN** it SHALL fail on the not-null constraint rather than being stamped with a guess

#### Scenario: There is no automatic idle suspension

- **WHEN** a pod sits idle for any length of time
- **THEN** the control plane SHALL NOT suspend it. Pods run 24/7 and suspend is an explicit owner
  verb. The idle sweep that once did this only ever applied to Fly pods; it was deleted on
  2026-09-04 along with that provider, rather than left running as a timer that could never act

### Requirement: Ownership isolation

Pod queries and mutations SHALL be scoped to an owner. A user SHALL only see and control their own
pods. Admin-scoped operations exist for the backoffice but are gated by the web layer and resolve
the pod's real owner before delegating, so events stay attributed to the actual owner.

#### Scenario: List returns only the owner's pods

- **WHEN** two owners each launch pods and one owner lists pods
- **THEN** only that owner's pods SHALL be returned

#### Scenario: Cross-owner access is denied

- **WHEN** an owner requests or mutates a pod they do not own
- **THEN** the operation SHALL be denied (treated as not found, without leaking existence)

### Requirement: Pods are always-on; suspend and resume are explicit

Go-forward pods run 24/7 (always-on). The control plane SHALL NOT automatically suspend a pod for
being idle nor automatically wake it on a sweep. A pod's `keepAwake` flag SHALL be derived `true`
for the `always-on` lifecycle. Suspending (`sleep`) and resuming (`wake`) a pod SHALL only happen
as explicit, owner-scoped operations that delegate to the provider and update the stored record.

#### Scenario: Explicit resume delegates and holds waking

- **WHEN** an owner resumes (wakes) a suspended pod
- **THEN** the provider SHALL be asked to wake it and the record SHALL be set to `waking` (with
  `lastActiveAt` bumped) until reconciliation confirms the agent is reachable

#### Scenario: Explicit suspend delegates and records the transition

- **WHEN** an owner suspends (sleeps) a pod
- **THEN** the provider SHALL be asked to suspend it, the record's status SHALL be updated, and a
  `suspended` event SHALL be emitted

#### Scenario: No automatic idle suspension of go-forward pods

- **WHEN** an always-on, Incus-hosted, or self-host `local` (Docker) pod sits idle
- **THEN** the control plane SHALL NOT suspend it automatically (a self-host pod runs on the owner's
  own machine, where an automatic `docker stop` would surprise them and kill their agent)

### Requirement: An account has a RAM budget, higher once a card is on file

Each account has a **RAM budget** (GB) — the ceiling on total running-pod RAM. A pod spends its
size's reserved memory (Mini 1 · Small 2 · Medium 4 · Large 8 · XL 16 GB) against it, so the budget
is spent the same whether it is many small pods or one large one.

The BOX has a ceiling too. Podway OVERCOMMITS by design — idle pods use far less than their size — so
`PODWAY_BOX_RAM_GB` (cloud) is an overcommit ceiling well above the box's physical RAM (250 GB on the
128 GB box = 2×, 2026-09-28), not a 1:1 cap. A launch, resume, or resize that would push the RAM
promised across the active pods (provisioning, running, waking) ON THAT POD'S BOX past the box's
ceiling SHALL be refused with `capacity_limit` — for every account, admins included. A resize down
always fits. Unset (self-host) means no box gate. Overcommit only holds while idle pods return memory
to the box (guest-memory-return).

A pod spends budget UNLESS it is **suspended** — a suspended pod has released its compute, so its RAM
is free for another pod (and resuming it needs it back). error/gone pods hold none.

The budget SHALL depend on whether the account has a card on file, because a carded account pays per
pod beyond its free credit and so must not be hard-blocked at the free-tier ceiling:

- **No card** (or Stripe not configured): the free-tier budget (`ACCOUNT_RAM_GB`, code default 16 GB). **Cloud prod sets `PODWAY_ACCOUNT_RAM_GB=2`** (owner, 2026-10-18; was 1 since 2026-10-07): a no-card account can run ONE Small — the free first pod — and may hold only that one pod, running or suspended (web launch action, `freePodTaken`); a card or any credit unlocks the carded budget. Without a low cap, a stranger could run 16 GB free for the ~7-day dunning window. (The `email-*` campaign-lead pass to 2 GB is now the default for everyone.)
- **Card on file:** the higher carded budget (`CARDED_RAM_GB`, default 64 GB) — a generous ceiling
  that still guards against a runaway bill from a mistake, not a hard product limit.
- **Admin or self-host:** unbounded.

Launching, resuming, or resizing-UP a pod SHALL be **refused before any side effect** when it would
push the account's used RAM past its budget; the refusal SHALL be a distinct, surfaced error (not a
generic failure) that tells the owner how much free RAM remains and to suspend a pod (or, for a
cardless account, add a card) for more. The budget is per-account and one account's pods SHALL NOT
count against another's.

#### Scenario: A launch that would exceed the budget is refused with no side effect

- **WHEN** an owner at their RAM budget launches another pod
- **THEN** the launch SHALL be refused with a RAM-budget error and no pod record SHALL be written

#### Scenario: Adding a card raises the budget so a paying user can create a pod

- **WHEN** a cardless owner is at the free-tier budget, then adds a card
- **THEN** their budget SHALL rise to the carded budget, and a launch that fits the higher budget
  SHALL be allowed

#### Scenario: The launch wizard blocks an over-budget size and shows the way out

- **WHEN** an owner picks a size that does not fit their free RAM in the launch wizard
- **THEN** Create SHALL be disabled with the reason (the size vs. the GB free); a cardless owner on
  the free budget, with billing on, SHALL be offered "add a card to raise your limit" with an Add card
  button (when the carded budget would fit that size), and otherwise SHALL be offered "contact
  support"; a size that fits SHALL stay launchable

#### Scenario: Suspending frees RAM; resuming needs it back

- **WHEN** an owner suspends a pod, its RAM becomes available for a new pod; and **WHEN** they later
  resume a suspended pod whose freed RAM has since been taken
- **THEN** the new pod SHALL be allowed, and the resume SHALL be refused with a RAM-budget error until
  enough RAM is free

#### Scenario: A resize that would exceed the budget is refused

- **WHEN** an owner resizes a running pod UP to a size that would not fit their remaining budget
- **THEN** the resize SHALL be refused with a RAM-budget error and the pod SHALL be left unchanged

#### Scenario: Exempt (admin) accounts are unbounded

- **WHEN** an exempt account launches, resumes, or resizes pods
- **THEN** the RAM budget SHALL NOT limit it

### Requirement: Pods are placed on and gated per Incus box

Each Incus box SHALL be a provider: box 1 is `incus` (`PODWAY_INCUS_*`,
`PODWAY_BOX_RAM_GB`), further boxes are listed in `PODWAY_INCUS_BOXES` and named `incus-<id>`
(`PODWAY_INCUS_<ID>_URL`, optional `_CLIENT_CERT`/`_CLIENT_KEY`/`_REGION` falling back to box 1, and
`_RAM_GB` = that box's ceiling). A pod's `provider` column is its box; a pod whose provider is unknown
counts as box 1. Each box's gate counts only its own pods. Every box runs the same pinned image.
A NEW pod lands on the first box with room under its ceiling among: the box of the owner's newest pod
(an account's pods stay together), then the boxes in `PODWAY_NEW_POD_BOXES` order (box ids or provider
names; an unknown one is ignored; unset means box 1). An account with no pods just walks that order. When
no candidate has room the pod is refused with the capacity error. A suspended pod SHALL resume only on its
own box; when that box is full the resume is refused with "This server is full right now; we're moving
pods to a new server — try again later or contact support". "Room" is RAM only: promised vCPUs do NOT gate placement (owner, 2026-12-14: most pods are idle, and per-pod CPU weights on the box keep a busy pod from starving the rest). With one box configured, placement is always box 1
and the gate counts every active pod — the pre-multi-box behaviour. Pods change box only through the admin
move tool (below).

#### Scenario: Two boxes are gated and filled separately

- **WHEN** box 1 is at its ceiling, `PODWAY_NEW_POD_BOXES` lists box 1 then box 2, and a new account launches
- **THEN** the pod SHALL land on box 2 (box 1's pods do not count against box 2's ceiling)
- **AND** an account that already has pods on box 1 SHALL land on box 1 while it has room, and on box 2 once box 1 is full
- **AND** with every box full the launch SHALL be refused with the capacity error

#### Scenario: Resume on a full box

- **WHEN** a suspended pod's box is at its ceiling and its owner resumes it
- **THEN** the pod SHALL stay on its box and the resume SHALL be refused with the "This server is full right now" message

### Requirement: Every Incus box serves its own image, bundles and health

Every box SHALL hold the promoted pod-base image under the same fingerprint and alias: the promote step
copies it to every box listed in `scripts/incus/boxes.txt` over SSH as `builder@<host>` (`incus image
export` on box 1, `rsync`, `incus image import` there; a box already holding the fingerprint is skipped) and SHALL refuse to move `pod-base` anywhere
unless the image is on every box; then `pod-base` moves on each. App bundles are uploaded to every box
before they are recorded, and a box with `PODWAY_INCUS_<ID>_BUNDLE_URL` has its pods fetch bundles from
that URL (else `PODWAY_BUNDLE_BASE_URL`). Image pruning applies the same keep rule on every box. The
gateway probes every box's Incus API: losing box 1 restarts the gateway as before; losing any other box
SHALL only alert ops. An admin MAY pin a new pod to a configured box at launch (the box gate still
applies; anyone else's pick is ignored); admin pages show each pod's box once there is a second box.
On the Fly side, a WireGuard config with more than one peer has box 1's `10.77.0.0/24` claim narrowed
to `10.77.0.1/32`. `bootstrap-box.sh` finds its pool disks by content: OS on md RAID1 = a partition on
both disks; OS on one plain disk = a partition after the OS mirrored with the whole other, empty disk.
With an empty `boxes.txt` and no `PODWAY_INCUS_BOXES`, all of this is the one-box behaviour.

#### Scenario: A second box is down

- **WHEN** the gateway cannot reach box 2's Incus API for several checks in a row
- **THEN** ops SHALL get one alert naming that box
- **AND** the gateway SHALL NOT restart

#### Scenario: The image did not reach every box

- **WHEN** promote cannot find the new image on a box listed in `boxes.txt`
- **THEN** promote SHALL fail and `pod-base` SHALL stay where it was on every box

### Requirement: An admin can move a pod from box 1 to another box

`scripts/incus/move-pod.sh <pod> <box> [--dry-run]` (logic: control-plane `pod-move.ts`) SHALL move one pod
from box 1 to a box in `boxes.txt`, run by an operator, never by the app. Box 1 streams `zfs send` of the
instance's datasets (config, root disk, every custom volume) over SSH to `zfs recv` on the target: a full
send while the pod still runs (or earlier, `--presync-only`; pre-syncs wait under `podbay/movein` on the
target, invisible to recover, so many pods can be pre-synced at once), then — with the row marked `updating`,
`maintenanceKind = "move"` — stop, an incremental send of what changed, and `incus admin recover` on the
target registers the pod from its own backup (its datasets renamed into place first, and only if every
dataset holds the final snapshot) (same name, config, MAC; refused if recover would import
anything else). `pods.provider` becomes the target, a running pod is started there and must pass the
pod-agent and app health check; a suspended pod is copied and left stopped. The source is renamed `<pod>-moved-<yyyymmdd>`, stopped, with autostart off,
and kept. Any failure before the target is healthy puts the pod back on box 1 (provider back, source
started). `rollback` does the same later (writes made on the target are not carried back); `cleanup`
deletes the kept source and its volumes, refused for 3 days unless forced. While a move holds the row,
hung-update recovery, the dormant maintenance wake and any wake (owner or admin) SHALL leave the pod alone.
The gateway needs no step: it resolves the pod's box from the row on every request.

#### Scenario: The moved pod does not come up

- **WHEN** a running pod's copy on the target fails its health check
- **THEN** the target copy SHALL be stopped, `pods.provider` set back to box 1, the source started
- **AND** the maintenance flags cleared and the source NOT renamed

#### Scenario: Recovery sweeps during a move

- **WHEN** a pod has been marked `move` for longer than the hung-update window
- **THEN** the hung-update sweep SHALL NOT wake it, and a wake request SHALL be refused

### Requirement: Lifecycle policy selection

A pod SHALL carry a lifecycle policy chosen at launch (defaulting to the environment's default).
An environment MAY lock its lifecycle, in which case a differing override SHALL be rejected. The
owner MAY change a pod's lifecycle later, subject to the same lock. Selecting `always-on` SHALL
derive `keepAwake` true and sync it to the provider; other policies derive `keepAwake` false.

#### Scenario: Locked environment rejects a differing lifecycle

- **WHEN** a launch or change requests a lifecycle other than the one an environment locks
- **THEN** the operation SHALL be rejected

#### Scenario: always-on derives keepAwake

- **WHEN** a pod's lifecycle is set to `always-on`
- **THEN** the record SHALL reflect `keepAwake = true` and the provider SHALL be told to keep it awake

### Requirement: Destroy tears down and removes the record

`destroy` SHALL be owner-scoped. It SHALL mark the record `destroying` first (teardown is slow and
the UI must keep showing it across refreshes), delegate teardown to the provider, emit a
`destroyed` event before deleting the row, and then remove the store record.

#### Scenario: Destroy removes the record

- **WHEN** an owner destroys a pod
- **THEN** the record SHALL be set to `destroying`, the provider SHALL tear it down, a `destroyed`
  event SHALL be emitted, and the store record SHALL be removed

#### Scenario: Teardown failure leaves the row destroying

- **WHEN** provider teardown throws during destroy
- **THEN** the record SHALL be left in `destroying` (not resurrected) so an idempotent retry can
  complete it
- **AND** destroy SHALL retry the provider teardown once (after `DESTROY_RETRY_MS`) before giving up:
  a teardown racing the pod's own stop/start can fail half-way (Incus destroyed the root disk but kept
  the instance record, 2026-11-23), and a second delete of that half-deleted instance succeeds

#### Scenario: Reconcile never overrides a pending destroy

- **WHEN** a pod is `destroying` — including when a reconcile read the row as `waking`/`running`
  BEFORE the Delete landed and then saw destroy's force-stopped VM
- **THEN** reconcile SHALL NOT write any status (no `suspended`, no crash restart): it returns early on
  a `destroying` row and re-reads the row right before writing a transition, so Delete always wins
  (QA 2026-11-23: Delete 3 s after Resume came back `suspended`, for good)

### Requirement: A long-suspended pod gives up its machine and gets a new one on resume

The gateway MAY remove the machine of pods suspended for 3 days or more, keeping their home volume. This
SHALL be off unless `PODWAY_DROP_SUSPENDED=1`, and always off on self-host (`PODWAY_EDITION=oss`, provider
`local`). A run every 10 minutes takes one pod at a time and at most 3 per run.
`PODWAY_DROP_SUSPENDED_ONLY` (pod ids, comma-separated) limits it to those pods; set but empty means no pod.
`PODWAY_DROP_SUSPENDED_DAYS` changes the 3 days only together with that list.

The age counts from the pod's latest `suspended` event. When the log has none, or the pod ran after it, the
sweep SHALL record a `suspended` event now, so the 3 days start late and never early. Pods that are updating,
resizing or resuming, and pods whose environment no longer resolves, SHALL be skipped.

`pods.machine_dropped_at` SHALL be set BEFORE the delete (compare-and-swap: only while `suspended` with no
operation in flight) and means "the machine may be missing". While it is set, reconcile SHALL leave the pod
as it is, a resize SHALL record the new size only, and an image update SHALL be refused.

#### Scenario: Off by default

- **WHEN** `PODWAY_DROP_SUSPENDED` is not `1`
- **THEN** no machine is ever removed

#### Scenario: A missing machine is not a lost pod

- **WHEN** reconcile runs on a suspended pod whose machine was removed
- **THEN** its status stays `suspended`, never `gone` or `error`

#### Scenario: Resume builds a machine

- **WHEN** the owner resumes such a pod
- **THEN** the RAM and capacity checks run as for any resume, the pod reads `waking` with a `resume` operation
  (set up a new machine, boot, wait for the agent), and it becomes `running` on the current image

#### Scenario: A failed or interrupted build can be retried

- **WHEN** the build fails, or the process running it dies
- **THEN** the pod is `suspended` again with its home untouched, a `resume_failed` event is recorded, and
  Resume works again

#### Scenario: Two resumes, or a resume during the removal

- **WHEN** two resumes arrive together, or a resume arrives while the sweep is deleting the machine
- **THEN** one machine is built and the pod ends `running`

### Requirement: Resize a pod's compute tier

`resizePod` SHALL be owner-scoped and allowed only from a settled state (`running` or `suspended`).
CPU/RAM come from the new size and may move down; disk is grow-only, so the pod keeps
`max(current, new)`. The provider applies the change with a brief cold restart, the record is
updated with the new size, disk, and returned status, and a `resized` event is emitted.

Because the cold restart kills the running agent — exactly like an image update — a resize of a
RUNNING pod SHALL first request a handoff (see session-handoff) and SHALL leave a one-time note of
the pod's new resources for the resumed agent; both are best-effort and SHALL NEVER fail the resize.
A resize of a SUSPENDED pod SHALL do neither (no live agent, no reachable machine).

#### Scenario: Resize keeps the larger disk

- **WHEN** an owner resizes a pod to a smaller tier
- **THEN** the pod SHALL adopt the new size's CPU/RAM but retain the larger of its current and the
  new tier's disk, and a `resized` event SHALL be emitted

#### Scenario: Same size grows a disk below its tier

- **WHEN** a pod's disk is smaller than its own tier's disk (it was created before that tier's disk grew)
  and the owner applies the SAME size
- **THEN** the resize SHALL run and grow the disk to the tier's disk; the cockpit SHALL show the real
  disk size, offer "Grow disk to N GB" in the resize dialog, and NOT label it "No change"
- **AND** `startPodResize` (what the cockpit calls) SHALL treat it as a no-op only when the size is the same AND
  the disk already has the tier's disk (2026-10-20: a same-size no-op swallowed "Grow disk" and ogo.co.il
  prod stayed at 40 GB)

#### Scenario: Resize is rejected mid-transition

- **WHEN** a resize is requested for a pod that is not `running` or `suspended`
- **THEN** the operation SHALL be rejected

### Requirement: Update a pod's image in place

`updatePodImage` SHALL be owner-scoped and apply a new image while keeping the volume (work tree,
agent data, and login survive). A running pod cold-restarts and its stale bridge session URL is
cleared for reconciliation to repopulate; a suspended pod is left suspended and picks up the image on
its next resume. The record SHALL record the new image digest and an `updated` event with the
from/to digests. When the pod is running and has secrets, they SHALL be re-injected.

The update SHALL resolve the pod's environment at update time and pass the freshly-resolved
`.claude` layer to the provider, so updating a pod also delivers skills/rules shipped since the
pod was created. A missing or invalid environment (e.g. renamed away under a live pod) SHALL NOT
fail the image update — the pod simply keeps its existing layer.

#### Scenario: Image update records from/to and clears the stale session

- **WHEN** an owner updates a running pod's image
- **THEN** the record's image digest SHALL be updated, its `sessionUrl` cleared, secrets
  re-injected, and an `updated` event carrying the previous and new digests SHALL be emitted

#### Scenario: Update carries the current config layer

- **WHEN** an owner updates a pod whose environment still resolves
- **THEN** the freshly-resolved `.claude` layer SHALL be handed to the provider with the update

#### Scenario: Environment no longer resolves

- **WHEN** the pod's environment is missing or invalid at update time
- **THEN** the image update SHALL proceed without a layer, and the failure SHALL be logged, not
  surfaced as an update error

#### Scenario: A hung image update recovers instead of stranding the pod

- **WHEN** an image update has been in flight past a stale window (the detached recreate hung on an
  infrastructure operation, or a gateway restart killed it mid-recreate, so it neither completed nor
  threw)
- **THEN** a maintenance sweep SHALL treat it as hung: bring the pod back up on its EXISTING image
  (best-effort) and fail the update so the cockpit shows an error the owner can retry, rather than
  leaving the pod stopped and the cockpit wedged on "Updating" indefinitely
- **AND** an update still within the stale window SHALL NOT be disturbed, so a legitimately slow
  recreate is never interrupted
- **AND** the sweep SHALL try one pod at most once a minute and never twice at once, and SHALL try its own
  wake at most 3 times per pod; the gateway's maintenance sweeps SHALL NOT overlap. On 2026-12-01
  overlapping sweeps woke one hung pod every few seconds while incusd was down
- **AND** the sweep SHALL record a hung update as a SUCCESS only when the update reached its Recreate
  step and a pod that was running is running again; any other hung update SHALL take the recovery path
  above. The provider's reported digest alone is not evidence: Incus reports its configured digest, which
  differs for every in-flight update — on 2026-12-17 that recorded a Stop that overran its limit as
  "updated" with the stopped pod's status, leaving an always-on pod (dedistock.com) suspended

#### Scenario: A pod waiting its turn in a batch update says so

- **WHEN** a batch image update is started for several pods
- **THEN** every pod in the batch SHALL be marked QUEUED on its row BEFORE any recreate begins, so
  the wait is durable state rather than a loop variable in one process — a batch interrupted by a
  restart leaves a visible, resumable queue instead of silently stranding the pods it never reached
- **AND** a pod's queued mark SHALL be cleared when its own update starts, so "queued" can never
  outlive the wait it describes
- **AND** a pod the batch never reaches — it failed, threw, or the process went down — SHALL have its
  queued mark cleared, because a pod left flagged as waiting is locked out of its own cockpit
  indefinitely, which is a worse failure than the interruption the mark exists to prevent
- **AND** queue POSITION SHALL be derived by counting pods still queued with an earlier mark, never
  stored, since a stored position would have to be rewritten on every row as the batch drains


### Requirement: Machine recreates are bounded GLOBALLY, not per caller

Every operation that recreates a pod's machine — an image update, a resize and an app-bundle switch
alike — SHALL pass through its box's admission gate, shared by all callers, with a limit of TWO per box, so the number running on a box at once is bounded no
matter how many owners, batches, admin sweeps and one-off actions are in flight.

A per-CALL cap does not achieve this and must not be mistaken for it. Two owners each running a
bulk update capped at three lanes put SIX recreates on the host while both callers were being
individually polite; an admin sweep and single-pod actions add more again. That is the shape of the
2026-09-04 outage, in which disk saturation on the shared devices degraded every pod on the box.

Waiting work SHALL be served first-in-first-out, so one owner's fleet-wide sweep cannot starve
another owner's single update behind it. A recreate that FAILS SHALL release its slot, because a
leaked slot is permanent and therefore worse than the contention the gate exists to prevent. The
gate SHALL delay work, never drop it: every admitted recreate eventually runs.

The bound is per PROCESS, which is global only while exactly one process performs recreates. That
holds only per process today: `podway-gateway` (one machine) runs every AUTOMATIC update, `podway-web`
(one machine) runs the owner's and admin's clicks — so the box can see two per process. If more than one
process can recreate, the bound must move to a durable lease — raising the limit is not a fix.

#### Scenario: Two owners run a bulk update at the same time

- **WHEN** two owners each start a batch whose own concurrency cap is three
- **THEN** the number of recreates running at once SHALL NOT exceed the global limit, and the
  remainder SHALL wait rather than be dropped

#### Scenario: A recreate fails

- **WHEN** a recreate throws
- **THEN** its slot SHALL be released and the next waiting recreate SHALL proceed

#### Scenario: A large sweep and a single update compete

- **WHEN** one owner's fleet sweep is queued ahead of another owner's single update
- **THEN** waiters SHALL be admitted in arrival order, so the single update is not starved

#### Scenario: The owner's own single Update click
- **WHEN** the owner clicks Update (image or app bundle) on one pod while automatic work holds both slots
- **THEN** it SHALL start at once (it bypasses the wait) but SHALL still hold a slot, so queued automatic
  work waits for it

### Requirement: Automatic updates wait for a healthy box and start staggered

Every AUTOMATIC recreate or bundle switch — the night image run, the night bundle run, the update-when-idle
and update-when-ready sweeps, and the same-night retry — SHALL hold a global admission slot for the whole
update (handoff, recreate, bundle) and SHALL then take a turn: turns are granted one at a time per box, at
least 60 s apart, and only while the provider reports the box healthy — host MemAvailable at least 8 GB
(`PODWAY_UPDATE_MIN_AVAIL_MB`), the host API answering within 5 s, and a 1-min host load of at most 1.5 per
CPU thread (`PODWAY_UPDATE_MAX_LOAD`; skipped when the box does not publish `load1` and `cores` in
`user.podway.hostmem`) — and while the gateway process itself is not overloaded (event loop delay p99 over
the last 30 s at most 200 ms, `PODWAY_UPDATE_MAX_LOOP_DELAY_MS`: the same machine carries every preview and
terminal). Slots, turns, the wait and the pause below are PER BOX: a busy box SHALL NOT delay another box's
updates. An unhealthy box or gateway is polled every
30 s; still unhealthy after 20 min, that pod and every automatic update on that box for the next 3 h SHALL be skipped
with a quiet `update_deferred` event (meta `reason: "box_busy"`, `touched: false`): no banner, no
same-night retry, and it SHALL NOT count toward the 3-night owner email. A provider with no host-health
read (self-host `LocalProvider`) is only staggered. Rationale: on 2026-12-01 the night run recreated 8
pods at once (per-owner lanes, owners in parallel); box load went 16 → 343, incusd timed out and was
restarted, and every pod was unreachable for 15 min.

When a pod's turn comes, and as the last step before its start, the control plane SHALL ask again whether
that pod is still eligible, by the rules that picked it (for a when-ready update: auto-update on, running, no
T3, no hold). It SHALL probe that one pod afresh: no cached live signals or activity, and no probe already
under way. A pod that is no longer eligible, or that gives no answer (an error, unreachable, or none within
15 s), SHALL NOT be started: its queued mark is cleared, no event is recorded, it does not use the 60 s gap,
and it is not counted as updated. A pod waiting for "update when idle" gets its first mark back. The owner's
own Update click is not asked again.

#### Scenario: The agent starts to work while its pod waits for its turn
- **WHEN** an idle pod was picked, and its agent is busy when the turn comes (image or bundle)
- **THEN** the pod SHALL NOT be updated, SHALL lose its queued mark, and SHALL have no failure event

#### Scenario: The pod does not answer at its turn
- **WHEN** the probe at the pod's turn fails
- **THEN** the pod SHALL NOT be updated

#### Scenario: Eight owners' night runs at once
- **WHEN** eight owners' night runs each start an idle update at the same time
- **THEN** no more than two recreates SHALL run at once, starts SHALL be at least 60 s apart, and every
  pod SHALL still be updated

#### Scenario: Low memory on the box
- **WHEN** the box reports less than 8 GB available for 20 minutes
- **THEN** the pod SHALL NOT be touched, a `update_deferred` (reason `box_busy`) SHALL be recorded, and
  the remaining automatic updates on that box that night SHALL be deferred at once

#### Scenario: One of two boxes is busy
- **WHEN** one box is unhealthy and pods on both boxes are due
- **THEN** only the unhealthy box's pods SHALL wait or be deferred; the other box's pods SHALL update

#### Scenario: The gateway is overloaded
- **WHEN** the gateway's event loop delay is above the limit
- **THEN** no automatic update SHALL start until it recovers; an owner's Update click SHALL start as before

### Requirement: Encrypted app-secret management

The control plane SHALL manage per-pod app secrets through an encrypted secret vault, owner-scoped.
Listing SHALL cross the environment's declared secrets with which keys the owner has set (never the
values) and SHALL surface set-but-undeclared keys so they can be cleared, while HIDING the reserved
BYO-repo clone token. Setting or clearing a secret on a running pod SHALL push the updated set to
the pod live; otherwise the change lands on the next resume, with the DB as source of truth.

#### Scenario: Secret status reflects declared and set keys

- **WHEN** an owner lists a pod's secrets
- **THEN** each declared key SHALL report whether it is set (without exposing values), extra set
  keys SHALL be listed for clearing, and the reserved clone token SHALL NOT appear

#### Scenario: Live push when running

- **WHEN** an owner sets or clears a secret on a running pod
- **THEN** the vault SHALL be updated and the pod's current secret set SHALL be pushed to it live

### Requirement: Activity and onboarding milestones

`lastActiveAt` SHALL reflect when the pod's AGENT last did real work — NOT terminal traffic. "Real
work" is the timestamp of the agent's newest TRANSCRIPT entry: a message, tool call, or tool result
(the same source the agent app shows), which correctly counts remote-control and autonomous turns and
long silent tool tasks. Terminal traffic SHALL NOT bump it: a running app or a spinner streams
terminal output every second, which pinned an idle pod to "active now" (observed on prod 2026-08-19);
the gateway's terminal `markActive`/`touch` path is therefore removed. Wherever the control plane
already has a health probe in hand (the reconcile sweep, the dashboard signals sweep), it SHALL
advance `lastActiveAt` to that transcript time when it is newer than the recorded value — never moving
it backward, margin-throttled. The signal is `lastActivityMs` from the pod's `/healthz` on images that
report it; for OLDER images that do not, the control plane SHALL read the same two transcript sources
(Claude transcripts + Codex rollouts) in-pod via `exec`, throttled per pod (~60s), so an un-updated
pod shows honest agent time WITHOUT a recreate. The control plane SHALL NOT fall back to the live
`agentStatus` `busy`/`idle` flag, which flickers `busy` for an idle agent and would re-pin it to
"now". This keeps every reader honest: "active X ago", the default recency sort, and the idle-update
dwell reflect real agent work, so a pod used only via the app (whose traffic never touches the
terminal) is not shown idle-for-hours while its agent is busy, and an idle pod whose app is noisy on
the terminal is not shown active. Consequence, accepted: a pod used purely via its terminal SHELL with
no agent turn reads as idle. It SHALL also record idempotent onboarding milestones — `authedAt` when the
agent first reports logged in, and `sessionUrl` (the remote-control deep link) — so the launch
wizard's step survives refresh, close, and resume.

#### Scenario: markActive updates activity only

- **WHEN** `markActive` is called for an owner's pod
- **THEN** the record's `lastActiveAt` SHALL be updated and no provider call SHALL be made

#### Scenario: Agent work advances activity even without terminal traffic

- **WHEN** a health probe reports the agent was active (a recent turn) more recently than the pod's
  recorded `lastActiveAt`
- **THEN** `lastActiveAt` SHALL be advanced to that time, so agent work via remote-control or
  autonomously counts as activity; and it SHALL NOT be moved backward when the agent's last turn is
  older than the recorded value

#### Scenario: Milestones are recorded once

- **WHEN** the agent's logged-in status (or session URL) is first observed
- **THEN** `authedAt` (or `sessionUrl`) SHALL be set, and a later re-observation SHALL NOT move an
  already-set value

### Requirement: Status reconciliation

The control plane SHALL refresh a stored record's status from the provider's current truth so
externally-changed states are reflected, EXCEPT it SHALL never clobber a `provisioning` pod (the
worker owns that). A machine reported "started" SHALL be held at `waking` until its agent actually
accepts a connection, so `running` means connectable. Reconciliation SHALL capture/refresh the
remote-control session URL, backfill missing machine id / image digest on legacy rows, re-inject
secrets on the first reachable transition, and emit `running`/`suspended` events for out-of-band
transitions it detects.

The not-running status/event token is `suspended` (renamed from the legacy `sleeping` on 2026-08-02;
existing `pods.status` and `pod_events.type` rows are migrated). Readers of the persisted token — the
store read path and the usage/incident event folds — SHALL tolerate the legacy `sleeping` value so
un-migrated or in-flight history still resolves correctly.

#### Scenario: Reconcile updates a stale record

- **WHEN** the provider reports a pod's status differs from the stored record (and the pod is not
  provisioning)
- **THEN** reconciliation SHALL update the record to the provider's live status

#### Scenario: Provisioning is not clobbered

- **WHEN** reconciliation runs against a pod still in `provisioning`
- **THEN** it SHALL leave the record untouched for the provisioner worker to own

#### Scenario: Out-of-band transition is captured

- **WHEN** reconciliation detects a running or suspended transition it did not itself cause
- **THEN** it SHALL emit the corresponding lifecycle event so the timeline reflects reality

### Requirement: Previews and terminal connects never wait on a live provider check

The gateway's hot paths — every preview request (slug and custom domain alike) and every terminal
connect, including the brief wait for a waking pod — SHALL decide from the stored record (status,
ownership) and the provider's cached pod address, and SHALL NEVER await a live provider
verification. A pod the single-pod read would reconcile (a `waking` pod, or a `running` pod still
onboarding with no session URL) SHALL instead be reconciled in the background, at most one
reconcile per pod in flight however many requests ask. Until 2026-12-13 every request to an
onboarding pod (most app pods) re-verified the pod against Incus inline: ~0.1 s on box 1, 7-12 s on
the Phoenix box (several ~150 ms round trips per request).

#### Scenario: A slow box does not slow a preview

- **WHEN** a running pod has no session URL yet and its box answers slowly
- **THEN** its preview and terminal connect SHALL answer from the stored status without waiting for
  the box, and one background reconcile SHALL refresh the record

### Requirement: Automatic config-drift reconciliation

The control plane SHALL keep a running pod's config layer in sync with its environment's CURRENT
resolved layer automatically, with no owner action. It SHALL record on each pod a hash of the config
layer (the `/etc/podway/claude/*` files plus the permissions slice) LAST DELIVERED to it — set at
create, at image update, and at every in-place delivery. During status reconciliation of a RUNNING
pod, when the provider supports in-place refresh, the control plane SHALL recompute the env's current
layer hash and:

- when the pod has no recorded hash (a fresh or legacy pod), BASELINE it to the current hash WITHOUT
  delivering — the pod already carries that layer from boot;
- when the recorded hash differs from the current hash (real drift), DELIVER the current layer in
  place via the provider's refresh, record the new hash, and emit a `config_refreshed` event marked
  automatic;
- when they are equal, do nothing.

The delivery SHALL be best-effort and MUST NOT fail reconciliation; an env that no longer resolves
SHALL be skipped (nothing delivered, nothing recorded). A pod whose refresh keeps failing SHALL be
rate-limited so it is not re-attempted on every sweep. This behavior replaces any manual "sync
config" action.

The sweep MAY reuse a resolved layer per (environment, relentless hold) for up to 10 minutes instead of
re-reading the env's `.claude` tree for every pod on every pass: the env tree ships in the gateway image,
so in production it only changes with a deploy (a new process starts with nothing cached). An explicit
refresh SHALL resolve from disk and update the reused layer.

#### Scenario: Fresh pod is baselined without a delivery

- **WHEN** a running pod with no recorded config hash is reconciled
- **THEN** its config hash SHALL be recorded from the current layer and no in-place delivery SHALL
  occur

#### Scenario: Drifted pod is re-synced in place

- **WHEN** a running pod's recorded config hash differs from the env's current layer hash
- **THEN** the current layer SHALL be delivered in place, the pod's recorded hash SHALL be updated,
  and an automatic `config_refreshed` event SHALL be emitted

#### Scenario: In-sync pod is left alone

- **WHEN** a running pod's recorded config hash equals the current layer hash
- **THEN** no delivery SHALL occur

#### Scenario: Unresolvable environment is skipped

- **WHEN** the pod's environment no longer resolves at reconcile time
- **THEN** no delivery SHALL occur and the recorded hash SHALL be left unchanged, without failing
  reconciliation

### Requirement: Interrupting lifecycle actions request a handoff first

Update (image AND quick/bundle — the bundle switch restarts the pod-agent, which ends the agent's
background tasks; owner, 2026-11-11) and suspend SHALL, after the owner confirms and before the provider
recreates, stops the instance or switches the bundle, make a best-effort request for a handoff note from
each live agent window. The request SHALL ask the agent to list its running background tasks and restart
them afterwards, and to move any always-on server into `podway startup`. The night idle-update SHALL treat a
`shell` status whose session file has been quiet for the whole dwell as idle (an older pod-agent's idle
Claude with a background task). The request
SHALL be bounded by a timeout and SHALL be isolated from the lifecycle action: any failure, timeout,
or absence of a running agent SHALL be logged and ignored, and the action SHALL proceed exactly as
it does without this feature.

#### Scenario: Handoff request fails

- **GIVEN** the handoff request throws, times out, or finds no live agent
- **WHEN** the update or suspend continues
- **THEN** it SHALL complete with the same outcome and durable progress reporting as before, and the
  failure SHALL NOT surface to the owner as an error

#### Scenario: Bounded added latency

- **WHEN** a handoff is requested as part of an interrupting action
- **THEN** the added delay SHALL be bounded by the configured timeout and SHALL NOT extend
  indefinitely on an unresponsive agent

### Requirement: Owner-scoped add-agent action

The control plane SHALL expose an owner-scoped action to add an agent to an existing pod. It SHALL
validate that the agent is declared by the pod's environment and is not already present, persist it
to the pod's agent list, and cause it to start on the running pod without recreating the instance or
interrupting an existing agent. The action SHALL be idempotent: adding an agent the pod already runs
SHALL leave state unchanged rather than starting a duplicate.

#### Scenario: The pod's record lists no agents yet

- **WHEN** an agent is added to a pod whose record predates per-pod agent recording (empty list) but
  which runs its environment's primary agent
- **THEN** the primary SHALL be preserved alongside the new agent — the add JOINS, never replaces.
  Otherwise the record claims only the new agent, the dashboard drops the running agent's card, and
  it offers to "add" an agent the pod is already running

#### Scenario: Add succeeds

- **WHEN** an owner adds a valid, not-yet-present agent to their running pod
- **THEN** the pod record SHALL list it, it SHALL start on the pod, and the existing agent's session
  SHALL be unaffected

#### Scenario: Connect on an agent the pod does not run yet

- **WHEN** the owner's Connect request names an agent that is not on the pod ("Add Codex")
- **THEN** the control plane SHALL add it first, under the same rules, and answer with the link or code of the
  login that the add started, and SHALL NOT restart that login

#### Scenario: Not the owner

- **WHEN** a non-owner attempts to add an agent
- **THEN** the request SHALL be refused as not found, consistent with other pod actions

#### Scenario: Repeated request

- **WHEN** the same add request is made twice
- **THEN** the second SHALL be a no-op rather than spawning a second instance of that agent

### Requirement: The pod's secrets file self-heals from the vault

The vault is the source of truth and the in-pod secrets file is a materialisation of it. The control
plane SHALL verify that file exists on a running pod that has secrets, and restore it when it does
not — regardless of what the pod's status has or has not done.

Restoration MUST NOT be conditioned on a status TRANSITION. An image update recreates the instance
from a fresh root filesystem, destroying the file, and takes the pod running → running — so a
transition-gated restore is skipped at precisely the moment it is needed. A pod then runs
indefinitely with no secrets: its scheduled work fails, and it reports to its owner that the secrets
are gone when they are safe in the vault (observed 2026-09-07).

A failed restoration MUST be logged as an error and MUST NOT be swallowed, and a restoration MUST be
recorded on the pod's timeline — a pod that has been running without its secrets has been failing
silently, and that is owner-visible history. The check SHALL be throttled and SHALL be skipped
entirely for pods that have no secrets.

Every process that runs the reconcile sweep MUST be configured with the secret vault, and a process
that is not MUST say so rather than skipping the repair in silence. Shipping the restore without the
vault made it a no-op everywhere it actually ran: the fix was deployed and correct, and the pod
stayed broken (2026-09-07).

#### Scenario: An image update destroys the file

- **WHEN** a running pod with secrets is recreated and its secrets file is absent
- **THEN** the next reconcile SHALL restore it from the vault and record the restoration

#### Scenario: A healthy pod

- **WHEN** the file is present, or the pod has no secrets at all
- **THEN** nothing SHALL be pushed, and a pod with no secrets SHALL NOT be probed

### Requirement: A frozen pod becomes a visible, alerted event

When a pod's VM is running but its agent has not answered for 10 minutes, the control plane SHALL record
a `pod_unresponsive` event on the pod's timeline, once per episode; when the agent answers again it SHALL
record `pod_responsive_again`. Ops is alerted at once only where the provider cannot force-restart (self-host);
elsewhere the restart below decides (ops-alert-noise, 2026-12-02: "FROZEN" then "answers again" a minute later
was noise). A recovery line is sent only after an alert went out for that freeze and it lasted over 30 minutes.
Rationale: on 2026-09-29 three frozen guests showed "resuming…" for hours with no error and no alert.

#### Scenario: A frozen guest
- **GIVEN** a pod whose VM runs and whose agent never answers
- **WHEN** 10 minutes pass
- **THEN** exactly one `pod_unresponsive` event SHALL be recorded, and an ops alert only without a forced restart

### Requirement: A frozen pod is restarted once, then the owner is told

A pod frozen for 10 minutes (VM running, agent silent) SHALL be force-restarted ONCE through the provider
(`incus restart --force`) — inside the global admission gate, only when the box-health read is healthy,
at most once per pod per 2 hours, and at most 3 times in a row without an answer from the pod in between (counted
from the event log; then ops is alerted once, the pod is left alone until it answers, and it no longer counts
as a frozen pod below) — and a `pod_auto_restarted` event SHALL be recorded; it is NOT
alerted on its own but listed in the 08:00 UTC daily digest. When 3 or more pods are frozen at once the box
itself is sick (an incusd outage): nothing SHALL be restarted; the box watchdog owns that. Whenever Podway does
NOT restart a frozen pod (box sick or unhealthy, or frozen again within 2 hours of its restart) ops SHALL be
alerted once per freeze with the reason. If the pod still does not answer 10 minutes after the restart, a
`pod_still_unresponsive` event SHALL be recorded, ops alerted, and the owner emailed ("<pod> stopped
answering"; Open the pod), at most once per pod per 24 hours. A provider without a forced restart
(self-host) only reports. Rationale: on 2026-12-01 a pod stayed frozen on "Resuming…" after the overload
until ops restarted it by hand an hour later.

#### Scenario: Frozen on a healthy box
- **GIVEN** one pod frozen for 10 minutes and a healthy box
- **THEN** it SHALL be force-restarted exactly once; still frozen 10 minutes later, the owner SHALL be
  told once and no second restart SHALL happen within 2 hours

#### Scenario: Many pods frozen, or the box unhealthy
- **WHEN** 3 or more pods are frozen at once, or the box-health read is unhealthy
- **THEN** no pod SHALL be restarted, and ops SHALL be told once per freeze why not

### Requirement: Possible-abuse usage alerts

For each running pod, the reconcile loop SHALL sample the host-measured CPU time and the bytes the VM
sent. It SHALL send an ops alert naming the pod (and record a `pod_usage_alert` event) when CPU use is at
least 80% of the pod's vCPUs over 30 minutes (mining, or a pod hogging the box's CPU; it was 90% over 2 hours
before box CPU isolation, 2026-12-14), or when the pod sent at least 5 GiB in 1 hour (e.g. spam).
Each pod and kind SHALL alert at most once per 24 hours. It SHALL only alert, never throttle or suspend:
the owner decides. A counter reset (VM restart) SHALL NOT produce an alert.

#### Scenario: A pod mines cryptocurrency
- **GIVEN** a running pod at near-100% CPU
- **WHEN** 2 hours pass
- **THEN** exactly one ops alert names the pod, its owner and a link to the admin pod page

### Requirement: App watch — Podway checks app pods, restarts a down app, and tells the owner

The gateway SHALL check every running app pod (an env with an `app.manifest`) whose `app_watch` is on
(default on; the owner switches it per pod in Settings → Watch app) every 5 minutes, in the pod as `dev`,
using the app's own compose project from its `app.manifest`: the app page answers (no answer or a 5xx is
down), no container is restarting/dead/paused/crashed, and the home disk is under 90%. Two failed checks
in a row SHALL trigger the safe fix (unpause, start missing, restart the stack; data volumes kept), a
re-check, ONE email to the owner (what broke, what was done, back or not), and a message that wakes the
agent to find the root cause. A restart that did not fix it SHALL send one "back up" email on recovery.
A full disk SHALL warn (email + agent message) at most once a day and never restart. An open incident
(`pods.app_down_since`, cleared on recovery) and the last disk warning (`pods.app_disk_warned_at`, claimed
with a conditional update before the email) are durable, so a gateway deploy during an outage SHALL NOT
restart the app again or repeat the "down" or disk email; only the failed-check count is in memory.
Its emails SHALL mention the AI admin only when an agent is signed in on the pod (pod row `authed_at`).

App watch SHALL NOT run compose on a pod without `~/.podway-setup-done`. While the first setup runs the app
is not down (no email), and the automatic app update waits. A setup that failed, with an app that does not
answer, SHALL be reported as down
once, saying that a pod restart runs setup again, and the app SHALL NOT be started: setup stopped it so that
no stranger becomes its admin. The owner's "Restart app" refuses for the same reason.

#### Scenario: A first deploy pulls its image for 30 minutes

- **WHEN** the app page does not answer because the first setup is still pulling the image
- **THEN** app watch does nothing (its `compose up` beside the deploy's own ended the deploy with a container
  name conflict on 3 Open WebUI pods, 2026-12-20)

#### Scenario: A hung app is restarted and the owner is emailed

- **WHEN** an app pod's page stops answering for two checks in a row
- **THEN** Podway restarts the app, re-checks, emails the owner "<App> was down — Podway restarted it",
  and messages the agent to find the cause; no further email while it stays healthy

#### Scenario: A gateway deploy during a long outage

- **WHEN** an app is still down after Podway's restart (incident open) and the gateway is redeployed
- **THEN** the new gateway does not restart the app or email "down" again; the owner gets one "back up"
  email when it recovers

### Requirement: Automatic app updates — Podway applies a SAFE app version weekly, without the agent

The gateway SHALL, once a week per running app pod whose `app_auto_update` is on (default on; the owner
switches it per pod in Settings → Automatic app updates, next to Watch app), in the owner's 01:00–02:00
local hour (`night_update_tz`, UTC when unknown — clear of the 03:00–05:00 pod-image night update), run
the app engine's `check-upgrade` in the pod as `dev` (`~/work/bin/app-admin.sh`). Only on `ADVICE: SAFE`
SHALL it run `safe-upgrade <image:tag>` with the image the advice names (a plain image reference only);
RISKY, WAIT, REVIEW, UNKNOWN and UP TO DATE SHALL be logged and nothing else. It SHALL NOT run while the
pod is not running, is updating, resizing or queued for an update, or while the app is down (app watch
counts a failed check, or a fresh health check fails). The last check time is stored on the pod
(`app_update_checked_at`) and written BEFORE the upgrade, so a gateway restart never repeats it that week.
While the upgrade runs, app watch skips the pod. Per result: upgraded (exit 0) → one email "<App> updated
<old> → <new>"; rolled back healthy (3) → one email "<App> update to <new> failed its health check —
rolled back to <old>, nothing lost" and an agent message; pull failed (2) → log only; rollback unhealthy
(4) → email, ops alert and agent message; any other result (e.g. the 30-minute wait ran out) → ops alert
only. Each upgraded / rolled-back / failed result SHALL record an `app_auto_update` pod event (meta
`result`, `from`, `to`) shown on the activity timeline. Cloud only: app envs do not exist on self-host,
and the self-host `serve` daemon runs no app watch or auto-update timer (the row only renders for app pods).

#### Scenario: A settled patch release is applied at night
- **WHEN** an app pod's weekly check says `ADVICE: SAFE` for 5.38.0 while it runs 5.37.0
- **THEN** Podway runs `safe-upgrade` (snapshot first), the app passes its health check, and the owner gets
  one email "Gatus updated v5.37.0 → v5.38.0"; the same night's later passes do nothing

#### Scenario: A new major version waits for the owner
- **WHEN** the check says `ADVICE: RISKY` (or WAIT / REVIEW)
- **THEN** nothing is upgraded and no email is sent; the agent's weekly report still covers it

#### Scenario: The new version fails its health check
- **WHEN** the upgraded app does not come up healthy and the engine rolls back (exit 3)
- **THEN** the app runs the old version with its data, and the owner gets one "rolled back … nothing lost" email;
  the email mentions the AI admin (and Podway messages it) only when an agent is signed in on the pod
- **AND** Podway SHALL NOT try that version on that pod again (it waits for a newer SAFE version)

### Requirement: Custom-domain certificate watch

The gateway SHALL, daily, complete a real TLS handshake with every active custom domain and email the
owner (at most once a day per domain) when the certificate is invalid, expired, or has under 14 days left
(Fly renews ~30 days ahead, so this means renewal failed). The last warning is durable
(`custom_domains.cert_warned_at`, claimed with a conditional update before the email, cleared when the
certificate is fine), so a gateway deploy SHALL NOT re-send it within the day.

#### Scenario: Renewal failed

- **WHEN** an active custom domain's certificate has 3 days left
- **THEN** the owner gets one email that day naming the domain and what to do — also across gateway
  deploys that day; none once it renews

### Requirement: Custom-domain uptime — Podway opens each live domain from outside

The gateway (cloud only) SHALL, every 5 minutes (`PODWAY_DOMAIN_UPTIME_MS`, 0 = off), GET
`https://<domain><path>` for every `active` main custom domain (no `redirect_to`) of a `running` pod, with a
10 s budget for the whole answer (headers and body), redirects not followed. `<path>` is the owner's
cockpit setting (`custom_domains.uptime_path`, default `/`); `uptime_expect_status`, when set, is the only
healthy status. A check is unhealthy on no answer in 10 s, a status outside 2xx/3xx (or not the expected
one), or an answer slower than 5 s. Checks run at most 4 at a time and a round still running when the next
is due is skipped, never stacked. Per-domain state (last check, failure run, open incident, 24 h history)
is `custom_domains.uptime`, so a deploy continues it.

- 2 unhealthy checks in a row SHALL open an incident: an `uptime_down` pod event (a cockpit banner until a
  later `uptime_up`) and one owner email — at most one per pod per 24 h, gated on an emailed `uptime_down`
  in `pod_events` (durable across deploys). Email: what failed, since when (owner's timezone), one action.
- The first healthy check SHALL close it with an `uptime_up` event, and a "back up" email only when the
  owner was emailed about it and it lasted over 10 minutes.
- When >= 3 checked domains, or >= 2 that are at least half of those checked, fail in the same round, it is
  a platform problem: that round SHALL NOT open or close any incident or email any owner, and ONE ops alert
  (`opsText`, with a "What to do:" line) goes out per episode, plus a resolved line when it lasted > 30 min.
- The cockpit Settings tab SHALL show an "Uptime" row under a live custom domain: last check status and
  response time, 24 h uptime %, when it was checked, an open incident, and the checked address; "Check
  path…" sets the path and expected status (validated: starts with `/`, no spaces; status 100–599).

#### Scenario: The site is down

- **WHEN** dedistock.com answers in 7.1 s on two checks in a row while other domains are fine
- **THEN** the owner gets one "dedistock.com is down" email, the cockpit shows a banner and a red "Down"
  tag; a second incident the same day is on the timeline with no email

#### Scenario: The gateway is the problem

- **WHEN** 4 of 6 domains fail the same round (2026-12-03 05:00–06:45Z: the gateway was CPU-throttled)
- **THEN** no owner is emailed, no incident opens, and ops gets one alert naming the gateway

### Requirement: Certificate failures are logged, and DNS is re-checked while verifying

Certificate calls to the edge (issue, state) SHALL never fail a domain on a transient error, but SHALL
log every failure (`custom_domain_cert_issue_failed` / `_state_failed` with the host and the error); "no
certificate yet" is not a failure. The poller SHALL re-check DNS for a `verifying` domain on every pass,
so records changed back (e.g. an A record pointed at the old host) turn it into an `error` with the reason,
instead of "Verifying" forever. The web and gateway apps' `FLY_API_TOKEN` SHALL be a token that can manage
certificates on the edge app (`PODWAY_DOMAIN_EDGE_APP`, default `podway-gateway`). (2026-10-18: a token
that could not see the gateway app left every domain on "Verifying" for weeks, with no error shown.)

#### Scenario: A token that cannot see the edge app
- **WHEN** the edge answers "Could not find App"
- **THEN** the gateway log shows `custom_domain_cert_state_failed` with that message, and the domain stays
  verifying (not an owner-facing error)

### Requirement: A stuck certificate says why

While a `verifying` domain's certificate is pending, `refreshCert` SHALL read the edge's validation errors
(Fly GraphQL `certificate.validationErrors`, read-only) and store one owner-facing reason in
`custom_domains.error`, and clear it when the edge reports none or the certificate is issued. The domain
SHALL stay `verifying` and the poller SHALL keep trying. An unreadable reason is logged
(`custom_domain_cert_reason_failed`) and keeps the last one. For a `CAA_*` code the reason SHALL say to
delete the CAA records the owner added at their DNS provider or to add the exact value, which goes on a second
line of its own so the page can offer a copy button. Any other code SHALL show the edge's message as plain
text. The hosting provider SHALL NOT be named, except inside the value to copy. The domain page and the
Settings row show the reason. (2026-12-22: a domain sat on "Being issued" while the edge already reported
`CAA_RECORD_MISSING_FLY`.) Self-host has no custom domains and no issuer, so nothing changes there.

#### Scenario: Hand-made CAA records block the certificate
- **WHEN** the edge reports `CAA_RECORD_MISSING_FLY` for a verifying domain
- **THEN** the domain page says to delete the CAA records or add the shown value, the domain stays verifying,
  and once the records are gone the next poll makes it live and clears the reason

### Requirement: A new domain waits for DNS before it is an error

When a DNS check finds a custom domain's records missing or not pointing at the edge, `verify` SHALL keep the
domain `pending` (no error) while it is under 60 minutes old (`DNS_WAIT_MS`) and has never verified. Only
after that, or once it had verified and its records then broke, SHALL it become `error`, with an error that
names the record and how to fix it (e.g. "Your CNAME isn't pointing to us. Check that the CNAME below is
saved with this exact Name and Target. On Cloudflare, set it to DNS only."). A certificate failure is an
`error` at once. The gateway poller re-checks `pending` domains every minute, the open wizard every 15 s.
(2026-12-13: a creator saw a red "CNAME isn't pointing to us yet" on video; it went live 2 minutes later.)

#### Scenario: Records not there yet, then still not there an hour later
- **WHEN** the owner adds `pod.example.com` and the first checks find no CNAME
- **THEN** the domain stays `pending` with no error; checked again 61 minutes after it was added, it is
  `error` with the CNAME reason and fix

### Requirement: Custom-domain DNS is read from the authoritative nameservers

Domain verification SHALL query the zone's authoritative nameservers directly (the zone is the first name,
walking up from the queried one, that has NS records; cached in memory for 5 minutes), not the host's
caching resolver, and SHALL fall back to the system resolver when that path fails (no zone, no nameserver
address, timeout, refusal). An authoritative "no such record" is the answer, not a reason to fall back.
(2026-10-28: the first check ran before the owner made the records, the caching resolver kept that
"not found" for the zone's 30-minute negative TTL, and a correctly set-up domain sat unverified.)

#### Scenario: Records created after the first check
- **WHEN** the owner adds a domain, Podway checks it at once (nothing there yet), and the owner then creates the records
- **THEN** the next poller pass sees them, regardless of any cached negative answer

### Requirement: Owner and agent are told when a domain goes live

When the background poller moves a custom domain to `active`, the gateway SHALL email the owner once
("<host> is live": it serves <pod name> over HTTPS, with a link to the pod's domain page) and send the
pod's agent one platform message that the domain is live and nothing more is needed. Both are
best-effort and independent; neither can change the domain. A domain the owner activates with Re-check in
the wizard sends neither (they are watching it). Cloud-only: the poller runs only where the edge is configured.

#### Scenario: A domain goes live with nobody watching
- **WHEN** the poller finds the certificate issued for a verifying domain
- **THEN** the owner gets one email and the pod's agent one message; the next pass sends nothing

### Requirement: Every custom-domain removal is recorded

Every removal of a custom domain (`CustomDomainService.remove`, which `removeForPod` also uses when a pod
is deleted) that actually deletes a row SHALL write a `pod_events` row of type `domain_removed` with meta
`{ hostname, by, at }` (`by` = the removing user's id, or `pod_deleted`), log a structured
`domain_removed` line, and send an ops alert "Custom domain removed: <hostname> from pod <name> (<slug>)
by <owner name | pod deleted>". The event shows in the pod's Activity tab. Recording is best-effort: a
failure is logged and never undoes or blocks the removal. (2026-11-29: school.mgorsky.net's domain and
certificate disappeared with no record of who or when.)

#### Scenario: The owner removes a domain
- **WHEN** the owner removes app.acme.com from their pod
- **THEN** the pod's events gain `domain_removed` with that hostname and the owner's id, and ops gets one alert naming the owner

#### Scenario: A pod is deleted
- **WHEN** a pod with a custom domain is deleted
- **THEN** the event's `by` is `pod_deleted` and the alert ends "by pod deleted"

### Requirement: App admin log, weekly upkeep and report

Every app pod's engine (`app-admin.sh`) SHALL keep `~/work/admin-log.md`: each deploy, snapshot, upgrade
(and rollback), restore, upkeep, and each change the agent logs with `app-admin.sh log`, with time, why
and how to undo it. `upkeep` SHALL reclaim only rebuildable space (dangling images, build cache,
snapshots past the newest 10 and older than 14 days) and VACUUM ANALYZE Postgres; `report` SHALL print
health, version, snapshots, disk and the week's changes. `upkeep` runs unattended: no prompts, each
step best-effort (a failed VACUUM is logged, not fatal), exit 0 unless the app dir has no `app.manifest`.
First deploy SHALL register two durable `podway schedule` jobs, each only when missing (a re-run never
doubles them): "App upkeep" (id `app-upkeep`, Mondays 04:00 UTC), an EXEC job running
`APP_ADMIN_DIR=~/work ~/work/bin/app-admin.sh upkeep` that the pod-agent runs itself, so upkeep happens on
every app pod with or without a signed-in agent and alerts only on failure; and "Weekly app report"
(Mondays 09:00 UTC), a CHAT job that runs report + check-upgrade (NOT upkeep) and sends the owner one
short report with upgrade advice; it never upgrades. App pods launched before the split get the same
state on their next boot or bundle switch: init.sh's `pb_ensure_app_upkeep` (refresh-common.sh) adds
"App upkeep" when no job has its id or name and removes the upkeep step from an unedited old report job.

#### Scenario: Upkeep runs on an app pod with no signed-in agent

- **WHEN** an app pod has no AI agent signed in and Monday 04:00 UTC passes
- **THEN** the pod-agent runs the "App upkeep" script job, and the owner hears nothing unless it fails

#### Scenario: An app pod launched before the split restarts on a new bundle

- **WHEN** its jobs file has only the old "Weekly app report" (with its upkeep step) and the pod-agent restarts
- **THEN** the jobs file gains one "App upkeep" exec job and the report job no longer runs upkeep; a second
  restart changes nothing

#### Scenario: A change is recorded with its undo

- **WHEN** the agent changes an app setting at the owner's request and logs it
- **THEN** `admin-log.md` gains a line with the time, the change, who asked, and how to undo it

### Requirement: Smart updates — upgrade advice before any app upgrade

`app-admin.sh check-upgrade` SHALL read the app's GitHub releases (its `sourceUrl`) and print the running
version, the newer stable releases with their age, and ONE advice line: UP TO DATE; RISKY (a new major —
ask the owner); WAIT (nothing settled yet: a release settles at 7 days, a patch at 2); REVIEW (open
upgrade/regression issues name the candidate — listed); or SAFE (with the exact `safe-upgrade` command).
Releases GitHub flags as prereleases are skipped, except in an app whose `app.manifest` sets
`APP_PLAIN_TAG_IS_STABLE=1` (LibreChat, which flags every release prerelease, stable ones too): there a
plain `vX.Y.Z` tag counts as stable, while a tag with a suffix (`-rc1`, `-beta`) never does. The major,
settling and issue rules apply the same. An app whose `app.manifest` sets `UPGRADE_MINOR_STEP=1`
(Headscale, which must be upgraded "without skipping minor versions") is upgraded one minor at a time:
the candidates are the newer patches of the CURRENT minor while any exist (waiting for them to settle
rather than jumping ahead), else only the releases of the LOWEST newer minor (for `0.x` the second number
is the minor), and every advice line ends "(next step: X.Y.x — one minor at a time)". Apps without the
flag are unchanged. It never changes anything. App kickoffs SHALL run it before any
upgrade and explain the decision to the owner; the weekly app report SHALL include it.

#### Scenario: A brand-new release

- **WHEN** the newest release of the app is 0 days old
- **THEN** the advice is WAIT, and the admin tells the owner it waits for a fix release

#### Scenario: Headscale steps one minor at a time

- **WHEN** Headscale (`UPGRADE_MINOR_STEP=1`) runs `0.29.8` and `0.29.9`, `0.30.1` and `0.31.2` are all settled
- **THEN** the advice is SAFE to `0.29.9`; once on `0.29.9` it is SAFE to `0.30.1`; it never offers `0.31.2`
  until the pod runs `0.30.x`

#### Scenario: LibreChat's stable release is flagged prerelease on GitHub

- **WHEN** LibreChat runs `v0.8.8` and GitHub lists `v0.8.9` (flagged prerelease, 10 days old) and
  `v0.8.10-rc1`
- **THEN** the advice is SAFE for `v0.8.9`; `v0.8.10-rc1` is ignored, a `v1.0.0` would be RISKY, and an
  app without the opt-in still skips every prerelease-flagged release

### Requirement: Fast, quiet restarts — no handoff for an idle agent, a pod-agent that stops at once

Before an update, resize or suspend, the control plane SHALL skip the handoff request when the agent has
been idle at least 3 minutes (nothing in flight: no wait, nothing typed into the owner's chat); a working
agent still gets its full handoff budget, and the T3 Code yield always asks. The pod-agent SHALL exit
within 3 s of SIGTERM (it drops open connections instead of waiting for them), and its unit SHALL cap a
hung stop at 15 s — measured 2026-10-13: a plain stop went from 90 s (systemd's timeout, then SIGKILL)
to 1.8 s.

#### Scenario: Updating an idle pod

- **WHEN** the owner updates a pod whose agent has been idle for 10 minutes
- **THEN** no handoff line is typed, the update starts at once, and the pod stops in a few seconds
