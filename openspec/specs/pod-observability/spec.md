# pod-observability Specification

## Purpose
TBD - created by archiving change pod-observability. Update Purpose after archive.
## Requirements
### Requirement: Unplanned pod incidents are detected and recorded

The platform SHALL detect and record, as typed, severity-tagged events, the unplanned
conditions that affect a pod: an out-of-memory kill, an agent crash or hang, an agent the
watchdog gave up restarting, memory or disk pressure, and provision/update/resize failures.
Out-of-memory detection MUST NOT depend on a signal the pod cannot read: a container cannot read
the host kernel ring buffer (`dmesg`) — even as root — so an OOM kill SHALL be detected from the
cgroup v2 `oom_kill` counter, which IS readable inside the container. An out-of-memory kill SHALL
record the cgroup it occurred in, and — when the source makes them available — the victim process,
its memory, and whether it was the agent (so severity can reflect whether the owner's work was
interrupted); when only the counter is available, agent involvement is instead established via the
restart-attribution path below.

#### Scenario: An out-of-memory kill is detected and recorded

- **WHEN** the out-of-memory killer terminates a process on a pod
- **THEN** an `oom_killed` incident SHALL be recorded — with the victim process and memory state
  where the source provides them, otherwise the cgroup the kill occurred in — and IF the agent
  died, the resulting restart SHALL be attributed to out-of-memory rather than left as an
  unexplained repair

#### Scenario: A single kill is recorded once, not once per cgroup level

- **WHEN** one out-of-memory kill increments the cgroup v2 `oom_kill` counter at multiple levels of
  the hierarchy (the counter propagates to every ancestor cgroup)
- **THEN** the kill SHALL be recorded ONCE, attributed to the most-specific (leaf) cgroup where it
  landed — NOT once per ancestor level (which would surface as a burst of near-duplicate incidents);
  genuinely distinct kills in separate subtrees SHALL remain separate incidents

#### Scenario: Dismissing an OOM banner clears the whole cascade

- **WHEN** the owner dismisses an OOM incident banner on a pod whose single kill was recorded as
  several `oom_killed` events at the same instant (a pod predating the once-per-kill fix)
- **THEN** all sibling `oom_killed` events from that kill (same pod, same moment) SHALL be dismissed
  together, so the banner does not resurface a sibling on reload — while a genuinely distinct later
  kill SHALL remain undismissed. A benign non-agent kill's banner SHALL read calmly (the agent kept
  running) and SHALL NOT surface the raw cgroup name to the owner

#### Scenario: A supervised process restart is a calm, NAMED incident

- **WHEN** the pod's supervisor restarts a dead non-agent process (the dev server or a
  `podway startup` command) — see pod-boot's supervision requirement
- **THEN** the owner SHALL see a calm (non-critical, non-restart-causing) incident naming the
  process by the owner's own slug (or "dev server"), saying it was restarted automatically — with a
  resize recommendation when the death was attributed to out-of-memory

#### Scenario: Pod-reported health is sanitized at the trust boundary

- **WHEN** the control plane reads a pod's self-reported health (which the pod, running untrusted
  code, fully controls) and turns it into events, dashboard data, or a critical alert
- **THEN** the fields SHALL be bounded and sanitized at the boundary (pre-Alpha security M2): array
  sizes capped, string fields length-capped with control characters stripped, numeric fields
  (including the OOM dedup key) coerced into a finite range, and booleans coerced — so a hostile pod
  cannot inject into logs/render, bloat storage, forge severity, or poison the OOM dedup key

#### Scenario: Memory pressure warns before a kill

- **WHEN** available memory on a pod falls below the warning threshold
- **THEN** a `memory-low` (or `memory-critical`) issue SHALL be raised, so the pod is flagged
  before a kill happens, not only after

#### Scenario: Live memory pressure surfaces on the dashboard as a size-up hint

- **WHEN** a reachable pod is thrashing — the metrics sampler reads a non-trivial kernel PSI
  memory-pressure figure (`/proc/pressure/memory`, "some" avg over the recent window)
- **THEN** the sampler SHALL include a `memPressurePct` field on the live metric sample, which the
  pod-agent live response, provider `PodHealth`, and control-plane `PodLiveSignals` SHALL carry
  through unchanged, so the dashboard pod card can show a "low on memory · size up" hint at or above
  a small threshold — a usable-but-slow pod (swap in use, high PSI) is flagged, not only an
  already-killed one. When the figure is absent or unreadable the field SHALL default to 0 (no hint),
  never blocking the sample.

### Requirement: A pod whose machine stops on its own is started again and reported

When the reconcile sweep finds a pod the record says is `running` but whose machine is stopped, and no
update/resize owns it and the owner did not suspend it (suspend writes the status itself), the pod crashed —
for example the box's OOM killer stopped its VM. The gateway SHALL start it again (status `waking`), record a
`pod_crashed` event ("Stopped unexpectedly — Podway started it again"), and alert ops. It SHALL restart a pod at
most 3 times an hour; after that it SHALL only alert, so a pod that keeps dying is not thrown back at a full box.
Before this, the sweep only relabelled the pod "suspended": ogo.co.il prod sat down for 77 minutes with no alert
(2026-11-15). Self-host behaves the same (a container stopped outside `podway` is started again).

#### Scenario: The box kills a running pod
- **WHEN** a running pod's VM is stopped by the host and the next sweep sees it stopped
- **THEN** the pod SHALL be started again within that sweep and ops SHALL get one alert saying so

#### Scenario: A pod keeps dying
- **WHEN** the same pod stops on its own a fourth time within an hour
- **THEN** the gateway SHALL NOT start it, SHALL leave it `suspended`, and SHALL alert that it was not restarted

#### Scenario: The owner suspends a pod
- **WHEN** the owner suspends a running pod
- **THEN** the sweep SHALL NOT treat it as a crash

### Requirement: An agent restart the owner did not cause is explained to them, in the session

Any restart of a pod's agent that the owner did not personally initiate SHALL be explained to
the owner **in the agent session** — the channel the owner actually uses — not only in a web
UI they may never open. The explanation SHALL be delivered as part of the agent's resume after
the restart, attributed as a platform notice (so it reads as fact, not the agent's
speculation), and SHALL cover restarts caused by a planned admin action (image update or
resize) as well as unplanned ones. A restart SHALL never appear to the owner as an unexplained
disappearance of their session. The same events SHALL also be recorded in the cockpit.

#### Scenario: An OOM restart is explained in the agent session

- **WHEN** the agent is restarted because the pod ran out of memory
- **THEN** the resumed agent SHALL receive an attributed platform notice that the pod ran out
  of memory and was restarted, phrased so it relays this to the owner and can recommend the fix

#### Scenario: A repeated restart does not repeat the same notice every time

- **WHEN** the same restart-causing incident recurs on a pod within the dedup window
- **THEN** the cause SHALL be stated once and escalated in wording on recurrence, not restated
  identically on every resume

#### Scenario: A planned admin update is not a mystery

- **WHEN** an admin action (update or resize) restarts the owner's pod
- **THEN** the owner SHALL be told, in the session, what happened, so the restart is
  attributable rather than mysterious

### Requirement: One cockpit card per process

When the live health strip shows the dev server's "keeps crashing" card, the incident banner SHALL NOT also
show "your dev server was restarted" for it: the live card is the current state.

#### Scenario: A crash-looping dev server
- **WHEN** the dev server is both restarted and then backed off
- **THEN** the cockpit SHALL show only the live card for it

### Requirement: Owner problems go to the owner, agent problems go to the agent

Pod alerts SHALL be split by who can act (alerts option B, owner 2026-11-15, after crypto sail club's
`t01-shadow` job produced a red card, a yellow "recovered" banner and a bug report for a job that only
its agent could fix). A background job the agent added (`repair-gave-up:startup:<slug>`, any slug but
`dev-server`) is an AGENT problem; it SHALL be classified from the issue id alone, so a pod on an older
bundle that still reports it as critical is treated the same.

For an agent problem:
- the Control tab SHALL show nothing and no incident banner SHALL appear: the watchdog's restart of the job
  (`pod_repaired`, target `startup:<slug>`) is an info timeline line, not a banner, and it is not paged to
  ops as "agent not running";
- the agent SHALL get ONE pod message from `podway` (the existing agent-messaging path, routed on
  reconcile) naming the job, its exit code, its log, and the exact `podway startup restart` /
  `podway startup remove` commands. Its message id is the dedupe key: built from the issue's `since` (when
  the job's failing episode began — held through flapping, reset only after the job stayed up 10
  minutes), so the agent is told once per problem and again only if it recurs after a real fix; a pod on
  an older bundle (no `since`) is told at most once per UTC day;
- Admin › Pod health SHALL show it as a quiet grey row: "<job> keeps exiting · Claude was told · <time
  ago> · nothing for you to do", with no fix button, and no Admin-tab dot;
- no automatic platform bug report and no owner email.

A repair the owner ran through doctor (`pod_repaired` with `by: doctor`) is planned: an info timeline line,
never "your agent stopped unexpectedly". History stays in the Activity timeline. Self-host behaves the same:
the web app, the pod-agent and the reconcile that routes the message are shared by both editions.

#### Scenario: An agent's job exits at once
- **WHEN** a `podway startup` job keeps exiting and the watchdog backs off
- **THEN** the Control tab SHALL show no card, no banner SHALL appear, the agent SHALL get one pod message,
  and Admin › Pod health SHALL show a grey "Claude was told" row

#### Scenario: The job flaps
- **WHEN** a recovery respawn keeps the job up for a moment and it exits again, over many reconciles
- **THEN** the agent SHALL still have exactly one message about it

#### Scenario: An older bundle
- **WHEN** a pod on an older bundle reports `repair-gave-up:startup:<slug>` as critical
- **THEN** the cockpit, the dashboard card and the ops alert SHALL treat it as an agent problem

### Requirement: The cockpit activity timeline reads as distinct, self-explanatory lines

The cockpit's activity timeline SHALL present events as plain-language lines that a person can act
on, with no raw event slugs and no line that merely repeats another. Specifically: every line SHALL
be human English (an unmapped type is de-underscored, never shown as `some_slug`); an event that
names an actor SHALL name it (an added agent says **which** agent; a toggled setting says on or
off); a secret access SHALL read calmly and name the variable ("Viewed `<KEY>`", not "revealed the
value of"). ONE physical restart SHALL occupy exactly ONE line: the reconciler's echo of a machine
bounce (a reconciled "Restarted" and its "Back online" tail) SHALL NOT add lines when an explicit
cause (update or resize) already names it, and SHALL collapse to a single line when it is a
spontaneous reboot. A run of ADJACENT identical lines SHALL collapse to one line carrying a count.

#### Scenario: An update is one line, not three

- **WHEN** an owner update restarts the pod (emitting the explicit `updated` plus the reconciler's
  reconciled `suspended` and `running` echo)
- **THEN** the timeline SHALL show a single "You updated this pod and it restarted" line, and the
  reconciled "Restarted"/"Back online" echo SHALL NOT appear as extra lines

#### Scenario: A spontaneous reboot is one line

- **WHEN** the pod restarts with no owner update or resize nearby
- **THEN** the timeline SHALL show a single "Restarted" line (its "Back online" tail suppressed)

#### Scenario: An added agent is named

- **WHEN** an `agent_added` event is shown
- **THEN** the line SHALL name the agent (e.g. "Codex was added to this pod")

#### Scenario: Repeated identical accesses collapse

- **WHEN** the same secret is viewed several times in a row (each access is audited)
- **THEN** the timeline SHALL show one "Viewed `<KEY>`" line carrying a count (e.g. "6×"), while the
  underlying audit rows are preserved

### Requirement: The agent can point the owner to its pod's cockpit

A recommended action SHALL include a direct link into the pod's cockpit so the owner can act
in one click rather than being told to "find the dashboard". To make this possible, the agent
SHALL know its own pod's cockpit URLs (the pod's cockpit base and the relevant deep-links, such
as resize/settings), exposed through the pod's metadata and the in-pod `podway` CLI.

#### Scenario: A resize recommendation is one click

- **WHEN** an incident recommends resizing the pod
- **THEN** the notice SHALL carry a direct link to the pod's resize/settings page in the cockpit

#### Scenario: The agent knows where its pod lives

- **WHEN** the agent needs to point the owner at the pod's cockpit (for a secret, a setting, a
  resize)
- **THEN** the pod's cockpit URL SHALL be available to the agent from its own pod metadata,
  without guessing

### Requirement: The cockpit shows a pod's activity, not just its current state

The owner SHALL be able to see a reverse-chronological timeline of their pod's lifecycle
events and incidents — not only its current status. A recent unplanned warning or critical
incident SHALL be shown prominently (a banner), with any recommended action available inline
and the incident's time shown. Dismissing the banner SHALL be recorded server-side on the
incident (durable and cross-device): a dismissed incident SHALL NOT re-appear on any device
or reload, while a NEW incident still surfaces. Dashboard state SHALL reflect the database,
not per-browser storage.

#### Scenario: The owner follows their pod's history

- **WHEN** the owner opens their pod's activity view
- **THEN** they SHALL see its recent events and incidents in order, each with a plain-language
  description and severity

#### Scenario: A dismissed incident stays dismissed everywhere

- **WHEN** the owner dismisses an incident banner and later reloads, or opens the pod on
  another device
- **THEN** that incident's banner SHALL NOT re-appear (the dismissal is recorded on the
  incident, server-side), though a newer incident SHALL still be shown

### Requirement: Admins are alerted to critical incidents across the fleet

The platform SHALL surface incidents to admins in a fleet view and SHALL send a Telegram
alert for critical incidents through a dedicated ops channel, separate from growth
notifications. Alerts SHALL be deduplicated so a repeating incident (such as an out-of-memory
loop) produces a single escalating alert rather than a flood. Notification credentials SHALL
be held as deployment secrets, never committed to the repository.

#### Scenario: A critical incident pages the admin, once

- **WHEN** a critical incident occurs (or recurs) on a pod
- **THEN** a Telegram alert SHALL be sent through the ops channel, and repeated occurrences of
  the same incident on the same pod within the dedup window SHALL NOT send a new alert each
  time

#### Scenario: A warning stays in the dashboard

- **WHEN** a non-critical (warning) incident occurs
- **THEN** it SHALL appear in the admin fleet view and the owner's cockpit, but SHALL NOT (by
  default) send a Telegram page

### Requirement: A mid-session auth or remote-control failure is a surfaced incident

A pod whose agent has lost its login or remote-control mid-session SHALL surface that as a health
issue the owner can see in the cockpit and doctor — it SHALL NOT report "everything fine" while the
agent is signed out or its remote session is dead. The issue SHALL be distinct from the credential
file's hard-expiry signal, so a live failure (a refresh that failed while the stored expiry is still
in the future) is caught.

#### Scenario: The cockpit and doctor reflect a live logout

- **WHEN** the agent is signed out mid-session (detected from live signals) even though the credential
  file's hard-expiry has not passed
- **THEN** the cockpit shows the agent as needing re-authentication and doctor reports the issue —
  instead of showing the pod healthy

#### Scenario: A stale "remote control active" is not shown

- **WHEN** remote control has died mid-session
- **THEN** neither the cockpit nor doctor reports remote control as active, so the owner is not misled
  into thinking the remote session works


### Requirement: Ops is alerted when a pod is unhealthy

The gateway SHALL read every running pod's `/healthz` every 15 minutes (`PODWAY_FLEET_HEALTH_MS`; only
when `TELEGRAM_OPS_*` is set) and SHALL send ONE ops Telegram message when a pod newly shows: Claude's
Remote Control `down` (auto-restore gave up; Codex is not counted), a dead agent or session (2 sweeps
in a row; includes an agent exited to a bare shell, `agent-dead:*`, and one that did not come back after
an update, `post-update-down:*`), scheduled jobs held back more than 2 hours (`jobsOverdueMs`) — only when the
pod also reports its `job-held` issue, whose title (the job's name and why) the alert quotes — a disk with
under 500 MB free (home or system, from `usage`; a pod-agent without `usage` falls back to its critical disk
issues — above 500 MB the pod's own gc/trim copes, and the same pods paged every few hours), an agent stopped at a
prompt it cannot answer itself (`agent-menu-stuck:*`, e.g. a permission prompt — one sat 37 hours unseen on
test:1, 2026-11-14), a failed scheduled job whose one-line notice has waited over 30 minutes to be typed
into the agent (`job-alert-held`, raised by the pod itself; first sweep), or a pod-agent that does not answer (2 sweeps). It SHALL
send at most ONE alert per pod per problem per 24 hours, durably (an `ops_alert` pod event, meta.key; a gateway restart or
a problem that clears and comes back does not page again), SHALL send a "resolved" message only for an alert it sent
whose problem lasted over 30 minutes, and SHALL NOT resolve anything while the pod does not answer. Pods are named by
their owner-given name, slug in brackets. Every ops alert (fleet health, frozen, crash, abuse, incident, app
auto-update, custom domain, web crash, the daily digest) SHALL end with ONE plain "What to do:" line ("Nothing — …"
when Podway handles it) and no runbook paths: the owner reads them on a phone (ops-alert-noise, 2026-12-02). Older images without `jobsOverdueMs` skip that check. Held-back jobs SHALL NOT alert while no agent on the pod
is signed in (`authState.state === "signed-in"`, or `authed` from images without `authState`): only chat jobs
are ever held back, and with no agent they wait for one rather than being overdue.

#### Scenario: Remote Control restore gives up

- **WHEN** a pod's Claude `rcState` becomes `down`
- **THEN** ops gets one message naming the pod and the problem, and no repeat while it stays down

#### Scenario: A flapping disk pages once a day

- **WHEN** a pod's disk drops under 500 MB free, recovers, and drops again 4 hours later, and the gateway restarts
- **THEN** ops gets one message that day, ending with a "What to do:" line

#### Scenario: Jobs overdue without a name stay silent

- **WHEN** a pod reports `jobsOverdueMs` over 2 hours but no `job-held` issue (an older pod-agent)
- **THEN** no alert is sent; with `job-held`, the alert quotes its title

#### Scenario: A chat job on a pod without an agent does not page

- **WHEN** an app pod with no Claude/Codex signed in reports `jobsOverdueMs` over 2 hours
- **THEN** no jobs-overdue alert is sent

#### Scenario: A problem clears

- **WHEN** the same pod reads healthy again
- **THEN** ops gets one "resolved" message


### Requirement: Problems Podway fixed itself go in one daily digest

The gateway SHALL send one ops digest at 08:00 UTC of the last 24 hours: unplanned warn-severity events, plus
the problems Podway fixed by itself — a frozen pod it force-restarted (`pod_auto_restarted`) and a pod that
stopped on its own and was started again (`pod_crashed`, meta.restarted). Those two SHALL NOT alert one by one;
a crashed pod NOT started again (the hourly restart cap) SHALL alert at once, once per pod per 24 hours. An
empty window sends nothing.

#### Scenario: A crash Podway recovered
- **WHEN** a pod stops on its own and Podway starts it again
- **THEN** no ops alert is sent, and the next 08:00 UTC digest lists it under the pod's name
### Requirement: A pod whose health service keeps dying is flagged for a resize

When a pod's `oom_killed` events for `podway-agent.service` reach 3 within 24 hours, the control plane
SHALL record ONE `pod_agent_oom_repeated` event (meta: kills), at most one per 24 hours, classified as a
critical unplanned incident with a resize action, and alert admins like any critical incident. Cloud
only: self-host has no control-plane incident path. Kills of other processes SHALL NOT count.

#### Scenario: The pod-agent is killed three times

- **WHEN** a pod reports three OOM kills of `podway-agent.service` in one day
- **THEN** one critical "keeps running out of memory — resize it" incident is recorded, and a fourth kill
  that day records no second one

### Requirement: A pod reports its CPU and disk use on /healthz

The pod-agent's `/healthz` SHALL include `usage`: CPU % (busy across all vCPUs, from the sampler's newest
tick — the cgroup quota when the pod is CPU-limited; steal time, which the host gave to other VMs, SHALL NOT
count as busy), RAM used/total in MB (total minus MemAvailable; on a cgroup-limited pod, memory.current minus
inactive_file against memory.max), and disk used/total in MB for `/home/dev` (sampled) and `/` (one statfs
per read; null when unreadable), or `null` before the first sample. Disk SHALL be computed like `df`: total =
used + space available to a normal user (root-reserved blocks excluded), and the `/home/dev/.swapfile` SHALL
be left out of both used and total. The disk-low/critical and memory-low/critical issues SHALL use these same
readings. No new process,
timer or pod-to-host call is added: the backoffice reads it on the fleet health sweep it already makes
(one `/healthz` per running pod, cached 30 s), and the provider bounds every number at the trust
boundary (CPU 0–100, disk and RAM non-negative and finite). A pod-agent
that predates `usage` reaches pods by bundle; until then the field is absent and every view SHALL show
"—", never 0. The same sanitizer SHALL keep `memPressurePct` (bounded 0–100).

#### Scenario: A pod on an older bundle
- **WHEN** a running pod's `/healthz` has no `usage`
- **THEN** its CPU and Disk cells on /admin/pods show "—" and it is in no usage-based view because of them

#### Scenario: A hostile pod reports nonsense
- **WHEN** `/healthz` reports `cpuPct: 1e300` and a negative disk size
- **THEN** the backoffice sees CPU 100% and disk 0, never the raw values

### Requirement: The sampler records per-core CPU

Each metric sample SHALL carry `cpuCores` — busy % (integer, 0–100) per vCPU from the `cpuN` lines of
`/proc/stat`, as the delta since the previous tick — when the pod is NOT under a cgroup `cpu.max` quota
(there `cpuN` is the host's cores and would contradict the per-pod total). The field is optional: the
warm-up tick, a core-count change between ticks, and older pod-agents omit it. The rollup SHALL fold it
to the per-core peak of each bucket, like `cpuPct`, skipping samples that lack it. `/metrics?windowMs=`
accepts any positive window and serves it at the finest tier that covers it.

#### Scenario: A 4-vCPU pod with one busy core
- **WHEN** the sampler ticks while core 0 is busy and the rest idle
- **THEN** the sample's `cpuCores` reads e.g. `[90, 3, 2, 1]` alongside the aggregate `cpuPct`

#### Scenario: A cgroup-limited self-host pod
- **WHEN** the pod has a `cpu.max` quota
- **THEN** its samples carry no `cpuCores`

