# pod-agent Specification

## Purpose
Runs inside each pod and exposes the agent's terminal over a PTY WebSocket bridge with a persistent session that survives reconnects and mirrors across concurrent clients. It drives first-run login-then-handoff and authenticated boot, reports activity, idle, and health, surfaces extractable link signals, and trusts the control-plane boundary by binding internally with no self-authentication, all over a shared wire protocol. It also runs an in-pod scheduler that fires user-defined operations jobs by injecting run turns into the live session on their schedule and tracks each run's lifecycle.
## Requirements
### Requirement: The pod exposes a control socket the platform dials into

The pod-agent SHALL accept a WebSocket control connection that the gateway opens to it, carrying fetch
memory and relay traffic, and SHALL announce it as a control socket immediately on open so the gateway
can tell it apart from a terminal connection. The pod SHALL NOT initiate this connection — the gateway dials the pod, the
pod only answers — so the pod holds no credential for it and there is nothing on the pod to
authenticate to.

Over this socket the pod SHALL accept the fleet's fetch plan (caching it whole, not merging into a
stale copy) and the owner's relay state, and SHALL push its buffered fetch outcomes, clearing the
buffer only after a successful send. A relay result for a request the pod never made SHALL be
discarded rather than delivered.

A malformed or unknown control message SHALL be ignored without dropping the connection, since one bad
frame must not take down the channel that carries everything else.

The control path SHALL be independent of the HTTP fetch-memory endpoints: with the socket unavailable —
a restart, a network blip, or an older pod image with no control endpoint — fetch memory SHALL still
sync over HTTP, only more slowly.

The fetch plan a pod receives SHALL be scoped to its OWNER: the trusted global baseline plus that
owner's own learned verdicts, and NEVER another owner's. A fetch outcome a pod reports SHALL be
attributed to that pod's owner, so an untrusted tenant can only steer its own fetch ladder, not the
whole fleet (pre-Alpha security M1). Where an owner's own verdict and the baseline disagree on the
same (domain, rung), the FRESHER verdict wins, so a plan is never self-contradictory.

#### Scenario: The gateway pushes the fleet plan

- **WHEN** the gateway sends the current fetch plan over the control socket
- **THEN** the pod SHALL cache it for `podway fetch plan` to read

#### Scenario: A tenant's fetch verdict cannot poison another owner's plan

- **WHEN** one owner's pod reports a fetch outcome for a domain
- **THEN** that verdict SHALL appear only in that owner's plan (plus the shared trusted baseline),
  and SHALL NOT be pushed to a different owner's pods

#### Scenario: A relay result for an unknown request

- **WHEN** a relay result arrives whose request id the pod is not awaiting
- **THEN** the pod SHALL discard it

#### Scenario: A malformed control frame

- **WHEN** the gateway (or anything) sends an unparseable frame
- **THEN** the pod SHALL ignore it and keep the connection open

### Requirement: PTY WebSocket bridge

The agent SHALL expose a WebSocket endpoint that attaches a client to a real pseudo-terminal in
the pod. It SHALL stream terminal output to the client, forward client input to the terminal,
and apply client-sent resize (cols/rows) to the PTY.

#### Scenario: Round-trip input and output

- **WHEN** a client connects and sends input `echo hi\n`
- **THEN** the agent SHALL forward it to the PTY and stream back output containing `hi`

#### Scenario: Resize is applied

- **WHEN** a client sends a resize message with cols/rows
- **THEN** the agent SHALL resize the PTY to those dimensions

### Requirement: Persistent session across reconnects

The terminal SHALL run inside a persistent tmux session so a client disconnect does not end the
work, and a later connection re-attaches to the same session with its scrollback intact.

#### Scenario: Reconnect resumes the session

- **WHEN** a client disconnects and a new client connects to the same pod
- **THEN** the new client SHALL attach to the existing session and see prior session state

#### Scenario: Multiple concurrent clients mirror one session

- **WHEN** two clients are connected to the same pod at once
- **THEN** both SHALL receive the same terminal output (mirror); grouped/independent views are a
  later capability

### Requirement: An agent starts only when the owner connects it

A pod SHALL run no Claude and no Codex process (the Codex remote-control daemon included) for an agent that is
not CONNECTED: on first boot, after a restart, an update or a bundle switch. An agent is connected when its
credentials file exists — an EXPIRED login included, so the owner keeps the reconnect state — or when the pod's
auth mode is `api-key`, or `setup-token` for Claude. Connected agents SHALL start at boot as before.

The window of an agent that is not connected SHALL be a plain shell with one line that says how to connect it;
`exit` SHALL open a new shell, so the tmux session survives. `/healthz` SHALL report `connected: false` for that
agent, with sign-in state `needs-login`/`never` (absent when the switch below is off).

`/agent/relogin` is the trigger; `/agent/restart` and `/agent/add` on such an agent do the same. Each starts the
login in the agent's own window and answers at once. A second request within 20 s, before the link is there, SHALL
join the running login. While the link is missing the pod-agent SHALL read the login's screen every 0.5 s.

A login nobody finishes SHALL be stopped 15 minutes after its newest link appeared (the link's own life, so no
working link is taken away), but never within 2 minutes of a code or a key reaching it, nor while the pod browser
sign-in runs. The agent then reads as not connected again, and `/agent/input` SHALL refuse a code (409, "expired")
instead of typing it into the shell.

Nothing SHALL treat the missing agent as a fault, start it, or type into its shell: the window, menu, unstick,
context and fail-state watchdogs, the exited-agent probe, the after-update check, the greeter, a repo switch,
autopilot and the scheduler (`--exec` jobs run; agent and chat jobs park; notices wait). An agent that was never
signed in SHALL raise no issue; one that was, and lost its credentials file, SHALL still raise
`agent-needs-signin`. `podway doctor` SHALL report neither its window nor its process.

A web client says `hello` on its terminal socket because it asks for sign-ins itself. For a client that has not said
so within 3 s (an older web app, which waits for a link) the pod-agent SHALL start the primary agent's login.

`PODWAY_AGENTS_ON_CONNECT=0` for the pod-agent, or `"agentsOnConnect": false` in the pod-spec, SHALL restore the
login at boot. With that variable set on the control plane, every pod it creates or updates gets the spec field, and
the next update after it is unset removes it. Cloud and self-host behave the same.

#### Scenario: A pod nobody connected

- **WHEN** a pod boots with no credentials file and nobody opens Connect
- **THEN** no Claude or Codex process SHALL run, the terminal SHALL show a usable shell, and the pod SHALL
  report no issue and no repair for that agent

#### Scenario: The owner opens Connect and leaves

- **WHEN** 15 minutes pass after the sign-in link appeared and no code was sent
- **THEN** the login process SHALL end and the agent SHALL read as not connected

#### Scenario: A code arrives at the last minute

- **WHEN** a code was sent less than 2 minutes ago
- **THEN** the login SHALL NOT be stopped

### Requirement: Onboarding and regular boot flows

With no stored credentials, the agent SHALL start the official CLI's login when the owner connects the agent
("An agent starts only when the owner connects it"), and once credentials exist it SHALL hand off to the
persistent session. On subsequent connections it SHALL boot straight into the agent CLI.

#### Scenario: First run drives login then hands off

- **WHEN** a pod has no CLI credentials and the owner opens Connect
- **THEN** the agent SHALL start the CLI login flow, and once credentials are present SHALL
  transition the client into the persistent session without a manual step

#### Scenario: Remote control is enabled after login even with no kickoff

- **GIVEN** a Claude pod booted without credentials and its environment declares no kickoff prompt
- **WHEN** credentials appear (the user completes login)
- **THEN** the agent SHALL greet the now-authed session to enable remote control, without requiring
  a kickoff respawn — a kickoff-less pod SHALL NOT remain stuck without remote control after sign-in

#### Scenario: Authenticated run boots into the agent

- **WHEN** a pod already has CLI credentials and a client connects
- **THEN** the agent SHALL attach to the persistent session with the agent CLI running

#### Scenario: A first-run onboarding prompt never blocks launch or sign-in

- **GIVEN** the Claude CLI shows a first-run onboarding step (e.g. the v2.1.x theme picker) BEFORE the
  agent is usable or before `/login` reaches its method menu
- **THEN** the pod SHALL not stall on it: the launch SHALL pre-seed the known non-interactive setting
  (the theme) so the picker is skipped, AND the login-drive SHALL also accept such a pre-login prompt
  with its highlighted default — so an authed boot reaches the agent and an unauthed `/login` reaches
  the sign-in URL, rather than sitting on the onboarding screen

#### Scenario: Codex login uses the headless device-code flow

- **WHEN** a Codex login is started with the device-code method
- **THEN** it SHALL start Codex's device-code login (`codex login --device-auth`), which prints a URL
  and a one-time code the user completes from another device — NOT the default browser/localhost flow,
  which cannot complete on a headless pod

#### Scenario: Codex runs unattended, gated by its instructions rather than by prompts

- **GIVEN** the confirm-before-outbound runtime rule is delivered to Codex via its own instructions
  and VERIFIED to load in an authed session (the agent recites it from memory, and the text exists
  only in the assembled instructions file)
- **WHEN** a Codex session launches
- **THEN** it SHALL run without an interactive approval policy, because a pod has nobody at the
  keyboard: an approval prompt there is a permanent stall, not a safety net — an unattended pod that
  woke on an agent message sat forever on "Would you like to run …? 1. Yes"
- **AND** the gate on outbound actions SHALL be the loaded instruction rule (confirm in chat before
  anything leaves the pod), consistent with the containment security model where the disposable pod
  is the blast radius
- **AND** disabling approval prompts while retaining a restrictive workspace sandbox SHALL NOT be used,
  since legitimate work outside the workspace would then fail without a way to escalate

#### Scenario: Codex remote-control sessions receive the same pod permissions as terminal sessions

- **WHEN** the pod-agent or `podway doctor --fix` starts the separate Codex remote-control daemon
- **THEN** it SHALL inherit the persisted pod defaults `approval_policy = "never"` and
  `sandbox_mode = "danger-full-access"` seeded at boot; terminal launch flags alone do not configure
  that daemon, and the managed daemon may discard launcher command-line overrides
- **AND** routine commands SHALL execute without a nested workspace sandbox or a command approval prompt
- **AND** the loaded confirm-before-outbound instruction SHALL continue to govern publishing and other
  external side effects
- **AND** an already running daemon SHALL not be restarted just to apply defaults or invalidate pairing;
  explicitly selected owner config/client/thread permission overrides remain under the owner's control

### Requirement: The auto dev server targets a web app on the preview port, and is skipped for projects that do not serve one

When the workspace declares a `dev` script, the sidecar supervises `pnpm dev` and probes the preview
port (`:3000`) to decide whether it is serving. This model assumes a **web** dev server. It SHALL be
skipped when it cannot apply, so a healthy pod is never reported as failing.

#### Scenario: A mobile (Expo / React Native) project is not supervised on :3000

- **WHEN** the workspace is a native-mobile project — an `expo` dependency, or a `dev` script that
  invokes `expo` / `react-native` / `metro` (Metro serves `:8081` for a device/simulator, never `:3000`)
- **THEN** the sidecar SHALL NOT supervise an auto dev server for it
- **AND** SHALL NOT report a "dev server keeps failing to start" incident for a pod that is actually
  fine — there is simply no `:3000` web preview to run

#### Scenario: A pod that serves its own :3000 opts out durably

- **WHEN** the durable `dev-server-disabled` flag is present (the pod runs its own production server on
  `:3000` via `podway startup`)
- **THEN** the sidecar SHALL NOT also launch `pnpm dev`, so the two never race on the port

### Requirement: Scroll-back through tmux history

The sidecar SHALL accept a `scroll` client message (`lines` > 0 older, < 0 newer, 0 back to live)
and drive tmux copy mode on the session's active pane, replying `scrolled { active }` when the state
changes. Typed input SHALL first return the pane to live (copy mode would swallow it), and a pane
left scrolled back SHALL return to live after 2 minutes without a scroll — the sidecar's own
injections (scheduled jobs, pod messages) type into the same pane.

#### Scenario: Typing while scrolled back

- **GIVEN** the pane is scrolled back into history
- **WHEN** input arrives
- **THEN** the pane SHALL return to live before the input is written, so the agent receives it

### Requirement: Link extraction signal

The sidecar SHALL extract the most recent URL(s) from the terminal using joined-line capture
(so wrapped URLs are recovered whole) and make them available to the client, which resolves a
clicked or tapped piece of a URL to the full one. Rows of a TUI box indented at the URL's own
indent (Claude Code's sign-in box) SHALL be rejoined; a URL cut off by a scroll arrow (`↓`) SHALL
NOT be reported. The sidecar's tmux client SHALL run with `-T hyperlinks` so OSC 8 links (the exact
URL a program marked) reach the web terminal intact (2026-10-22).

#### Scenario: An indented, phone-width sign-in URL

- **GIVEN** Claude's sign-in box on a 43-column pane, every row indented 2 spaces
- **WHEN** the agent extracts links
- **THEN** it SHALL report the complete URL; and when the box cuts the URL off with `↓`, NO URL

#### Scenario: Wrapped URL is recovered whole

- **WHEN** the terminal buffer contains a long URL wrapped across multiple rows
- **THEN** the extracted link SHALL be the complete, unwrapped URL

#### Scenario: A mid-render OAuth URL is not surfaced until complete

- **GIVEN** the sign-in URL is still painting (only its first wrapped row is on screen, so `redirect_uri`
  has not appeared yet)
- **WHEN** the agent captures the sign-in URL for the client
- **THEN** it SHALL NOT surface the truncated OAuth URL, and SHALL keep re-capturing until the URL is
  complete — a partial link that Claude would reject as "Missing redirect_uri" is never presented

#### Scenario: A sign-in URL sliced across TUI rows is rejoined regardless of pane width

- **GIVEN** the login TUI has painted a long OAuth URL as consecutive rows, each cut at the pane
  boundary but SHORTER than the full pane width (so the rows do not "wrap" from tmux's view)
- **WHEN** the agent captures the sign-in URL
- **THEN** it SHALL rejoin the sliced rows into the whole URL (including the trailing `&state=…`) by
  appending following pure-URL rows until one is not — WITHOUT relying on the pane width. A URL that
  happens to be sliced a couple characters short of the pane SHALL still be recovered complete, so the
  sign-in wizard never hangs on "Getting the sign-in link…" (the pane-width-dependent flakiness fixed
  2026-08-25).

### Requirement: Activity and idle reporting

The agent SHALL track terminal activity and expose an idle signal (time since last activity), so
the control plane can decide when to sleep the pod. A configurable idle threshold SHALL be
reported as an idle state.

#### Scenario: Idle after inactivity

- **WHEN** no terminal input or output occurs for longer than the idle threshold
- **THEN** the agent's status SHALL report the session as idle with the elapsed duration

#### Scenario: Activity resets idle

- **WHEN** terminal input or output occurs
- **THEN** the reported idle duration SHALL reset

### Requirement: Health and readiness

The agent SHALL expose a health/readiness signal indicating whether the PTY/session is up, for
the control plane and the provider's `endpoint` check.

The health report SHALL include per-agent state — one entry per CLI the pod hosts (the primary plus
any added agent, derived from the agent-named tmux windows): its window index, whether that CLI's
credentials file exists (`authed`), and whether its remote-control channel is up (`rcActive` —
Codex: daemon running; Claude: session URL captured). This is the truth the cockpit's agent cards
render from; it is derived on the pod, never guessed from pod-level fields.

#### Scenario: Ready when session is up

- **WHEN** the tmux session and PTY bridge are running
- **THEN** the health signal SHALL report ready

#### Scenario: Per-agent state for a dual-agent pod

- **WHEN** a pod hosts Claude (signed in, RC link captured) and an added Codex that has not
  completed its device-code login
- **THEN** the health report SHALL list claude-code as authed with rcActive true, and codex as not
  authed with rcActive false

The health report SHALL also carry the dashboard's live signals: `agentStatus` (the CLI's own
`busy`|`shell`|`idle`|`waiting` state), `agentWaitingFor` (the CLI's "what am I blocked on" detail,
e.g. a blocking dialog), and `appListening` (whether anything is serving the preview port right
now — the same probe the metrics sampler uses, read live without copying the metrics ring).
Consumers MUST treat an ABSENT field as unknown (older image), never as false.

#### Scenario: Live signals for the dashboard card

- **WHEN** the agent CLI reports `busy` and a dev server is listening on the preview port
- **THEN** /healthz SHALL carry `agentStatus: "busy"` and `appListening: true`

### Requirement: No self-auth; trusts the control-plane boundary

The agent SHALL bind to the pod's internal interface and SHALL NOT implement its own end-user
authentication; the authenticated control-plane front door is the security boundary. The agent
SHALL never read or transmit model credentials.

#### Scenario: Binds internally

- **WHEN** the agent starts
- **THEN** it SHALL listen on the pod-internal address (not a public ingress) and SHALL not
  require an end-user credential on the WebSocket itself

### Requirement: Shared wire protocol

The client↔agent messages SHALL be defined as typed messages in `@podway/shared` (at least:
input, resize, output, links, status, exit) so the agent and the web frontend share one
contract.

#### Scenario: Protocol is the shared contract

- **WHEN** the web frontend and the agent are built
- **THEN** both SHALL import the same message types from `@podway/shared`

### Requirement: Expose tmux windows as switchable tabs

The agent SHALL report the pod's tmux windows to connected clients as a `windows` message
(index, name, active, and the agent id for the window that hosts one) whenever the window set
or the active window changes, and SHALL switch the active window on a `select-window` client
message. This lets the web terminal render one tab per window (docs/plans/multi-agent-plan.md,
"cheap-tabs") — tmux remains the multiplexer; the single output stream follows the active window.

#### Scenario: Window list is reported and refreshed

- **WHEN** a client connects, or the tmux window set or active window changes
- **THEN** the agent SHALL send a `windows` message listing each window with its index, name,
  active flag, and (for an agent-hosting window) the agent id

#### Scenario: Selecting a window switches the active tab

- **WHEN** a client sends `select-window` with a window index
- **THEN** the agent SHALL make that tmux window active and report the refreshed window list

#### Scenario: An added agent's window is labelled by its agent

- **WHEN** a second agent has been added (its window is named after the agent id)
- **THEN** the `windows` message SHALL carry that window's agent id, so its tab reads as the
  agent's display name rather than the raw id

#### Scenario: Agent operations target the agent's window, not the active one

- **WHEN** the greeter/remote-control, the kickoff respawn, or a scheduled-job injection acts while
  the user has switched to a different (e.g. shell) window
- **THEN** those operations SHALL target the agent's own window, so typed input and the RC handoff
  reach the agent rather than whatever window is currently active

### Requirement: Resource history reaches back without growing the payload

The pod SHALL keep tiered history — full resolution recently, coarser further back — so history
reaches 30 days while the served payload stays small. Keeping a month at full resolution would ship
tens of thousands of samples on EVERY read; the payload, not disk, is the binding constraint.

The endpoint SHALL serve a requested window at that window's resolution, so a wide view costs coarse
points rather than more of them.

Aggregation SHALL preserve what the history is FOR: rates (CPU, network) keep the bucket's PEAK,
because averaging hides the spike that made someone look; levels (memory, disk) keep the last value,
because the average of a level is a number that never existed; and a bucket containing any agent
activity counts as active. Buckets with no samples SHALL NOT be invented — a gap means the pod was
not running, and zero-filling would turn "suspended" into "running and doing nothing".

#### Scenario: A month of history

- **WHEN** thirty days of samples exist
- **THEN** the total retained SHALL be a few thousand points, not tens of thousands

#### Scenario: A spike inside a folded bucket

- **WHEN** samples in one bucket include a CPU spike
- **THEN** the folded sample SHALL carry the peak, not the mean

#### Scenario: The newest sample

- **WHEN** a sample is taken and compaction runs on the same tick
- **THEN** that sample SHALL still be present

### Requirement: The pod repairs drift from its declared shape

The pod-agent SHALL compare what the pod is RUNNING against what its spec declares — a live session,
and a window per agent in `spec.agents` — and repair differences it can repair, on the same tick that
refreshes windows. The declared set MUST come from the spec, never from the windows that happen to
exist: derived from running windows, an agent whose window died disappears from the very list the
check consults, and the failure it exists to catch becomes invisible (caught in live testing). (never before, or it would "repair" a window that is mid-spawn and fight the boot
sequence).

Repairs SHALL be bounded: at most 3 attempts per target per rolling hour with progressive backoff,
after which the target is reported as given-up rather than retried forever. An infinite respawn is
the dangerous failure here — a CLI that crashes at start would burn the pod, and a user who quit
their agent deliberately would be fighting the machine. A capped target SHALL NOT block repairs of
other targets, and the cap SHALL forgive once the window rolls past.

The pod SHALL report which targets it has given up on, so a surface can say the pod is broken in a
way it cannot fix itself instead of showing a state that reads as "still starting". It SHALL also
report the repairs it recently performed (bounded), so they can become OWNER-visible events — a log
line only an operator with host access can read is not an audit trail for the person whose agent
restarted.

#### Scenario: A declared agent has no window

- **WHEN** an agent listed in `spec.agents` has no window on a live session
- **THEN** the pod SHALL respawn it on the resume path and log the repair

#### Scenario: Repairs are visible to the owner

- **WHEN** the watchdog repairs something
- **THEN** the repair SHALL appear in the pod's event timeline exactly once, however many times the
  pod is reconciled

#### Scenario: Repair is capped

- **WHEN** a target has been repaired 3 times inside the rolling window and needs repair again
- **THEN** the pod SHALL stop repairing it, report it as given-up, and continue repairing other
  targets

### Requirement: The pod reports what is wrong with it

`/healthz` SHALL be readable ONCE for everything a pod reports about itself — its per-agent state,
its issues, the repairs it performed, and what it gave up on. Surfaces SHALL derive from that single
read rather than each fetching the endpoint separately: separate reads of one endpoint can disagree
about a pod at a single moment, and a fleet-wide view multiplies the cost by the number of pods.

`/healthz` SHALL include an `issues` array — a stable id, a severity, a short human title phrased as
the PROBLEM (not the check's name), detail, whether a fix exists, and the agent it belongs to when
applicable — so surfaces can state the problem instead of inferring it from a stuck state.

A passing check SHALL emit nothing: a healthy pod reports an EMPTY array, never a list of green rows.
The pod SHALL NOT invent a problem from a signal it could not read (an unknown disk size is unknown,
not full), and where one problem supersedes another for the same target — "repair gave up" over
"isn't running" — only the stronger SHALL be reported.

Severity is treatment, not drama: `critical` = unusable or about to be, `warn` = degraded and worth
acting on, `info` = worth a report but not an interruption.

#### Scenario: Healthy pod

- **WHEN** every check passes
- **THEN** `issues` SHALL be empty

#### Scenario: Disk is nearly full

- **WHEN** the home volume falls below the critical free-space floor
- **THEN** an issue SHALL be reported at critical severity and listed FIRST, because most other
  repairs fail while it persists

#### Scenario: An unreadable signal is not a problem

- **WHEN** the pod cannot read its disk size
- **THEN** it SHALL report no disk issue rather than a fabricated one

### Requirement: A dead terminal session is recovered

When the tmux server dies, the PTY child dies with it while the pod-agent PROCESS survives — so the
service manager's restart policy never fires, and the pod reports `ready: false` indefinitely with no
terminal and no agents (verified on a live pod, 2026-07-29).

The pod SHALL detect this and recover by re-running the BOOT path, which is the sequence measured to
restore a pod completely including every agent from `spec.agents` — not a separate in-process rebuild.
Recovery SHALL obey the same cap so a pod that cannot start does not restart-loop.

#### Scenario: The tmux server is killed

- **WHEN** the session dies while the pod is running
- **THEN** the pod SHALL re-run its boot path, and afterwards the session and every declared agent
  SHALL be running again without an operator touching the host

### Requirement: A doctor checks and repairs the pod on demand

The image SHALL provide a `podway doctor` command that probes the pod and, when asked, applies the
repairs that are SAFE, with machine-readable output available. The pod-agent SHALL expose it as
TRANSPORT ONLY — the checks and fixes live in the one command, so the pod's own agent, an operator in
the terminal, and the dashboard all run the same thing rather than three implementations that drift.

Doctor SHALL INCLUDE the findings the pod already reports on its health endpoint, rather than
re-deriving them: two implementations of "what is wrong" drift, and when they did, running doctor
appeared to clear a finding that returned on the next page load. Doctor is a superset of the pod's
own report, never a competing opinion, and where it has run a fix its own result wins.

Doctor SHALL run unprivileged. Everything it repairs lives on the home volume or in the terminal
session; anything that would need root is the owner's restart/update instead — with two exceptions,
taken only through `sudo -n` where the pod grants it (never on a locked-down egress pod): restarting
`podway-agent` when it does not answer, and clearing package and log caches when the system disk `/`
is low. Without sudo both are reported, not repaired. It SHALL NOT modify
anything under the user's working directory, and it SHALL NOT attempt to repair credentials — those
it reports and points at the sign-in flow.

A finding SHALL have exactly one home: a condition already stated by a dedicated surface (the
preview card saying nothing is serving the app) SHALL NOT be repeated as a health finding on the same
page. A passing check SHALL produce no finding, and a check SHALL NOT report a state that is normal (an
earlier draft flagged a post-setup marker that harms nothing and would have cried wolf on every
healthy pod).

#### Scenario: A missing agent runtime

- **WHEN** an agent's remote-control runtime is absent from a pod that hosts and has signed into
  that agent
- **THEN** doctor SHALL report it, and with fixes enabled SHALL install it from the image and confirm

#### Scenario: Safe mode leaves invasive repairs alone

- **WHEN** a fix is requested in the safe mode and the only remaining findings are invasive ones
- **THEN** nothing SHALL be replaced, and those findings SHALL remain reported as needing consent

#### Scenario: A replacement preserves what it replaced

- **WHEN** an invasive repair replaces a file or directory
- **THEN** the previous contents SHALL remain on the pod under a timestamped name

#### Scenario: Damaged credentials are reported, never repaired

- **WHEN** an agent's credentials file is present but unreadable
- **THEN** doctor SHALL report it and direct the owner to sign in again, and SHALL NOT modify or
  delete it

#### Scenario: Read-only by default

- **WHEN** doctor runs without being asked to fix
- **THEN** it SHALL change nothing

#### Scenario: Healthy pod

- **WHEN** every check passes
- **THEN** doctor SHALL report no findings

#### Scenario: The pod-agent does not answer

- **WHEN** doctor runs and the pod-agent's `/healthz` does not answer
- **THEN** doctor SHALL report a critical `pod-agent-unreachable` finding (naming an out-of-memory stop
  when systemd recorded one, with a resize hint) instead of "no problems found", and `--fix` SHALL
  restart `podway-agent` and confirm it answers

#### Scenario: The system disk is low

- **WHEN** the system disk `/` has under 15% free
- **THEN** doctor SHALL report `root-disk-low`, and `--fix` SHALL clear package and log caches only

#### Scenario: Env skills in the home folder count when the repo has its own skills
- **GIVEN** all of the environment's skills are in `~/.claude/skills` and the repo has its own `.claude/skills`
- **WHEN** doctor runs
- **THEN** it SHALL count a skill present in either folder and SHALL NOT report `env-layer-incomplete`
  (ogo.co.il prod read "1 of 10 present", 2026-11-13)

#### Scenario: A crash loop shows why

- **WHEN** a supervised startup process keeps failing
- **THEN** its finding SHALL carry the last exit code and the last 10 log lines, scrubbed of secret
  values, in the terminal output; the cockpit text SHALL NOT show them

#### Scenario: No fake "fixed" for an agent's job
- **WHEN** `podway doctor --fix` runs while an agent-added startup job (not the dev server) is backed off
- **THEN** doctor SHALL NOT restart it and SHALL NOT report it recovered; it reports the finding unfixed
  (not fixable) with the fix-or-remove commands. A failing job counts as fixed only after it stayed up
  10 minutes: until then its `/healthz` finding keeps the same `since` (episode start), even if a recovery
  respawn kept it up for a moment

#### Scenario: Podway's own files belong to the pod user
- **WHEN** any entry under `~/.podway` is not owned by the pod user (a root-owned `~/.podway/jobs` made
  every `podway job start` fail with Permission denied, emailprices.com 2026-11-23)
- **THEN** doctor SHALL report `podway-dir-not-owned`, and `--fix` SHALL ask the pod-agent (root,
  `POST /podway-ownership`) to chown `~/.podway` back to the pod user and SHALL report it fixed only when
  a re-probe comes back clean

### Requirement: The health report carries what doctor finds

The pod-agent's `/healthz` `issues` SHALL include, under doctor's own ids, the conditions doctor used to
be the only one to see, so the cockpit and ops alerts see them too: an agent whose window is a bare shell
(`agent-dead:<agent>`), the system disk low (`root-disk-low`), and an agent — Claude or Codex — whose
sign-in state is `needs-login` even with no credentials file (`agent-needs-signin:<agent>`, carrying the
pod's cockpit link; never for an agent nobody ever connected on a pod that starts agents on Connect). Probes run about every
30 seconds. "The dev server is not serving" stays the preview card's alone and is NOT added here.

#### Scenario: A wiped sign-in

- **WHEN** the credentials file of a Codex that was signed in is gone after setup finished
- **THEN** `/healthz` SHALL report `agent-needs-signin:codex` with the cockpit link, and the pod card SHALL
  show its existing "Needs you" state

### Requirement: The pod checks itself after an update

When the pod-agent starts on a different release (bundle id, else image version) than the last one it
recorded on the home volume, it SHALL check 5 minutes later that every signed-in agent runs and that
Claude's remote control is active. For any that is not, it SHALL make ONE restore attempt (respawn the
agent, or re-enable remote control), check again 3 minutes later, and report each still down as
`post-update-down:<agent>` until it is back. A plain restart on the same release SHALL NOT trigger it.

#### Scenario: Remote control did not come back

- **WHEN** a bundle switch leaves Claude signed in with remote control not active for 5 minutes
- **THEN** the pod-agent SHALL try one restore, and if it is still not active 3 minutes later report
  `post-update-down:claude-code`

### Requirement: A secret change reaches the running app

The pod-agent SHALL restart the supervised dev server when `/etc/podway/secrets.env` changes (compared by
fingerprint; values are never logged), so a secret the owner adds after boot is in the app's environment.
It SHALL NOT restart on the first push after boot when the app waited for its secrets.

#### Scenario: The owner adds a secret

- **WHEN** the owner sets a new secret while the dev server runs
- **THEN** the dev server SHALL restart once with the new value in its environment

### Requirement: Codex remote control serves the whole pod and is switchable

The Codex remote-control daemon SHALL be managed for a pod that hosts Codex as EITHER the primary
or an added agent (keyed on presence + Codex's own credentials, never on the primary agent's type),
starting on boot, after login, on wake, and self-healing when found down while it should be up. A
running daemon SHALL NOT be restarted by these hooks (a restart invalidates outstanding pairing
codes).

The agent SHALL expose an owner-driven switch: OFF stops the daemon and persists the choice on the
pod's home volume so boot/wake/login hooks honor it across restarts; ON clears it and starts the
daemon.

#### Scenario: An added Claude gets remote control without the owner typing anything

- **WHEN** an ADDED Claude agent becomes signed in
- **THEN** the pod SHALL take it through the SAME hardened sequence the primary agent gets — respawn
  its window (killing the `/login` process, which otherwise strands the pane on "Login successful.
  Press Enter to continue…"), then the full greeter against that window (wait for the prompt, answer
  the bypass-permissions gate, restart a dead agent, enable and verify remote control) — with no
  kickoff trigger, since it joins a worked-in pod. It SHALL then capture that agent's own hand-off
  link. The owner SHALL NOT have to run `/remote-control`, press Enter, or open a terminal.
- **AND** a step that fails SHALL be retried on a later tick rather than latching a half-state.

#### Scenario: A spent sign-in value is dropped

- **WHEN** an agent's credentials appear after its sign-in URL/code was captured
- **THEN** the pod SHALL stop reporting that value, so a stale sign-in link is never presented for
  an already-signed-in agent

#### Scenario: Codex added to a Claude pod gets remote control

- **WHEN** Codex is added to a pod whose primary agent is Claude and completes its login
- **THEN** the RC daemon SHALL start (no later than the next health tick) and pairing SHALL work
  exactly as on a Codex-primary pod

#### Scenario: Switched off stays off

- **WHEN** the owner switches remote control off and the pod later restarts or wakes
- **THEN** the daemon SHALL NOT be restarted until the owner switches it back on

#### Scenario: Pairing shows the pod's current name after a rename

- **WHEN** a pod is renamed in the dashboard (which writes the new name into the pod's spec) and the
  owner then requests a Codex pairing code
- **THEN** the pairing SHALL report the pod's CURRENT name as the device name, read fresh from the
  pod's spec rather than a value cached at boot, so the app shows the renamed pod without a restart
- **AND** when the spec has no usable name the device name SHALL fall back to the boot-time name, then
  the hostname

### Requirement: In-pod operations-job scheduler

The agent SHALL run a scheduler loop that periodically evaluates user-defined jobs and fires the
ones that are due. The scheduler SHALL start unconditionally at agent boot on EVERY pod and SHALL
no-op on any tick where no jobs config exists, so a pod schedules work only once a jobs config is
present — authored by an agent, by the `podway schedule` command, or by an environment. Ticks SHALL
be single-flight so a slow tick does not overlap the next. All durable state SHALL live under
`~/.podway/` — on the pod's persistent `/home/dev` volume (so jobs, bookkeeping, and run history
survive a restart) but OUTSIDE the `~/work` git working tree, so a `git reset`/`checkout`/`clean`
cannot corrupt live schedule state. State written by earlier pods under `~/work/.podway/` SHALL be
migrated into `~/.podway/` on boot.

Jobs SHALL be read from `~/.podway/ops-jobs.json`, an object with a `jobs` array whose
entries are `{ id, name, mode, schedule, enabled, instructions? }` where `mode` is one of `brief`,
`watch`, or `routine`; `schedule` is either daily `times` (`"HH:MM"`) with an optional IANA
`timezone` (defaulting to UTC) and an optional `days` array (weekdays `0`=Sun..`6`=Sat, in the
job's timezone; absent means every day, so a `times` job can be weekly) OR a repeating `everyMinutes`
interval; and `instructions` is optional free text describing what the job should do when it runs. The
jobs config is user-owned; the scheduler only reads it.

A job MAY carry a `kind` (absent = `chat`): `exec` (a shell command in `exec`), `agent` (a prompt file in
`promptFile`), or `chat` (schedule-job-kinds, 2026-10-14). `exec` and `agent` runs are BACKGROUND runs:
they start on time whatever the agent is doing, run as the pod user with `bash -lc` from `~/work` (or `~`),
keeping the pod user's supplementary groups (e.g. `docker`; the pod-agent drops privilege with
`setpriv --init-groups`, never a bare uid/gid switch, which clears them — the same holds for startup
commands the supervisor relaunches),
log their output to `~/.podway/jobs/runs/<id>/<runId>.log`, write their own terminal event, and are never
typed into the chat. An `exec` run times out after 10 minutes; an `agent` run is a headless agent process
(`claude -p … --no-session-persistence` / `codex exec … --ephemeral`, same auth and env rules as the
interactive launch) that reads a short preamble plus the prompt file on stdin, times out after 30
minutes, and only one runs at a time. When a background run ends, the main session gets ONE line — an
`exec` run only on failure, an `agent` run unless its last line is exactly `OK` — delivered only when the
agent can take a turn (never through the busy fallback). A `chat` run is typed in as ONE line that points
at a copy of its instructions in `~/.podway/jobs/runs/<id>/<runId>.md` (written when it fires, so a one-shot
job removed from the jobs file still has them) instead of pasting the instructions. The pod-agent runs as
root, so every directory it creates under `~/.podway` (run dirs, the run log's dir, startup logs,
supervise-pause) SHALL be chowned to the pod user as it is created, and at boot it SHALL chown back any
entry under `~/.podway` (except `trash/`) the pod user does not own. A script job that keeps
failing reports it ONCE, and once more when it works again. Undelivered notices are queued ONE per job:
a newer notice for a job replaces its queued one, and a notice typed more than 5 minutes after it was
first queued (or replacing earlier ones) carries `[held <age>, since HH:MMZ; latest of N updates — …]`.
While a failed job's notice waits more than 30 minutes, `/healthz` reports the `job-alert-held` issue
(cockpit, and ops Telegram via fleet health) — the out-of-band path, because nothing can be typed while
the agent sits at a question (crypto sail club, 2026-11-30: an AskUserQuestion open 20:03Z→08:04Z held a
time-critical alert 12 h, then ~40 stale fail/works-again lines dripped in one per turn). Every `started` event records the
run's `kind` and `lateMin` (minutes after its scheduled slot); `podway schedule list` shows each job's
kind, last run, lateness and result.

The scheduler SHALL type a run (or a stalled-run alert) into the agent ONLY when the agent can take a
turn: never while it is `busy`, in a `shell`, `waiting`, or reports ANY `waitingFor` (a question box
— "input needed" —, a sandbox request, a dialog). Typed keys go to that UI: on 2026-10-06 runs typed
into an open AskUserQuestion were lost AND their newlines picked the "(Recommended)" options,
answering the owner's questions (merges, live-data writes) on the owner's behalf. A deferred run
fires on a later tick.

Claude's session file says `shell` both while a turn runs a command AND while Claude sits idle with a
background task still running (a server it started). The pod-agent SHALL tell them apart from the
agent pane — Claude prints "esc to interrupt" only while a turn runs — and report the idle case as
`agentStatus: "idle"` with `agentBackgroundTasks` (the count from Claude's footer), so scheduled runs,
notices and the dashboard treat it as idle (GTM pod, 2026-11-11: every job and a failed-run notice
waited for days). The autopilot keeps the raw `shell` status and its own CPU test.

#### Scenario: An idle Claude with a background server
- **WHEN** the session file says `shell` and the agent pane shows "1 shell" but no "esc to interrupt"
- **THEN** the pod-agent SHALL report `idle` with one background task, and a due notice SHALL be typed in

#### Scenario: A question to the owner is never answered by the scheduler
- **WHEN** a job is due while the agent shows an AskUserQuestion (status `waiting`, `waitingFor`
  "input needed")
- **THEN** the scheduler SHALL defer and type nothing, and the run SHALL fire once the question is
  answered and the agent can take a turn

#### Scenario: Failures held behind a question box
- **WHEN** script jobs fail (one flapping fail/ok/fail) while the agent shows a question for hours
- **THEN** nothing is typed, `job-alert-held` is reported after 30 minutes, and once the question is
  answered each job gets ONE line with its latest result and when it was first held

#### Scenario: A chat job held over an hour says which and why
- **WHEN** a chat job is held back (a question box open, any waitingFor, or busy) for more than 60 minutes
- **THEN** the scheduler SHALL keep ONE line in `ops-state.json` `deferredWhy` naming the first held job, how
  many more, and what holds it ("Morning brief is waiting: Claude has an open question"), and `/healthz`
  SHALL report it as the `job-held` issue (title = that line) until a chat job fires or nothing is due
  (podway ops, 2026-12-02: the brief waited 05:30→08:16Z behind an AskUserQuestion opened at 01:14Z)

#### Scenario: No config means no scheduling

- **WHEN** a pod has no `~/.podway/ops-jobs.json` (or it defines no jobs)
- **THEN** each scheduler tick SHALL no-op and inject nothing

#### Scenario: Any pod can schedule durable work

- **WHEN** a jobs config with at least one enabled job is present on any pod, regardless of
  environment
- **THEN** the scheduler SHALL evaluate and fire that job on its schedule

#### Scenario: State survives a restart

- **WHEN** the agent restarts after jobs have run
- **THEN** the jobs config, per-job scheduling bookkeeping, and run-event history SHALL be read
  back from `~/.podway/` unchanged

#### Scenario: Disabled jobs never fire

- **WHEN** a job has `enabled: false`
- **THEN** the scheduler SHALL never consider it due

#### Scenario: A finished run must be closable on any pod

- **WHEN** the scheduler fires a job — recording a `started` run event (with the job's title) and typing the run turn
- **THEN** the typed turn SHALL be ONE short readable line, `⏰ <job title> — podway job start` (≤ 70
  characters, shell-safe; the title is the job's `title`, else derived from its name or `--do` text),
  never a run id or a file path (owner, 2026-11-12). `podway job start` SHALL print the oldest open chat
  run's title, its instructions and the close command; `podway job done [--fail]` (or the older
  `podway schedule done <runId> [fail]`) closes it; closing appends the terminal `succeeded`/`failed` event
  the scheduler's dead-man reads. This close SHALL be available and required on EVERY pod — not only
  playbook environments that define their own report rules — so a run that finishes cleanly but is
  never closed (the only way it could be missed) is the sole cause of a dead-man, never a normal one
- **AND** when `podway job start` cannot write `~/.podway/jobs/current` (a root-owned `~/.podway/jobs`
  left by a pre-fix pod-agent, democratic tick 2026-11-29) it SHALL ask the pod-agent to re-own
  `~/.podway` (`POST /podway-ownership`) and retry; if that fails it SHALL still print the job and name
  the exact close command (`podway job done <runId>`) instead of aborting

### Requirement: Due-time evaluation

The scheduler SHALL compute the current local date and `HH:MM` in each job's timezone to decide
when a `times`-based job is due, and compare against elapsed time for an `everyMinutes` job.

For a `times` job, a time SHALL be treated as due when it is at or before the current local time
and has not already been recorded as run for the current local date, so each listed time fires at
most once per day and a time that passed while the pod was suspended still fires on the next tick
after wake (catch-up). At most one time per job SHALL fire per tick (the earliest still-due time).
A slot that passed BEFORE the scheduler first saw the job is not missed and SHALL NOT fire: a daily
job added at 19:41 for 00:50 first fires at 00:50 the next day.
For an `everyMinutes` job, the job SHALL be due when it has never run or when at least
`everyMinutes` minutes have elapsed since its last run. After firing, the scheduler SHALL record
the run (the fired time for that date, or the run timestamp for an interval) in its bookkeeping
state.

#### Scenario: Daily time fires once per day

- **WHEN** a job's scheduled `"HH:MM"` has passed and it has not run yet today
- **THEN** the scheduler SHALL treat it as due, and after it fires SHALL NOT fire it again that
  local day

#### Scenario: Catch-up after suspend

- **WHEN** the pod was suspended past a job's scheduled time and resumes later the same local day
- **THEN** the scheduler SHALL fire that job on the next tick after resume

#### Scenario: Interval job repeats

- **WHEN** a job specifies `everyMinutes: N` and at least N minutes have elapsed since its last run
  (or it has never run)
- **THEN** the scheduler SHALL treat it as due

#### Scenario: Weekday-restricted time fires only on listed days

- **WHEN** a `times` job also specifies `days` (e.g. `[1]` for Mondays) and the current local weekday
  in the job's timezone is not in that list
- **THEN** the scheduler SHALL NOT treat the job as due that day; a job with no `days` fires every day

### Requirement: Run-turn injection gated on agent readiness

When a job is due, the scheduler SHALL start a run by INJECTING a turn into the pod's persistent
session (the same `main` tmux session the terminal uses) rather than spawning a separate headless
agent process. The injected turn SHALL name the job, carry a unique run id, carry the job's
`instructions` when present, and instruct the agent to run the job and follow any scheduled-run rules
in its environment for reporting the result. The injected turn SHALL NOT hardcode any single
environment's reporting mechanism. Injection SHALL be performed by sending the literal text to the
session followed by Enter.

The scheduler SHALL only inject when the agent can take a turn: it SHALL defer to a later tick
when the session is busy or in a shell, or when it is waiting on a dialog. "The session" here is ONLY the
Claude in the agent window the turn is typed into (matched by its session file's `tmux` pane): another
window's Claude — a leftover sign-in window stuck at /login, an added agent — SHALL NOT defer the job
(TheAgenticWork, 2026-12-01: a sign-in window's "dialog open" held an idle agent's 08:30 job all day). At most one turn SHALL
be injected per tick. A busy session SHALL NOT starve jobs forever: once due jobs have been deferred
for 30 minutes ONLY because the session is busy or in a shell (chat jobs only — background
jobs never wait) (no dialog, no `waitingFor`), the
earliest one SHALL be typed in anyway (the agent queues it as its next message), and the 30-minute
clock SHALL restart for the next job.

While the main agent is not signed in (subscription mode with no live credential), a due chat job SHALL be
PARKED, not deferred: nothing is typed, the job stays due, it SHALL NOT start or keep the held-back clock
(`deferredSince` is cleared, so `/healthz` reports no `jobsOverdueMs`), and it fires on a later tick once an
agent signs in (same-day for a daily-time job). Background jobs are unaffected.

#### Scenario: Due job injects a run turn

- **WHEN** a job is due and the agent is idle
- **THEN** the scheduler SHALL inject a turn into the `main` session naming the job, a unique run id,
  and the job's instructions, directing the agent to run it and report per its environment's rules

#### Scenario: Busy agent defers the run

- **WHEN** a job is due but the session is busy, in a shell, or waiting on a dialog
- **THEN** the scheduler SHALL inject nothing and re-evaluate the job on a later tick

#### Scenario: Another window's dialog does not hold the agent's job

- **WHEN** a chat job is due, the agent window's Claude is idle, and a second Claude in another window
  (a leftover sign-in window) reports `waitingFor: "dialog open"`
- **THEN** the scheduler SHALL inject the run into the agent window

#### Scenario: A session that is busy for hours still runs its jobs

- **WHEN** a job has been deferred for 30 minutes because the session is busy (a turn waiting on
  background agents), with no dialog or question open
- **THEN** the scheduler SHALL type the job in as a queued message, and SHALL wait another 30 minutes
  before forcing the next due job
- **AND** a session waiting on the owner (question box, dialog) SHALL never be typed into, however long

#### Scenario: No agent signed in parks the chat job

- **WHEN** a chat job is due on an app pod whose agent never signed in
- **THEN** nothing is typed and `jobsOverdueMs` stays null
- **AND** once the agent signs in that day, the job is typed in on the next tick

#### Scenario: At most one turn per tick

- **WHEN** multiple jobs are due on the same tick
- **THEN** the scheduler SHALL inject only one run turn that tick and leave the rest for later
  ticks

### Requirement: Run lifecycle tracking and dead-man detection

The scheduler SHALL record run lifecycle events in an append-only log
(`~/.podway/ops-runs.jsonl`). When it starts a run it SHALL append a `started` event with
the run id; the agent reports the terminal `succeeded`/`failed` event through whatever reporting path
its environment defines (for example, an operations dashboard's `/api/runs`). The scheduler SHALL
reduce the event log to per-run state to know which runs are still open.

On a tick where no job is due, the scheduler SHALL check for a DEAD-MAN condition: a run that
appended a `started` event, has no terminal event, and has been open longer than a stall grace
period. For such a run it SHALL inject a `Dead-man` turn asking the agent to check or close the
run, and SHALL record that the stall was alerted so the dead-man fires once per run rather than
every tick. The dead-man check SHALL respect the same one-turn-per-tick and readiness gating as
run injection.

A run whose `started` event predates the current pod boot SHALL NOT raise a dead-man: it was
interrupted by a pod restart (the agent was killed before it could append a terminal event), which
is an expected lifecycle event rather than a silently-hung run. The scheduler SHALL close such a run
out silently — record it as handled so later ticks do not revisit it — and inject nothing. The
dead-man remains for runs that started during the current boot and genuinely stopped reporting.

The run log SHALL stay bounded: once it passes 1 MB the pod-agent SHALL rewrite it (at most hourly,
and on the first scheduler tick after a pod-agent start) keeping only the last 20 runs of each job,
with every event of a kept run, atomically (temp file + rename) and carrying over any line appended
while it worked. A job's newest run SHALL always be kept, so `podway schedule list` never loses a
job's last run, lateness or result. Readers of the log (`podway job start | done`, `podway schedule
list`) SHALL be linear in its size; `podway job start | done` SHALL drop script/agent events before
parsing, since only chat runs can be open for the agent.

#### Scenario: A huge run log is compacted on the next tick

- **WHEN** `ops-runs.jsonl` holds 100k lines from every-minute `--exec` jobs
- **THEN** the next scheduler tick SHALL rewrite it to the last 20 runs per job in well under 2 s,
  keeping each job's newest run and any half-written last line
- **AND** `podway job start` and `podway job done` on such a log SHALL finish in under 2 s

#### Scenario: Started run is logged

- **WHEN** the scheduler injects a run turn
- **THEN** it SHALL append a `started` event with that run id to `ops-runs.jsonl`

#### Scenario: Stalled run raises a dead-man once

- **WHEN** a run has a `started` event, no terminal event, and has been open longer than the
  stall grace period, and no job is due
- **THEN** the scheduler SHALL inject a `Dead-man` turn for that run and SHALL NOT inject another
  dead-man for the same run on later ticks

#### Scenario: Restart-interrupted run is not flagged

- **WHEN** a run has a `started` event with no terminal event, and that `started` event predates the
  current pod boot (a restart interrupted it)
- **THEN** the scheduler SHALL NOT inject a `Dead-man` for it — it SHALL record the run as handled
  and inject nothing

#### Scenario: Reported run is not flagged

- **WHEN** a run has a terminal `succeeded` or `failed` event in the log
- **THEN** the scheduler SHALL NOT raise a dead-man for it

### Requirement: A running pod can clone an authorized repo into an empty workspace

The pod agent SHALL accept a request to clone a GitHub repository into the workspace at `~/work`, using
the GitHub credentials already installed in the pod (via the gh credential store, never a token in a
URL or on the command line), and running as the workspace-owning `dev` user. The clone SHALL target
`~/work` directly — never a per-repo subdirectory — so the workspace path is identical across pods.

Because one pod maps to one repository, the clone SHALL by default proceed only when `~/work` is empty.
When `~/work` already contains files, the request SHALL be refused with a clear message and SHALL NOT
modify or overwrite any existing file — UNLESS the request explicitly opts in to overwriting (a `force`
flag), which the caller SHALL gate behind an explicit user confirmation. The request SHALL be owner-gated
upstream.

The clone SHALL be staged so existing work is never destroyed by a failure: the repository SHALL be
fetched into a temporary location first, and the existing contents of `~/work` SHALL be cleared (forced
overwrite only) and replaced ONLY AFTER the fetch succeeds. A clone that fails for any reason (bad repo,
network, auth) SHALL leave `~/work` exactly as it was.

#### Scenario: Clone into an empty workspace

- **WHEN** a clone is requested for a pod whose `~/work` is empty
- **THEN** the repository SHALL be cloned into `~/work` and the request SHALL report success with the
  destination

#### Scenario: The pod reports the repo already in its workspace

- **WHEN** the pod's GitHub status is requested
- **THEN** it SHALL also report the `owner/repo` currently checked out in `~/work` (its `origin`
  remote), or null when `~/work` is not a GitHub clone — so the UI can say "this pod is working on
  X" instead of pushing the owner to clone a repo into a pod that already has one

#### Scenario: Refuse a non-empty workspace

- **WHEN** a clone is requested for a pod whose `~/work` already contains files, without the overwrite opt-in
- **THEN** the request SHALL be refused with a "one pod, one repo" message
- **AND** no existing file in `~/work` SHALL be changed

#### Scenario: Overwrite a non-empty workspace on explicit request

- **WHEN** a clone is requested with the overwrite opt-in for a pod whose `~/work` already contains files
- **THEN** the existing contents of `~/work` SHALL be replaced with the repository and the request SHALL
  report success
- **AND** a plain (non-mount) `~/work/node_modules` — the old project's dependencies — SHALL be removed;
  only the env's prebuilt `node_modules` bind mount SHALL be left in place
- **AND** because the running agent still holds the old project's context (and its remote-control
  session still advertises the old repo), the pod SHALL respawn the primary agent's pane the way
  `/agent/restart` does, re-link remote control, and type one line telling it `~/work is now <owner/repo>;
  the previous project's context is stale.` A clone into an EMPTY `~/work` SHALL NOT restart the agent

#### Scenario: A failed forced clone preserves existing work

- **WHEN** a forced (overwrite) clone is requested but the fetch fails
- **THEN** `~/work` SHALL be left unchanged, with its existing contents intact

### Requirement: Agent CLIs are updatable by the unprivileged user

The agent CLIs (`claude`, `codex`) are baked into the pod image at pinned versions, owned by root
under `/usr`. The pod runs as the unprivileged `dev` user, so a bare `npm install -g …@latest`
fails with EACCES. To let a pod update its agent CLIs WITHOUT root and have the update persist, the
pod SHALL provide a dev-writable global npm prefix at `~/.npm-global` (on the persistent home
volume) placed FIRST on `PATH` — for interactive shells, for processes the owner launches as `dev`,
and for the agent the pod-agent itself launches (its tmux session env). An updated CLI installed
there SHALL shadow the baked one. `podway agent update [claude | codex | --all]` performs the
update; `podway agent versions` reports the effective (dev-prefix-first) and latest versions.

Codex is a special case: it is BOTH an npm package AND a standalone RC-daemon build under
`~/.codex/packages/standalone` that shares `~/.codex` state and MUST match the npm version. So
`podway agent update codex` SHALL bring both to the same version in lockstep and record the chosen
release in `~/.config/podway/codex-pin`, which the boot-time standalone pin-enforcer SHALL honour in
preference to the image default — so a deliberate update survives restart while the pod stays
reproducible (pinned to the chosen version, never a silent self-update).

#### Scenario: The owner updates claude without root

- **WHEN** `podway agent update claude` runs as the `dev` user
- **THEN** the latest `@anthropic-ai/claude-code` SHALL be installed into `~/.npm-global` and SHALL
  shadow the baked CLI for the agent, surviving a pod restart

#### Scenario: A codex update keeps npm and the standalone in lockstep

- **WHEN** `podway agent update codex` runs
- **THEN** the npm codex and the standalone RC-daemon build SHALL both be at the chosen version, the
  choice SHALL be recorded in `~/.config/podway/codex-pin`, and a subsequent boot SHALL pin the
  standalone to that recorded version rather than reverting to the image default

### Requirement: A crashed agent is recoverable, and a stale transcript never bricks boot

The agent boot command SHALL be resilient to an unresumable transcript. `claude --continue` is
attempted only when a prior transcript file exists, but that file may not be resumable (stale,
corrupt, or written by a DIFFERENT agent harness sharing the workspace). If `--continue` exits fast
(within a few seconds) with a non-zero status, the boot SHALL fall back to a FRESH session ONCE
rather than crash-loop the pane to a dead shell.

When an agent nonetheless exits to a bare shell (the `PODWAY-AGENT-EXITED` state), the pod SHALL
provide a working recovery path: a `POST /agent/restart` endpoint on the pod-agent (optional `agent`
in the body; defaults to the primary agent) that relaunches the agent in its existing window, and a
`podway-agent-restart` command that calls it — the exact command the exit banner tells the user to
run. `podway doctor` SHALL detect this state — a window that exists but whose agent process has died
(the pane shows `PODWAY-AGENT-EXITED`) — and, with `--fix`, repair it via that endpoint; reporting
"no problems" for a window-present-but-agent-dead pod is a defect.

#### Scenario: A foreign or stale transcript does not crash-loop boot

- **WHEN** the agent boots with `--continue` but the transcript cannot be resumed and claude exits
  within a few seconds non-zero
- **THEN** the boot SHALL start a fresh session instead of retrying `--continue` into a dead shell

#### Scenario: doctor detects and repairs a dead agent

- **WHEN** `podway doctor --fix` runs on a pod whose agent window exists but shows `PODWAY-AGENT-EXITED`
- **THEN** it SHALL report the dead agent and relaunch it via `POST /agent/restart`

### Requirement: An expired agent login is detected, not hidden

`authed` on `/healthz` SHALL reflect whether the agent can actually authenticate, NOT merely whether a
credentials file exists. When the file is present but the login token has hard-expired (claude's
`claudeAiOauth.refreshTokenExpiresAt` in the past, or codex's OAuth token expiry), the pod SHALL report
`authed: false` and `loginExpired: true` for that agent, and SHALL emit an agent-scoped health issue
("<Agent> sign-in expired") so the cockpit and `podway doctor` surface it instead of reporting the pod
healthy. Detection is conservative: only a KNOWN expiry field in the past marks a login expired, so an
unrecognised credential shape never false-alarms.

#### Scenario: A dead token is reported as logged out, not authed

- **WHEN** an agent's credentials file exists but its refresh token has expired
- **THEN** `/healthz` SHALL report `authed: false`, `loginExpired: true`, and an agent-scoped
  "sign-in expired" issue — never `authed: true` with no issue

#### Scenario: The owner can reconnect an expired agent from the cockpit

- **WHEN** the owner clicks Reconnect on an agent whose login has expired
- **THEN** the dead token SHALL be cleared and the agent respawned into its `/login` flow, so its
  fresh device-auth URL surfaces in the cockpit's existing sign-in UI (open-link + paste-code)

### Requirement: Podway yields agent remote-control to an external harness without logging the agents out

When an external agent harness (e.g. T3 Code) is put in control of a pod, Podway SHALL stop driving
its own remote-control for BOTH agents so the two never compete for the same tmux session, and SHALL
do so WITHOUT touching the credential files — the agents stay signed in and the external harness uses
the same on-disk logins. The yield SHALL be durable (survive restart/resume) and SHALL be fully
reversible: on hand-back, Podway restarts its own remote-control for both agents.

#### Scenario: Podway stops driving Claude and Codex while yielded

- **WHEN** the pod is put in external-harness control
- **THEN** Podway stops running its Claude greeter/remote-control and its Codex remote-control daemon
  (including on boot and on every resume), and does not type `/remote-control` into either agent

#### Scenario: The agents stay signed in across the hand-off

- **WHEN** control is yielded to the external harness
- **THEN** the Claude and Codex credential files are left untouched, so both agents remain
  authenticated and the harness drives them with no re-login

#### Scenario: The yield survives restart and resume

- **WHEN** a pod under external-harness control is restarted or resumed
- **THEN** Podway does not re-enable its own remote-control on boot or on the resume watcher — the
  yield persists until control is explicitly handed back

#### Scenario: Handing control back restores Podway's remote-control

- **WHEN** external-harness control is turned off
- **THEN** Podway clears the yield and restarts its own remote-control for both Claude and Codex, with
  the agents still signed in

#### Scenario: A yield with no harness behind it heals itself

The yield is a pod-local marker, while the decision to yield lives in the control plane — so a T3
enable that fails mid-flight can leave the marker set with nothing in control (its rollback issues the
un-yield best-effort, and one missed call strands the pod). Because every remote-control path returns
early on the marker, a stranded pod has NO remote control and NO resume nudge on every subsequent
restart, indefinitely, with nothing surfaced to the owner.

- **WHEN** the pod boots with remote-control yielded but no external harness is registered to run on
  this pod (a real hand-over always declares its startup command BEFORE the yield is recorded, and
  that declaration is durable, so a yield without one cannot be legitimate)
- **THEN** the pod SHALL treat the yield as stale, clear it before the greeter runs, and resume its own
  remote-control — so the pod greets and reconnects normally on that same boot rather than staying
  silently disabled
- **AND** `podway doctor` SHALL report the stale yield as a finding rather than reading it as
  intentional, with `--fix` clearing it and restoring remote control
- **AND** a yield whose harness IS registered SHALL be left untouched, including early in boot before
  the harness process has started

### Requirement: A supervised startup command reports only while it is declared, and says what actually blocks it

The pod SHALL report a startup command as failing only while that command is still DECLARED. Removing
a command SHALL stop it being reported — the declaration is the source of truth, and give-up state
that outlives it makes the cockpit warn about a command that no longer exists, with fix advice that
cannot work.

When a startup command cannot run because the directory it changes into no longer exists, the pod
SHALL say so and name that directory, and SHALL NOT offer restart-based advice — retrying cannot
recreate a directory, and a fix that cannot work is worse than no fix. The pod SHALL only make this
claim when it can determine the directory unambiguously; an unexpanded or relative path SHALL be
treated as unknown rather than guessed.

#### Scenario: A removed startup command stops being reported

- **WHEN** a startup command the watchdog had given up on is removed from the pod's declarations
- **THEN** the pod SHALL stop reporting it, without requiring a restart of the pod

#### Scenario: A missing working directory is named, with advice that can work

- **WHEN** a declared startup command changes into a directory that no longer exists
- **THEN** the reported problem SHALL name that directory and offer recreating it or removing the
  command, and SHALL NOT present the failure as auto-recoverable

#### Scenario: An ambiguous path is not diagnosed

- **WHEN** a startup command's directory cannot be determined unambiguously (an unexpanded variable,
  a glob, or a relative path)
- **THEN** the pod SHALL NOT claim the directory is missing

#### Scenario: A pidfile from a previous boot never counts as running

- **WHEN** a pod restarts and a startup command's pidfile names a pid the kernel has since reused
- **THEN** boot, the supervisor, and `podway startup list` SHALL treat that command as NOT running (a
  pidfile counts only if written this boot), so boot launches it — makore.app prod's tunnel read
  "on", never launched, and the site served 530s (2026-09-25)
- **AND** `podway startup list` SHALL show each command's process state (running / NOT RUNNING / off),
  and every startup log line SHALL carry an ISO timestamp

### Requirement: The agent is never left silently stuck at a known menu

The pod SHALL continuously ensure the Claude agent is not wedged at one of its known interactive
menus with nothing driving it. A menu that the platform knows how to answer (the login-method select,
the API-key prompt, the bypass-permissions gate, the folder-trust prompt, and the remote-control
modal) SHALL be driven automatically whenever it is showing, has been static (unchanged) for a short
bounded interval, and no one-shot driver is currently acting on it — regardless of which flow put the
agent there (boot, reconnect, resume, an image update, a window respawn, or a future flow). Driving is
bounded per gate: after a capped number of attempts a gate that will not clear SHALL be surfaced to
the owner as a "needs you" state, never retried indefinitely and never left as a silent hang.

#### Scenario: A menu shown by any flow gets driven

- **WHEN** the Claude agent is sitting at a known menu (e.g. the login-method select after a reconnect
  respawn) and no driver is currently acting on it
- **THEN** the pod drives the correct answer for that menu so the flow advances (e.g. the sign-in URL
  prints and the cockpit captures it), without the owner touching the terminal

#### Scenario: The watchdog does not fight an in-progress driver or the owner

- **WHEN** a menu is present but the pane is still changing (a one-shot driver is clearing it, or the
  owner is interacting)
- **THEN** the watchdog does not act on that window until the pane has been static for the bounded
  interval, so it never collides with legitimate in-progress input

#### Scenario: An unclearable gate becomes an explicit "needs you", not a hang

- **WHEN** a gate keeps reappearing past the per-gate attempt cap, or a menu is present that cannot be
  safely auto-answered
- **THEN** the pod surfaces it to the owner as a clear "needs you" state rather than waiting silently
  or looping forever

### Requirement: Every previously-orphaned blocking gate is handled

A blocking gate the platform can detect SHALL either be driven or surfaced — it SHALL NOT be merely
detected-and-ignored. In particular the folder-trust prompt (on the owner's own `~/work`) is answered
automatically, the post-login "Login successful — press Enter to continue" confirmation is dismissed
automatically, and any ambiguous confirmation the platform should not decide on the owner's behalf is
surfaced as "needs you".

#### Scenario: The folder-trust prompt no longer stalls startup

- **WHEN** the agent shows the "do you trust the files in this folder" prompt for its own workspace
- **THEN** the pod answers it so startup proceeds, rather than only refusing to type and waiting

#### Scenario: The post-login "press Enter to continue" is dismissed automatically

- **WHEN** sign-in succeeds and the agent sits on "Login successful. Press Enter to continue…"
- **THEN** the pod presses Enter so the agent reaches its prompt, rather than leaving it at a dialog that
  the dashboard reads as "Needs you" even though the login fully succeeded

#### Scenario: An owner-decision gate is surfaced, not guessed

- **WHEN** the agent shows a confirmation the platform cannot safely answer on the owner's behalf
- **THEN** the pod surfaces it as a "needs you" state so the owner decides, rather than hanging

### Requirement: A stuck agent is unstuck automatically, and the owner is emailed only when it can't be

Owners rarely open the cockpit, so the pod SHALL fix a wedged Claude agent itself and tell the owner
only what it cannot fix (incident: The Observatory, 2026-11-25 → 30 — the greeter's resume-time
`/remote-control` opened the "Disconnect this session / Show QR code / Continue" menu, the session file
had not yet reported the dialog while the old bridge id was still on disk, so the greeter declared
success and left the menu open; for 5 days the Claude app showed "thinking…" and every message was lost).

- The greeter SHALL NOT type `/remote-control` into a Claude whose own session file (matched to the
  greeted tmux pane, so an added Claude's link never counts) already reports a Remote Control link: on a
  linked session the command only opens the Remote Control menu, which can render after the greeter has
  looked away (emailprices.com, 2026-12-01: the resume watch re-ran the greeter after an incusd hang and
  left the menu open 6 min). A dead link whose id persists is re-linked by the heartbeat restore
  (disconnect first).
- The greeter SHALL judge `/remote-control` from the pane as well as the session file: while the
  Remote Control menu is on screen it answers it (Enter = Continue) and does not count remote control as
  linked until the menu is gone.
- While the Remote Control menu is open, /healthz SHALL report `agentWaitingFor: "remote control menu"`
  (not the CLI's "dialog open"), and the dashboard SHALL show it as Idle ("Remote Control menu open,
  closing it"), never "Needs you — asking to approve a command".
- The Remote Control menu (recognized by "Disconnect this session" + "Esc to continue" or, from claude
  2.1.332, "Esc to close" — never the
  first-time consent modal, where Esc declines remote control) left open and unchanged for 60 s SHALL be
  closed with Esc (re-checked just before the key, confirmed closed after), at most 4 times an hour per
  agent; each close is reported as a self-repair (a `pod_repaired` event, reason `unstuck:rc-menu`).
- A turn that has shown "busy" (with "esc to interrupt") for 15 min with no new transcript entry in any
  session, subagents included, and no menu up, SHALL be restarted with the `--continue` respawn and given
  a resume turn — at most once an hour and twice in 2 h (event reason `restarted:stalled`).
- The pod SHALL never press keys on a question (AskUserQuestion), a permission prompt, or an unknown
  screen. It raises an owner alert — the health issue `agent-stuck:<agent>:<issue>` — when an unknown
  screen has been open 10 min (`unknown-screen`), when the Remote Control menu keeps reopening past its
  hourly cap (`menu-loop`), or when a turn freezes again and the restart budget is spent (`stalled`). The
  alert clears when its cause does. Questions and permission prompts are never alerted (they reach the
  owner's Claude app).
- An agent that is not signed in is never stuck: Claude's Login / paste-code screen, the theme picker and
  other first-run screens are not "unknown", and the pod raises no `agent-stuck:` issue for an agent that
  is not signed in. The control plane SHALL also send no `agent_stuck` event or email for a pod with no
  `authedAt` (guards pods on an older bundle). (2026-11-30: three owners who had not signed in yet were
  emailed "Claude is stuck".)
- The control plane SHALL turn an `agent-stuck:` issue into one `agent_stuck` pod event and one owner
  email per pod and issue per 24 h: what is wrong, that Podway tried and could not fix it, one line on
  what to do, and a button to the pod's terminal. **Edition:** without a mail sender (self-host) only the
  event and the cockpit issue appear.

#### Scenario: The Remote Control menu the greeter opened is closed

- **WHEN** the greeter types `/remote-control` on a session whose bridge id is already on disk and the
  session file has not yet reported the dialog
- **THEN** the greeter answers the menu it sees on screen and the agent is left at its prompt

#### Scenario: The greeter never reopens the menu on a linked Claude

- **WHEN** the greeter runs (boot, resume, restart) and the Claude in its pane already reports a Remote
  Control link
- **THEN** it types no `/remote-control`, counts remote control as active, and the menu never opens

#### Scenario: A lingering Remote Control menu is closed after a minute, not before

- **WHEN** the Remote Control menu has been open and unchanged for 60 s
- **THEN** the pod presses Esc once and records the fix; before 60 s, or while the screen is changing,
  it does nothing

#### Scenario: A question is never answered and never emailed

- **WHEN** the agent shows an AskUserQuestion box for any length of time
- **THEN** the pod sends no keys and raises no owner alert

#### Scenario: An unknown screen reaches the owner once

- **WHEN** an unrecognized screen has blocked the agent for 10 min
- **THEN** the pod raises `agent-stuck:<agent>:unknown-screen` and the owner gets one email (not another
  for the same issue within 24 h) linking to the pod's terminal

#### Scenario: A pod waiting for its first sign-in is not stuck

- **WHEN** Claude shows its Login screen ("Paste code here if prompted") for hours on a pod never signed in
- **THEN** no `agent-stuck:` issue is raised and the owner gets no stuck email

#### Scenario: A frozen turn is restarted once, then handed to the owner

- **WHEN** a turn freezes for 15 min
- **THEN** the pod restarts the agent with `--continue`; **WHEN** it freezes again within the restart
  budget, **THEN** it does not restart again and raises `agent-stuck:<agent>:stalled` instead

### Requirement: A context-overflowed agent is recovered automatically

The pod SHALL detect when the Claude agent can no longer take a turn because its context is full —
the dead-end state where every message fails with "prompt is too long" / "context limit reached",
with no menu showing (so the menu watchdog never sees it). This happens to a screenshot-heavy 24/7
session because base64 image tool-results are un-compactable, so the context only grows. The pod
SHALL keep this from happening by forcing Claude Code auto-compaction ON for every boot (it is NOT an
owner-settable toggle), and SHALL recover a session that has already overflowed by: trimming the
un-compactable image payloads out of the active transcript (replacing each with a short text
placeholder, backing the transcript up first and never dropping a line), restarting the agent so it
re-reads the trimmed transcript, and — if it is still over the limit — sending `/compact`. Recovery
SHALL be rate-limited per agent so it can never loop, and SHALL be logged. If the session still will
not fit, the agent continues on a fresh conversation (the launcher's existing fallback) and the pod
SHALL surface an owner-visible note that the prior conversation was reset. The owner's repository is
never touched by recovery.

#### Scenario: A screenshot-overflowed session is trimmed and resumed

- **WHEN** the agent's pane shows the context-limit dead-end across consecutive health checks
- **THEN** the pod trims the image blobs from the active transcript, restarts the agent so it reloads
  the trimmed transcript, and (if still stuck) sends `/compact`, returning the agent to a working
  prompt without the owner touching the terminal

#### Scenario: Recovery cannot loop

- **WHEN** a recovery has just run for an agent
- **THEN** a further recovery for that agent is suppressed until a bounded cooldown has passed, and a
  recovery already in flight is never re-entered while it is running

#### Scenario: A reset conversation is reported, not hidden

- **WHEN** recovery cannot fit the session back under the limit and the agent continues on a fresh
  conversation
- **THEN** the pod surfaces an informational owner note that the earlier conversation was reset, while
  making clear the work in the repository is untouched

#### Scenario: The reset note is a one-time notice, not a permanent finding

- **WHEN** an agent has stayed healthy (not at the context limit) for a bounded grace period after a
  fresh-session reset
- **THEN** the pod SHALL retire the "conversation was reset" note on its own, so a one-time notice does
  not linger for days on a 24/7 pod that never overflows again
- **AND** until that grace passes the note SHALL remain, so an owner who checks in has a window to see it

The note previously cleared only on a LATER trimmable overflow or a pod restart, so on a healthy pod it
was surfaced indefinitely — a working pod showing a stale "reset" finding (velsa, makore.app dev,
2026-09-13).

#### Scenario: Auto-compaction is not owner-disableable

- **WHEN** a stored pod setting or a settings write tries to turn Claude Code auto-compaction off
- **THEN** the pod ignores it and boots with auto-compaction ON, and the setting is not offered as an
  owner-facing toggle

#### Scenario: A rejected OAuth code is recognized and never retried automatically

- **WHEN** the agent shows a rejected-code OAuth error ("invalid code … press Enter to retry")
- **THEN** the pod SHALL NOT send any input into that dialog — Enter would resubmit the same dead code,
  not advance it — and SHALL surface it as a "needs you" state immediately, without spending the
  bounded-drive attempts a recoverable menu gets

### Requirement: A re-spawned primary agent can be driven again

The one-shot menu drivers SHALL be re-armable, so that when the PRIMARY agent's process is respawned
after the initial greet (e.g. a credentials-present restart, or a watchdog window respawn), a fresh
menu it lands on is still driven — the guards that make a driver fire once per process SHALL NOT
permanently disable driving for a later respawn.

#### Scenario: A primary-agent restart lands on a driven menu

- **WHEN** the primary agent's window is respawned after the process's first greet and it surfaces a
  known menu
- **THEN** the menu is driven (by the re-armed one-shot driver or the watchdog), not left stuck
  because a once-per-process guard already fired

### Requirement: Auth failure is detected from live signals, not only the credential file

The pod SHALL detect that an agent needs re-authentication from LIVE signals — the CLI's own
auth-failure output in the terminal ("login expired", "please run /login", "worker auth expired", the
remote-control "sign in again" message, or a rejected OAuth code during a fresh sign-in attempt) — in
addition to the credential file's hard-expiry field. A mid-session refresh failure that leaves the
credential file's expiry still in the future SHALL still be reported as needing attention, so the pod
never reports healthy while the owner is locked out. The live signal SHALL be debounced (present
across a short interval) so a transient, self-healing state is not flagged, and SHALL clear as soon as
the agent is authenticated again.

#### Scenario: A mid-session logout is detected despite a valid-looking credential file

- **WHEN** the agent's terminal shows an auth-failure message but the credential file's hard-expiry is
  still in the future
- **THEN** the pod reports that agent as needing re-authentication, and the cockpit/doctor reflect it
  — rather than reporting the pod healthy

#### Scenario: A rejected OAuth code is detected even though the old credential file still looks valid

- **WHEN** the agent's terminal shows a rejected-code OAuth error from a fresh sign-in attempt, while
  the credential file left over from a PRIOR login still parses as unexpired
- **THEN** the pod reports that agent as needing re-authentication (not "signed in, remote control
  down"), so the cockpit offers Reconnect instead of a bridge-repair action that cannot succeed

#### Scenario: A transient auth blip is not flagged

- **WHEN** an auth-failure message appears for less than the debounce interval and then clears on its
  own
- **THEN** the pod does not raise a needs-reauth state for it

### Requirement: Remote-control liveness is reported from the current bridge, not a stale capture

The pod SHALL classify each Claude interactive session's Remote Control lifecycle as `active`,
`recovering`, `down`, `login-required`, or `unknown` from CURRENT evidence — not from the mere fact
that a session URL was captured at some earlier point. A remote-control worker that has died
mid-session SHALL read as inactive.

The health payload SHALL expose the classification additively as `rcState`. For backward
compatibility, the existing `rcActive` boolean SHALL remain `true` if and only if `rcState` is
`active`; `recovering` and `unknown` SHALL NOT be promoted to `rcActive: true`. Health reporting,
automatic recovery, and doctor SHALL consume the same classifier so they cannot disagree. A recognized
blocking login or OAuth retry dialog SHALL outrank a still-present-looking credential file: it SHALL
classify as `login-required`, never as a valid login with RC merely `down`. An older pod-agent image
that does not send `rcState` at all SHALL be treated by consumers the same as `unknown`, never as
active.

#### Scenario: A dead remote-control worker reads as inactive

- **WHEN** the remote-control bridge has died (e.g. its worker auth expired) after a session URL was
  once captured
- **THEN** the pod reports remote control as inactive (`rcActive: false`), with `rcState` reflecting
  the reason (`down` or `login-required`), and the cockpit/doctor no longer show it active

#### Scenario: A silently dropped link is detected from claude's own bridge log and re-linked

- **GIVEN** claude is launched with `--debug-file ~/.podway/claude-debug.log`, where its Remote Control
  bridge logs its state
- **WHEN** the newest bridge state line is a teardown or failure (`[remote-bridge] Torn down`, `Teardown
  complete`, `state=failed`) with no `state=connected` / `transport connected` after it, for 2 minutes, and RC
  is not yielded to T3
- **THEN** the pod SHALL read `recovering`, wait for the agent to be idle, pick "Disconnect this session" on
  the `/remote-control` menu, run `/remote-control` again, and read `active` once a "connected" line follows
- **AND** a quiet spell (no heartbeat for minutes, no teardown line) SHALL NOT trigger it — heartbeat gaps
  caused 48–69 false cycles per pod in 12 h (2026-10-15)
- **AND** it SHALL try at most 3 times, 30 s apart, then read `down`

#### Scenario: A stale URL is not reported as active

- **GIVEN** a Claude session URL was captured earlier but the current TUI reports that RC is down
- **WHEN** the pod-agent emits health
- **THEN** it reports `rcState: "down"` and does not report `rcActive: true`

#### Scenario: Missing liveness evidence remains unknown

- **GIVEN** the current pinned CLI exposes neither a live nor failed RC signal
- **WHEN** the pod-agent emits health
- **THEN** it reports `rcState: "unknown"` rather than guessing from a process, URL, or prior
  successful connection

#### Scenario: Login failure is distinct from bridge failure

- **GIVEN** the agent login is expired, or the Claude TUI is in its login flow, or the live pane shows
  a recognized auth-failure/OAuth-retry message
- **WHEN** the pod-agent classifies RC
- **THEN** it reports `rcState: "login-required"`, not `"down"`, and does not start RC recovery

#### Scenario: A stale credential does not hide a blocking OAuth error

- **GIVEN** the Claude credential file still appears valid but the live pane shows a recognized OAuth
  failure dialog such as invalid-code plus "Press Enter to retry"
- **WHEN** the pod-agent emits health
- **THEN** it reports `login-required`, not merely signed-in with RC down

#### Scenario: An in-progress bounded restore is reported distinctly from down or active

- **GIVEN** a bounded RC auto-restore attempt is currently owed and has not yet exhausted its cap
- **WHEN** the pod-agent emits health
- **THEN** it reports `rcState: "recovering"`, and `rcActive` remains `false` until the restore is
  actually observed to succeed

#### Scenario: An older pod image's absent rcState is treated as unknown

- **GIVEN** an older pod-agent image that never sends `rcState` in its health payload
- **WHEN** a newer consumer reads that health payload
- **THEN** it treats the missing field the same as `"unknown"` rather than erroring or assuming active

### Requirement: The pod auto-restores remote control when it dies while the login is valid

When an agent is authenticated (its login is valid) but remote control is not live — including
immediately after the owner re-runs `/login` mid-session — the pod SHALL re-establish remote control
itself, without the owner having to run `/remote-control` manually. This SHALL be bounded (a capped
number of attempts with backoff) and SHALL NOT fire while the agent is logged out or sitting at a
login/menu prompt. If it cannot restore remote control within the cap, the pod SHALL surface that
rather than retry indefinitely.

This SHALL hold for a DELIBERATE reconnect too, not only a pane-detected auth failure: when the owner
reconnects an agent (its credential is wiped and it is relaunched into `/login`), the pod SHALL clear
the now-dead remote-control session (so the pod stops reporting it "on") and owe an RC restore that
fires once the re-login completes — a manual reconnect previously left RC lost and the stale session
URL still reported as active. And `podway doctor --fix` SHALL detect a signed-in agent whose remote
control is down (not deliberately yielded to an external harness) and re-establish it, so the owner has
a recovery path when the automatic restore didn't fire.

Both the automatic restore path and the manual `/agent/rc-restore` endpoint SHALL consult the SAME
current `rcState` classification (not merely the credential file's expiry) before proceeding: a restore
attempt SHALL NOT run the greeter or spend a slot from the bounded attempt budget while the classified
state is `login-required` — including a LIVE blocking gate (a login menu or an OAuth retry dialog) that
the credential file alone does not see. `/agent/rc-restore` SHALL report which of these happened rather
than always answering as if an attempt were accepted.

#### Scenario: A live blocking login dialog is not spent from the restore budget

- **GIVEN** the primary agent's pane currently shows a recognized blocking login/OAuth-retry dialog
  while the credential file itself still parses as unexpired
- **WHEN** an automatic restore tick or a manual `/agent/rc-restore` call would otherwise run
- **THEN** the pod SHALL NOT run the greeter and SHALL NOT consume a bounded auto-restore attempt for
  it, and SHALL log that the restore was skipped because a login problem is blocking it

#### Scenario: The restore endpoint reports honestly when it cannot help

- **GIVEN** the primary agent's classified `rcState` is `login-required`
- **WHEN** `POST /agent/rc-restore` is called
- **THEN** the pod SHALL respond indicating the call was skipped for a login problem rather than
  reporting success, so the caller (doctor, or the cockpit) can tell "you must reconnect" apart from
  "an attempt was made"

#### Scenario: Remote control is restored after a mid-session re-login

- **WHEN** the owner runs `/login` to recover a mid-session logout and the agent becomes authenticated
  again while remote control is dead
- **THEN** the pod re-establishes remote control on its own and a fresh session becomes available,
  without the owner running `/remote-control`

#### Scenario: Auto-restore does not fire into a logged-out or mid-login agent

- **WHEN** the agent is not authenticated, or is sitting at a login/method menu
- **THEN** the pod does not attempt to re-establish remote control (the login/menu path is handled
  first), so it never drives remote control into a session that cannot accept it

#### Scenario: A bridge that will not come back is surfaced, not looped

- **WHEN** remote control cannot be re-established within the attempt cap
- **THEN** the pod surfaces that remote control could not be restored, rather than retrying forever or
  reporting it active

#### Scenario: A manual reconnect restores remote control after re-login

- **WHEN** the owner reconnects the primary agent (credential wiped, relaunched into `/login`) and then
  completes the re-login
- **THEN** the pod SHALL have cleared the dead session URL (so it does not report RC "on" off a stale
  session) and SHALL re-establish remote control once authed, without a manual `/remote-control`

#### Scenario: Doctor detects and fixes remote control that is down

- **WHEN** `podway doctor` runs on a pod whose Claude is signed in but has no live remote-control
  session, and RC was not deliberately turned off (yielded to T3)
- **THEN** doctor SHALL report it, and `--fix` SHALL ask the pod to re-establish remote control, then
  re-read the pod's health and report `fixed` from the OBSERVED resulting state, never from the
  restore request having merely been accepted

#### Scenario: Doctor does not attempt to fix a login-required state

- **GIVEN** the pod's classified `rcState` for Claude is `login-required`
- **WHEN** `podway doctor --fix` runs
- **THEN** doctor SHALL report a distinct finding directing the owner to reconnect/sign in, and SHALL
  NOT call the restore endpoint — only the owner's own sign-in can clear this state

#### Scenario: Doctor treats an unverifiable RC state as not a problem, not a false negative

- **GIVEN** the pod's classified `rcState` for Claude is `unknown` (including an older pod-agent image
  that sends no `rcState` field at all)
- **WHEN** `podway doctor` runs
- **THEN** doctor SHALL NOT report it as a confirmed failure and SHALL NOT translate a historical
  session URL or the pre-`rcState` heuristic into a false `down`/`active` claim

#### Scenario: An unknown RC state that never resolves is reported

- **GIVEN** each agent on `/healthz` carries `rcStateSince` (epoch ms of its last `rcState` change), and Claude's
  `rcState` has been `unknown` for 15 minutes or more on a login that can run remote control (`rcCapable` not false)
- **WHEN** `podway doctor` runs
- **THEN** it SHALL report `remote-control-unconfirmed` (warn, "Remote control not confirmed for N min"), and
  `--fix` SHALL try the same restore as for `down` and report `fixed` from the re-read state; an `unknown` younger
  than 15 minutes (early boot) or on a login that cannot run RC SHALL stay silent

#### Scenario: An added Claude on a pod whose main agent is Codex

- **GIVEN** the pod's main agent is Codex (so there is no greeter) and its pod-spec says `agentAuth: setup-token`
- **WHEN** `/healthz` reports the added Claude
- **THEN** its `rcCapable` SHALL be false, read from the pod-spec, not defaulted to true (test:2, 2026-11-04)

### Requirement: The greeter does not attempt remote-control against a logged-out agent

Enabling remote control types `/remote-control` into the agent and waits for a success signal. When
the agent's login is known-expired, that command is refused and can never succeed, so every
remote-control enable path SHALL consult the credential expiry signal (not merely the credential
file's presence) and short-circuit — logging the skip — rather than spending its retry budget on a
doomed attempt. This applies to the boot greeter, the resume re-enable, the added-agent greeter, and
the codex daemon start.

#### Scenario: Boot/resume RC enable skips a logged-out agent

- **WHEN** a remote-control enable path runs for an agent whose credential is known-expired
- **THEN** it does not type `/remote-control`, records that it skipped because the login is expired,
  and leaves the pod free to surface the "sign-in expired" state instead of appearing to retry

#### Scenario: A logged-out agent does not re-arm the RC attempt on every resume

- **WHEN** a pod whose agent login is expired is suspended and resumed repeatedly
- **THEN** the resume watcher does not re-run the full remote-control attempt each cycle for that
  agent, so it never loops typing a refused command

#### Scenario: A signed-in agent still enables remote control normally

- **WHEN** a remote-control enable path runs for an agent whose credential is present and not expired
- **THEN** it proceeds exactly as before, attempting `/remote-control` and confirming the session

### Requirement: An expired login does not stall an owner-initiated interrupt

A wedged remote-control attempt against a logged-out agent SHALL NOT delay a maintenance interrupt
(update/resize) — the platform proceeds to its bounded handoff and graceful-shutdown path regardless
of a stuck RC attempt.

#### Scenario: Update proceeds despite a logged-out agent

- **WHEN** an update is requested for a pod whose agent login is expired
- **THEN** the update's handoff and shutdown proceed within their bounded timeouts and are not held
  open by a remote-control attempt that cannot succeed

### Requirement: An idle pod returns its clean page cache

The pod-agent SHALL drop the guest's CLEAN page cache when the pod has been idle — no agent turn running
and low CPU — for a sustained period, and SHALL do so at most once per rate-limit window. It SHALL NEVER
trim while an agent turn is running, and SHALL never discard dirty data. With free-page reporting on, the
dropped cache returns to the host, so an idle pod stops holding memory it is not using.

#### Scenario: A pod goes quiet
- **GIVEN** a pod whose agent has been idle and whose CPU has been low for the idle period
- **WHEN** the rate-limit window allows
- **THEN** the pod-agent SHALL drop clean page cache once and log it

#### Scenario: The agent is working
- **GIVEN** an agent turn is running
- **THEN** the pod-agent SHALL NOT trim the cache

### Requirement: The pod-agent prunes dead Codex builds on its own

The pod-agent SHALL run the Codex release prune (keep the running release and any pending one, delete
the rest) five minutes after start and every six hours. Codex's built-in self-updater adds a ~350 MB
release every few days and never prunes; on 2026-10-01 podway dev held 22 dead builds (6.9 GB) because
the prune only ran when podway itself updated Codex.

#### Scenario: Codex updated itself
- **GIVEN** Codex's own updater installed a new release and left the old ones
- **WHEN** the pod-agent's next prune runs
- **THEN** only the running release (and a pending one, if named) SHALL remain

### Requirement: A schedule can fire once

`podway schedule add` SHALL accept a one-shot form — `--in MINUTES`, or `--once --at HH:MM [--tz IANA]`
(the next such time) — stored as a single moment. The pod-agent SHALL fire it once when that moment has
passed (while the agent can take a turn) and then remove it from the jobs file. `podway schedule list`
SHALL show each job's task. Before this, every one-off wake became a daily job that re-fired until an
agent deleted it (makore.app prod, 2026-09-03).

#### Scenario: Wake once in five minutes
- **WHEN** an agent runs `podway schedule add --name wake --in 5 --do "check the deploy"`
- **THEN** the job SHALL fire once about five minutes later and SHALL then be gone from `podway schedule list`

### Requirement: --help never acts

Any `podway` command given `-h` or `--help` SHALL print its usage and exit without side effects. Before
this, `podway bug --help` filed a real bug report and `msg send <pod> --help` would have sent "--help".

#### Scenario: Asking a command for help
- **WHEN** an agent runs `podway bug --help`
- **THEN** the usage SHALL print and no report SHALL be filed

### Requirement: A scheduled job is a script, an agent run, or a chat turn

`podway schedule add` SHALL accept exactly one of `--exec "<shell>"` (script job), `--prompt-file <path>`
(agent job) or `--do "<text>"` (chat job), with the existing calendar flags. A script job SHALL run on time
without waiting for the agent and SHALL message the agent only on a non-zero exit or timeout. Exit code 75 from
a script job means "needs attention", not failure: the run SHALL be logged with event `attention`, and SHALL
send `🔔 <job name>: <first non-empty output line, ≤200 chars>` plus the log path on EVERY such run; it SHALL
NOT count toward a failing streak, the `job-alert-held` age, or failure alerts, and SHALL end a failing streak.
A failing streak SHALL suppress only repeats of the same error (digits ignored); a different error notifies.
Held notices for one job coalesce into one line showing the latest text and a count, attention notices
separately from failure notices, so neither overwrites the other. An agent job
SHALL run as a separate headless agent process with the file as its prompt, SHALL NOT type into the main
session, and SHALL post one summary line when it ends unless its result is `OK`. A chat job keeps today's
behavior, with a one-line trigger. Every run SHALL be logged with its scheduled and started time.

#### Scenario: A pod with jobs from before job kinds is nudged once to re-audit them

- **WHEN** a pod-agent with job kinds first runs on a pod that has chat (`--do`) jobs and no
  `~/.podway/jobs-reaudit-v1` marker
- **THEN** it SHALL send the agent ONE one-line notice (when the agent is idle) asking it to move jobs that
  need no judgement to `--exec`, AI jobs that do not need the chat to `--prompt-file`, keep `--do` only for
  jobs that need the conversation, change nothing that writes code or data, and report to the owner; then
  write the marker. A pod with no chat jobs SHALL get the marker without a notice (owner, 2026-10-14).

#### Scenario: A plain HTTP call every hour

- **WHEN** a job is added with `--every 60 --exec "curl -fsS …"` and the agent is busy
- **THEN** it runs on time, nothing appears in the chat, and a failed call sends one short message

#### Scenario: A watcher reports an event with exit 75

- **WHEN** an `--exec` watcher exits 75 with `New order #12` as its first output line, twice in a row, and
  once more right after a failing run
- **THEN** each run types `🔔 <name>: New order #12 Log: …` (never "Script … failed"), is logged as
  `attention`, and no failure alert or `job-alert-held` is raised for it

#### Scenario: A daily AI routine

- **WHEN** a job is added with `--at 08:30 --prompt-file ~/ops/daily-routine.md`
- **THEN** a headless agent run does it at 08:30 even while the main session is busy, writes its log, and
  posts one summary line (or nothing when the result is OK)

#### Scenario: The busy fallback

- **WHEN** a chat job waits 30 minutes on a busy session
- **THEN** it is typed in as today; script and agent jobs never use this fallback

### Requirement: The pod reports update holds

`/healthz` SHALL report `updateHolds: [{ reason, since, until }]` — every active hold, so the control plane
can keep automatic updates off a pod whose work an update restart would kill. Explicit holds live in
`~/.podway/update-holds.json` (written by `podway hold`, so they survive a pod-agent restart); a hold
SHALL count only before its `until`, never more than 24 hours after its `since`, and — when it names a
holder `pid` — only while that process is alive, so a crashed or killed holder releases it. A scheduled
background run (`exec` / `agent` kind) SHALL hold updates while it is in flight, with the job's name as
the reason and its run timeout as `until`. A malformed or missing hold file SHALL mean no holds and never
break `/healthz`.

#### Scenario: A holder process dies
- **WHEN** the process named by a hold's `pid` is no longer alive
- **THEN** `/healthz` SHALL NOT report that hold

#### Scenario: A scheduled script is running
- **WHEN** an `exec` job's run has started and not finished
- **THEN** `/healthz` SHALL report a hold named after the job, and none once the run ends


### Requirement: /healthz reports the app bundle in use

`/healthz` SHALL include `bundleId`: the content of `/usr/local/lib/podway/current/VERSION` (a 16-hex
content ID, or `image` for an image's own files saved by the first bundle install), read ONCE when the process
starts (so the old process never reports a bundle switched in before its restart),
or null when the image has no releases. The control plane SHALL accept only those forms and store the value
on the pod (`pods.bundle_id`).

#### Scenario: A pod on an image without bundles
- **WHEN** `/usr/local/lib/podway/current/VERSION` does not exist
- **THEN** `/healthz` reports `bundleId: null`

### Requirement: The autopilot follows the owner's wake schedule and question setting

The pod-agent's autopilot (`autopilot.ts`) SHALL read `relentless.schedule` and `relentless.questions` from
the live pod spec and decide wakes, picks and defers with `@podway/shared/wake-schedule` — the same code the
dashboard uses for its summary and worked example — as specified in `relentless/spec.md`. Either key absent
or unparseable SHALL mean the previous behaviour exactly (the fixed back-off; pick iff `autopick`, defer iff
`wake`), so a pod whose dashboard never saved the new setting is unchanged.

#### Scenario: No saved schedule
- **WHEN** the spec's `relentless` block has only `hold`, `wake`, `autopick`
- **THEN** wakes SHALL come 20 idle minutes, then 20, 40, 80, 160 minutes, then every 4 hours, every day

### Requirement: The status tick backs off when nobody is watching

The pod-agent's status tick (`tickMs`, 3 s) and its window-list poll (1 s) each spawn tmux clients. When no
WebSocket client is attached, no HTTP request arrived and the session pane has not changed for 2 minutes
(`IDLE_AFTER_MS`), the tick SHALL run only every 5th time (`IDLE_TICK_EVERY`, i.e. every 15 s), and the 1 s
window-list poll SHALL run only while a WebSocket client is attached. An attach, any HTTP request or a pane
change SHALL return the tick to full speed on its next run. (Measured 2026-12-20: an idle pod went from 242 to
36 tmux spawns a minute and its VM's host CPU from 5.9 % to 3.0 % of a core.)

#### Scenario: Idle pod with no viewer
- **WHEN** no client is attached and nothing changed for 2 minutes
- **THEN** the watchdogs, link scan and status capture SHALL run every 15 s instead of every 3 s

#### Scenario: The owner opens the cockpit
- **WHEN** a WebSocket client attaches or an HTTP request arrives
- **THEN** the next tick SHALL run at full speed
