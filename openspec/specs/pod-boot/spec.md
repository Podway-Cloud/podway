# pod-boot Specification

## Purpose
Ensures Claude pods boot the agent with remote control enabled and a descriptive, safely-quoted session name that tolerates characters such as apostrophes, while leaving Codex pods' boot behavior unchanged. It exists so pods are remote-controllable and identifiable from first boot.
## Requirements
### Requirement: The pod's hostname carries its chosen name

First-boot init SHALL set the guest hostname from the pod's chosen name, sanitised to a valid
hostname, and SHALL leave the slug in place when the pod has no usable name. This must happen BEFORE
any agent's remote-control daemon starts.

The reason is not cosmetic: an agent app labels the pod by the name captured at its FIRST enrollment,
which is then fixed on the vendor's side — renaming the host later does not change it, and clearing
the local enrollment re-registers under the same identity and the OLD name (both verified live,
2026-07-29). First boot is therefore the only opportunity, and a pod renamed afterwards keeps its
original label in the agent app. That is a platform limit and SHALL be stated as such rather than
presented as a setting.

#### Scenario: A named pod

- **WHEN** a pod is created with the name "byo test"
- **THEN** its hostname SHALL be `byo-test` before any remote-control daemon starts

#### Scenario: An unnamed pod

- **WHEN** a pod has no name, or one that sanitises to nothing
- **THEN** the hostname SHALL remain the pod's slug

### Requirement: No agent may boot into a prompt nobody can answer

Agent CLIs SHALL be pinned by the image and SHALL NOT change underneath a pod. Where a component
updates itself and offers no way to disable that, the pod SHALL re-pin it on boot.

An agent's boot command SHALL suppress the CLI's own interactive gates — update offers, first-run
notices, permission acceptances. There is nobody at the keyboard on a pod, so such a prompt does not
delay the agent, it PREVENTS it: the pod looks alive, its remote control never comes up, and the
cockpit reports a healthy pod that does nothing (observed live, 2026-07-29, a Codex pod parked on
"Update available … Press enter to continue"). Keeping the CLI current is the image's job, not a
question to ask a window nobody watches.

#### Scenario: A self-updating component is re-pinned

- **WHEN** a pod boots with an agent runtime that has self-updated to a version the image did not
  ship
- **THEN** the pod SHALL restore the shipped version, so what a pod runs is what was reviewed and
  released — and SHALL keep the downloaded version on disk rather than deleting it

#### Scenario: The CLI offers an update at startup

- **WHEN** an agent CLI would prompt to update on launch
- **THEN** the pod SHALL start it with that prompt disabled, and the agent SHALL reach its session

### Requirement: An agent resumes its own conversation on restart

A pod that restarts — image update, crash, machine restart — SHALL bring each agent back into ITS
PRIOR conversation, not a new one, and SHALL re-run the environment's kickoff only on a genuine
first boot. This is what "your agent picks up where it left off" means, and it must hold for every
agent, not just the one it was first implemented for.

Starting fresh instead has two costs, both observed live (2026-07-29): the agent loses the context of
the work it was doing, and the user's agent app accumulates one identical session per restart (12 on
one pod) with no way to tell them apart.

On a restart the resumed agent SHALL be given a turn ("Resuming — where are we?") so it orients and
speaks instead of sitting silent in a session the owner sees as empty. This nudge SHALL be delivered
regardless of whether the environment declares a kickoff — a pod with NO kickoff MUST still receive it
on restart (it previously got the handoff note but no resume turn, and resumed silently).
When the pod's message inbox holds messages not yet marked done (the same rule as `podway msg inbox`),
the nudge SHALL also say how many and to run `podway msg inbox`: a message that lands just before an
update restart is otherwise never read, because nothing re-wakes the agent for it (2026-10-07).

#### Scenario: Restart with prior work

- **WHEN** a pod restarts and the agent has a recorded prior session
- **THEN** the agent SHALL resume that session and the kickoff SHALL NOT be re-run

#### Scenario: A pod with no kickoff still gets the resume nudge

- **WHEN** a pod that declares no kickoff restarts after having been greeted before
- **THEN** it SHALL still receive the "Resuming — where are we?" turn, not resume silently

#### Scenario: Open messages are named on resume

- **WHEN** a pod restarts with 2 inbox messages not marked done
- **THEN** the resume turn SHALL say the inbox has 2 open messages and to run `podway msg inbox`

#### Scenario: Genuine first boot

- **WHEN** an agent has no prior session
- **THEN** it SHALL start fresh and the environment's kickoff SHALL run

#### Scenario: The choice is made before launching

- **WHEN** deciding between resuming and starting fresh
- **THEN** the pod SHALL test for a recorded session rather than launch a resume and branch on its
  exit code — a resume that fails for any reason would otherwise fall through to a fresh session
  plus kickoff, accumulating one identical session per restart

### Requirement: An agent's runtime is seeded for any declared agent

Per-agent runtime assets baked into the image (notably Codex's standalone remote-control daemon)
SHALL be seeded onto the pod's volume when that agent appears ANYWHERE in the pod's declared agents —
not only when it is the primary. Keying on the primary meant a pod that gained an agent after launch
never received that agent's runtime, so its remote control could never start no matter how many times
the owner asked (found live 2026-07-29).

#### Scenario: Codex added to a Claude pod

- **WHEN** a pod declares `[claude-code, codex]` in any order
- **THEN** the Codex standalone daemon SHALL be seeded onto the volume, so remote control can start

#### Scenario: A pod without that agent

- **WHEN** a pod declares only `[claude-code]`
- **THEN** the Codex runtime SHALL NOT be seeded

#### Scenario: Codex added to a RUNNING pod, then signed in

- **WHEN** Codex is added to a live pod (boot already ran, so `~/.codex/packages/standalone` is absent) and
  the owner signs it in
- **THEN** the pod-agent SHALL copy the bundle's standalone build onto the volume (the same seed as boot:
  contents into the existing dir, relative `current`, owned by the pod user) and then start the daemon —
  the daemon refuses to run from the bundle path — without starting it from a half-copied tree
- **AND** the Codex window SHALL start Codex as soon as its login wrote the credential, instead of
  dropping to the PODWAY-AGENT-EXITED shell (podway ops, 2026-11-24)
- **AND** if the build cannot be supplied, the pod-agent SHALL log it once (not every tick) and report
  `codex-runtime-missing` on /healthz

### Requirement: The pod boots Claude with remote control enabled and a descriptive session name

When the launched agent is Claude, the pod's boot command SHALL enable Claude Code Remote Control
and set the session title so the session is controllable from, and findable by name in, the user's
Claude apps. Codex sessions are unaffected (no equivalent). The session title SHALL derive from the
pod's environment name and slug, and SHALL be sanitized so it can never break the `bash -lc '…'`
boot wrapper.

Because current Claude Code does not surface the `--remote-control` title in the app's session list,
the pod SHALL additionally `/rename` the session to the pod name — but ownership of that rename is
decided by RC SESSION IDENTITY, not by whether the pod-agent process restarted (a `coldStart` boolean
derived from process-restart cannot tell "the same RC session survived" from "a fresh one opened",
since the tmux-hosted Claude process — and the RC session it owns — can outlive a pod-agent-only
restart). Podway persists a hash (never the raw session id/URL) of the last RC session identity it
observed, in a mode-0600 state file. On each greet it compares the currently observed identity
(Claude Code's own bridge session id) against that persisted hash:

- the SAME identity as last time (e.g. the tmux-hosted Claude process survived a pod-agent-only
  restart, or a provider suspend that genuinely freezes the process in place — Fly's Machines
  suspend, not Incus's, whose suspend is a plain VM stop/start and therefore a cold boot like any
  other) → the pod SHALL NOT re-apply `/rename`, so a name Podway or the owner set is preserved;
- a DIFFERENT identity, or no persisted hash yet (first-ever observation, or a genuinely fresh/
  replacement session from an image update or crash restart) → the pod SHALL `/rename` to the pod
  name, and persist the new identity's hash;
- NO observable identity, but a persisted hash EXISTS → the pod SHALL NOT send `/rename` (it has
  recorded a session for this pod before and nothing proves the current one differs, so a rename
  could clobber a title the owner set) and SHALL leave the persisted hash untouched; the
  `--remote-control`/`/remote-control <title>` argument already sent is the best-effort path;
- NO observable identity AND no persisted hash → the pod SHALL `/rename` as best effort, persisting
  nothing (there is no identity to record). Nothing has ever been recorded for this pod, so no owner
  title can be clobbered, and the pod only reaches this step once remote control is confirmed
  ACTIVE — a confirmation it accepts from the terminal pane as well as from the session file. That
  asymmetry is a real window (the pane can report an active session before the session file exists
  to be read), and treating it as "unprovable, skip" would silently forfeit the naming behavior this
  requirement exists for.

#### Scenario: A restart's fresh RC session is named to the pod, not "Resume session context"

- **WHEN** a Claude pod's greeter observes an RC session identity that differs from the last one it
  persisted (e.g. an image update or crash restart opened a new remote-control session), or has no
  persisted identity yet
- **THEN** the pod SHALL rename it to the pod name so the owner recognizes it in their Claude app,
  rather than leaving it under an auto-generated content title, and SHALL persist the new identity's
  hash

#### Scenario: A suspend/resume does not clobber the owner's session name

- **WHEN** a pod is suspended and resumed on a provider whose suspend freezes the process in place
  (Fly), and the same RC session identity is observed as before
- **THEN** the pod SHALL NOT re-apply its pod-name rename, so a name the owner set themselves is kept

#### Scenario: An Incus suspend/resume is a cold boot, not a thaw

- **WHEN** an Incus pod is suspended (a plain VM stop) and resumed (a plain VM start) — the pod-agent
  process does not survive, unlike Fly's in-place Machines suspend
- **THEN** the pod resumes through the normal boot path (the same one an image update or crash uses),
  and the RC-session-identity comparison decides `/rename` from what it actually observes rather than
  from an assumption that suspend implies the same session survived

#### Scenario: A pod-agent-only restart does not imply a fresh Claude session

- **GIVEN** the pod-agent service restarts while the tmux-hosted Claude process and its RC session
  remain alive
- **WHEN** the greeter observes the same RC session identity it persisted before the restart
- **THEN** it SHALL NOT re-apply `/rename`, even though the pod-agent process itself just started

#### Scenario: An unobservable RC session identity does not clobber an already-recorded title

- **GIVEN** the greeter cannot read a current RC session identity from disk, AND it has a persisted
  identity hash from an earlier observation
- **WHEN** it enables remote control
- **THEN** it SHALL pass the pod title through the `--remote-control`/`/remote-control` argument as
  best effort, SHALL NOT send a separate `/rename`, and SHALL leave the persisted identity hash
  untouched

#### Scenario: An unobservable identity with nothing recorded is still named

- **GIVEN** the greeter cannot read a current RC session identity from disk, AND no identity hash has
  ever been persisted for this pod, AND remote control has been confirmed active (which the greeter
  accepts from the terminal pane as well as from the session file)
- **WHEN** it reaches the naming step
- **THEN** it SHALL send `/rename` as best effort — no owner title can exist to clobber — and SHALL
  persist nothing, since there is still no identity to record. Skipping here would forfeit the
  pod-naming behavior in the real window where the pane confirms an active session before the
  session file exists to be read.

#### Scenario: Claude pod boots remote-controllable and named

- **WHEN** a pod whose agent is Claude boots (either the authenticated path or the post-login
  respawn)
- **THEN** the `claude` invocation includes `--remote-control "<envName>: <slug>"`, and the generated
  command is valid shell

#### Scenario: A session name with an apostrophe does not break boot

- **WHEN** the derived session name contains a single quote or newline
- **THEN** it is sanitized (quotes/newlines removed, length-capped) and the boot command still parses

#### Scenario: Codex pods are unchanged

- **WHEN** a pod whose agent is Codex boots
- **THEN** the boot command contains no `--remote-control` flag

### Requirement: The app's Remote Control title follows Claude's own session title

Claude Code's local `/rename` (and so the greeter's) only writes a `custom-title` line into the session
transcript; the Claude app's RC title is derived server-side from the session's 1st and 3rd message,
so a scheduler line could become the title. A rename made IN the app also lands in the transcript as
a `custom-title` line. The pod-agent SHALL therefore, for a Claude primary only, about every 60 s,
set each live RC session's app title to the LAST `customTitle` in that session's transcript (read
from a bounded tail, never the whole file), or to the pod title if there is none, sanitized like the
boot title. It reads the title with `GET /v1/code/sessions/<id>` and writes it only when it differs,
with `PATCH /v1/sessions/<id>`, using the agent's own OAuth token. This API is not public: any
failure (missing token or session, non-2xx, network error, unexpected JSON) SHALL do nothing, never
throw, and be logged at most once per failure kind. It SHALL NOT run while RC is yielded to T3, while
the primary login is expired, or with `PODWAY_RC_TITLE_SYNC=0`.

#### Scenario: A job line that became the app title is put back

- **GIVEN** the transcript's last `custom-title` is "podway dev" and the app shows "⏰ backup — podway job start"
- **WHEN** the title sync runs
- **THEN** the pod-agent SHALL PATCH the RC session title to "podway dev" and log `rc_title_synced` once

#### Scenario: The sessions API refuses

- **WHEN** the title GET returns non-2xx, fails, or returns unexpected JSON
- **THEN** no PATCH SHALL be sent and the failure SHALL be logged once per kind, not every minute

### Requirement: The environment's .claude layer is seeded once the pod-spec is present

A pod's `.claude` layer (skills, rules, settings) is injected by the provider AFTER the guest is
up, so the boot-time run of the pod's init script can legitimately find no pod-spec yet. The init
script SHALL NOT mark the pod as seeded on such a pass, and the provider SHALL clear any seed
marker written before its injection, so the post-injection agent restart applies the layer. A
seeded layer SHALL be reported, and a spec that lists `claudeFiles` without a corresponding
`/etc/podway/claude` directory SHALL be reported as an error rather than passing silently.

#### Scenario: Init runs before the provider pushes the pod-spec

- **WHEN** the init script runs with no `/etc/podway/pod-spec.json` present
- **THEN** it seeds nothing, writes no seed marker, and logs that the seed is deferred

#### Scenario: The agent restarts after injection

- **WHEN** the provider has pushed the init files and restarts the pod agent
- **THEN** the init script seeds the `.claude` layer (BYO repos at `~/.claude`, prebuilt workspaces
  at `~/work/.claude`) and logs the file and skill counts

#### Scenario: The layer is missing despite being declared

- **WHEN** the pod-spec lists `claudeFiles` but `/etc/podway/claude` does not exist
- **THEN** the init script logs an error stating the env's skills and rules will not be active

### Requirement: The pod-spec's cockpit link points at the cockpit, and deep-links to a tab

`/etc/podway/pod-spec.json`'s `cockpitUrl` SHALL be the pod's COCKPIT — `<appOrigin>/dashboard/pods/<slug>`
— never the bare web terminal at `<appOrigin>/pods/<slug>`, which is a different page. In-pod tooling
and agents hand this link to the owner, so pointing it at the terminal strands them on a page with
none of the controls they were sent for. One shared builder writes this spec for every provider, so
the value is wrong on every pod when it is wrong at all.

The cockpit SHALL accept `?tab=<control|settings|secrets|stats|activity|details>` so a link can open
directly on the surface the owner needs, and in-pod tooling SHALL use that rather than emitting a
bare link plus written navigation directions.

An image update SHALL repair a `cockpitUrl` already written in the terminal form, because the update
path otherwise preserves the pod-spec verbatim — so a pod created before the builder was corrected
would keep handing its owner the wrong link forever, however many times it updated. The repair SHALL
be narrow: only the exact `<origin>/pods/<slug>` → `<origin>/dashboard/pods/<slug>` rewrite, leaving an
already-correct, absent, or unrecognised value untouched so it cannot clobber a deliberate one.

#### Scenario: An existing pod's wrong cockpit link is healed by an update

- **GIVEN** a pod whose spec carries the terminal-form `cockpitUrl` from before the builder was fixed
- **WHEN** it takes an image update
- **THEN** its spec is re-pushed with the cockpit-form URL, so in-pod tooling starts handing the owner
  the right link — rather than the fix reaching only newly-created pods

#### Scenario: A secret request links straight to Secrets

- **WHEN** the agent runs `podway secrets request <KEY>` and hands the owner the printed link
- **THEN** the link is the cockpit's Secrets tab (`…/dashboard/pods/<slug>?tab=secrets`), which opens
  there directly — not a terminal URL, and not a bare cockpit link with "go to Settings → Secrets"
  (secrets is its own tab, not a child of Settings)

### Requirement: The pod-spec stays current when the owner changes a spec-backed field

`/etc/podway/pod-spec.json` is written once at launch and read in-pod by the `podway` CLI, the
doctor, and the agent boot. When the owner changes a field that the spec carries — preview
visibility (`previewPublic`), display name (`podName`), or lifecycle policy — the control plane
SHALL push the new value into the running pod's spec, so in-pod tooling reports the CURRENT value
rather than the launch-time one. Preview visibility is security-load-bearing: agents are told to
trust `podway info`/`podway visibility`, so a stale value there could lead an owner to expose or
over-restrict an app. The push SHALL be best-effort — it MUST NOT fail the owner's change, since the
`pods` record remains the source of truth (the edge enforces visibility from the record, not the
spec) — and a `podway visibility` command SHALL report the pod's current preview visibility.

#### Scenario: Toggling preview visibility updates the in-pod value

- **WHEN** the owner flips a running pod's preview between public and owner-only
- **THEN** the control plane pushes `previewPublic` into `/etc/podway/pod-spec.json`, so `podway
  info` and `podway visibility` report the new value rather than the launch-time one

#### Scenario: The pod is unreachable when the field changes

- **WHEN** the pod is suspended or unreachable at the moment of the change
- **THEN** the change still succeeds (the record is authoritative) and the spec push is skipped
  rather than erroring

### Requirement: Assembled project rules refresh without clobbering user edits

The env-rules → project `CLAUDE.md` assembly SHALL refresh when the environment's rules change,
using a content-hash marker to distinguish podway's own last write from a user edit: an untouched
assembled file is regenerated; a user-edited file is NEVER overwritten (the user's edit outranks the
refresh, permanently); a pre-marker file whose provenance is unknown is left alone. BYO pods are
never written into. (Was seed-once on the persistent volume — a shipped rule change never reached
existing pods; 2026-07-28 seed-once audit.)

#### Scenario: Rules change, file untouched

- **WHEN** the seed re-runs and the assembled `CLAUDE.md` matches the recorded hash of podway's
  last write, but the current rules assemble to different content
- **THEN** the file SHALL be regenerated from the current rules and the hash updated

#### Scenario: User edited the file

- **WHEN** the file's hash differs from the recorded marker
- **THEN** it SHALL be left exactly as the user wrote it

#### Scenario: No marker exists

- **WHEN** a `CLAUDE.md` exists but no hash marker does (a pre-marker pod)
- **THEN** the file SHALL NOT be modified — ambiguous provenance is treated as the user's

### Requirement: Boot gives dev its home but never touches Docker's data
Every boot SHALL give `dev` ownership of `/home/dev` EXCEPT Docker's data-root (`~/.docker-data`).
Container image layers and volumes keep the owners their containers set; a recursive chown there
re-owned them to uid 1000 on every boot, so a container running as its own user (Paca's RustFS,
uid 10001) lost access to its volume after a restart (2026-10-07), and app pods paid a full-tree
chown per boot.

#### Scenario: A non-root app container survives a restart
- **GIVEN** an app container that runs as uid 10001 and owns its volume
- **WHEN** the pod restarts
- **THEN** the volume SHALL still belong to uid 10001 and the app SHALL come back healthy

Every pod-agent start (boot, night bundle apply) SHALL re-own to `dev` ONLY paths under `/home/dev` that
`root` owns. A path owned by any other uid — a container's bind mount anywhere in the home, such as
`~/ops/espo/db` for MariaDB (uid 999) — SHALL keep its owner, and so SHALL everything under it. The old
`chown -R dev` of every top-level entry re-owned that bind mount at 01:09 on 2026-11-04 and -05 (night
bundle apply) and MariaDB failed with EACCES.

#### Scenario: A bind mount owned by a container uid survives a pod-agent restart
- **GIVEN** `~/ops/espo/db` owned by uid 999 and a root-owned folder under `~/ops`
- **WHEN** the pod-agent restarts
- **THEN** `~/ops/espo/db` and its files SHALL still belong to uid 999, and the root-owned folder SHALL belong to `dev`

### Requirement: A template's prebuilt node_modules is used only while the app still matches it

On every boot, a template pod SHALL bind-mount the image's prebuilt `node_modules` (owned by `dev`)
only while the workspace's `package.json` has the SAME `dependencies` and `devDependencies` as the
template's (key order, name and scripts ignored), or has no `package.json` yet. Once they differ, the
pod SHALL NOT bind-mount: `node_modules` SHALL be a real, `dev`-owned folder on the persistent volume,
so packages the app added survive image updates. ("Keep it", 2026-10-16: an Expo app on a
nextjs-starter pod lost its packages on an update, and its `npm install` hit EACCES on the root-owned
image copy.)

#### Scenario: The app added a package

- **WHEN** a template pod boots and its `package.json` dependencies differ from the template's
- **THEN** `node_modules` SHALL stay on the volume (no bind-mount) and be owned by `dev`

### Requirement: Boot frees the env templates' node_modules the pod does not use

The image carries every Next template's prebuilt `node_modules` (about 2.3 GB of the 9.6 GB root
disk), but a pod only ever bind-mounts its own: `envName` is fixed at create and kept across
recreates, and no flow reads another template's `node_modules`. On every boot (an image update
restores the root disk), in the background, a pod SHALL delete `/opt/env-templates/*/node_modules`
for every template except `/opt/env-templates/<envName>/node_modules`, and log the bytes freed.
Template source trees SHALL stay. A pod whose env has no Next template (byo-project, an app) keeps
none. An empty or malformed `envName` SHALL delete nothing. Nothing under `/home` is touched.

#### Scenario: A nextjs-starter pod boots

- **WHEN** a pod with `envName` `nextjs-starter` boots
- **THEN** only `/opt/env-templates/nextjs-starter/node_modules` SHALL remain, and the log SHALL say how many bytes were freed
- **AND** a second boot SHALL free 0 bytes

#### Scenario: The envName is unknown

- **WHEN** the pod-spec has no `envName`
- **THEN** no template `node_modules` SHALL be deleted

### Requirement: A cloned repo's packages are installed before its dev server starts

When first-boot setup clones a repo (bring-your-own GitHub repo or a repo URL) whose `package.json`
exists and which has no `node_modules`, it SHALL install the packages with the repo's own package
manager (by lockfile) BEFORE the first dev-server start. (A new user's Astro repo, 2026-10-17: the dev
server started with no packages, "astro: not found", and the boot health check had already run before
the clone landed.)

#### Scenario: A bring-your-own Astro repo
- **WHEN** setup clones a repo with `package.json` and `package-lock.json` but no `node_modules`
- **THEN** it SHALL run `npm install` before starting the dev server

### Requirement: Only one first-boot setup runs at a time

The background first-boot setup in `init.sh` SHALL hold an exclusive lock (`flock` on
`/run/podway-setup.lock`, `pb_setup_lock`) for its whole run and release it before it starts the dev
server and startup commands. When `init.sh` runs again while a setup is still going (a new pod's
pod-agent restarts about 30 s after first boot, before the setup marker exists), the second run SHALL log
"setup already running" and start nothing. A setup that crashed or was cut by a reboot holds no lock, so
the next boot runs setup again. (male-zebra-5d96, 2026-12-01: two OpenClaw setups ran side by side, both
configure runs failed, and the gateway restarted 2300 times.)

#### Scenario: The pod-agent restarts during first-boot setup
- **WHEN** `init.sh` runs while the first setup's subshell still holds the lock
- **THEN** no second setup starts, and the first one finishes alone

### Requirement: First-boot setup survives a pod-agent restart

Right after taking the lock, the setup subshell SHALL move itself out of `podway-agent.service`'s cgroup
into its own transient systemd scope (`podway-setup-<pid>.scope`, `pb_own_scope`, via `busctl`
`StartTransientUnit`), so a `systemctl restart podway-agent` (the provider's bundle apply ~40 s after a
new pod's setup starts) cannot kill it. Without systemd (Docker/self-host) the call is a no-op: a restart
there restarts the container and the next boot re-runs setup. (compact-swift-6dca, 2026-12-13: the
restart killed the subshell but not its `su -` children, which kept the lock; the app deployed but
`.podway-setup-done` was never written and the pod sat on "Setting up…".)

#### Scenario: The bundle apply restarts pod-agent mid-setup
- **WHEN** `podway-agent` is restarted while a first-boot setup is still running
- **THEN** the setup keeps running in its own scope, writes the setup marker, and starts the dev server

### Requirement: One init run decides from one snapshot of the pod-spec

`init.sh` SHALL copy `/etc/podway/pod-spec.json` once at its start (`pb_snapshot_spec`) and read only that
copy in the whole run, `refresh-common.sh` included (`SPEC` / `PODWAY_SPEC`): the provider pushes the live
file from outside, at any moment. A run that starts without a spec (and without a valid backup on the home
volume) SHALL seed nothing and start no setup; the post-push restart does both. A file that is not valid
JSON yet is still being written: init SHALL wait up to 10 s for it, then go on without it, and SHALL never
put it in the backup. (4 pods, 2026-12-18..21: envName was read as empty, then the setup steps from the
spec that had just landed; setup ran in an empty `~/work` and was marked done.)

#### Scenario: The spec lands in the middle of a run
- **WHEN** init started without a spec and the provider pushes it one second later
- **THEN** that run starts no setup and writes no setup marker, and the next run copies the template and runs setup

### Requirement: A failed first-boot setup is retried and never counts as done

Every setup step SHALL run (a later step may be the one that closes an open app), and setup SHALL count as
failed when ANY step, the template copy, or the repo clone failed. The step list SHALL run up to 3 times in
one setup, with pauses of 60 and 120 s, so an app that is up but not ready yet does not end setup for good.
After that, setup SHALL write `~/.podway-setup-failed` (never `.podway-setup-done`), log "setup FAILED", and
run again at the next `init.sh` run — unless the app answers by then (any HTTP status below 500 on its
health URL; init waits for a container that is still starting). Someone fixed that app by hand, and an admin
step could stop it, so init SHALL leave it running and keep the failed marker with the text `app-answers`:
an answer does not prove that the admin is the owner's, so the `setup-failed` issue stays and says so until
the agent or owner writes `.podway-setup-done`. App watch SHALL NOT report such an app as down, and SHALL
still not restart or upgrade it. A retry SHALL wait for the app secrets, SHALL NOT write over a file that
is already in `~/work`, and SHALL NOT run on a pod with `.podway-setup-done`. Environments' setup steps SHALL
therefore be safe to run twice: `.env` is written only when missing, and an admin step passes when the admin
already exists with the pod's own password. The agent's start waits for either marker (at most 10 min).
`/healthz` SHALL report the issue `setup-failed` until a later setup succeeds, and `podway doctor --fix` SHALL
mark a dead setup failed, not done, and leave alone one that still holds the setup lock.

#### Scenario: The app is not ready when its admin step runs
- **WHEN** the admin step fails and stops the app, and the app would be ready a minute later
- **THEN** setup deploys it again, the admin step passes, and the pod is marked done

#### Scenario: The app was fixed by hand after a failed setup
- **WHEN** the pod restarts and the app answers on its health URL
- **THEN** no setup step runs, the app keeps running, and the warning stays visible

#### Scenario: Every try fails
- **WHEN** the third run fails too
- **THEN** the pod has the failed marker and no done marker, the agent opens without waiting, and the next
  pod restart runs setup again with the same `.env` and data volumes

### Requirement: Boot health is checked and recorded

After boot, the pod SHALL verify (in the background, never delaying or failing the boot) that a
workspace with a dev script has a populated `node_modules` and a dev server answering on the
preview port, applying the restore when `node_modules` is empty — the app's own package manager by
lockfile (`pnpm-lock.yaml` → pnpm, `package-lock.json` → npm, else pnpm) — and SHALL record the
verdict durably where the owner and agent can read it. When the auto dev server is disabled, the app
installs its own packages, so the check SHALL NOT run a second install that would race it.
Failures SHALL be loud in the boot log — a dead preview URL must never again be the first symptom.

#### Scenario: Bind-mount silently failed

- **WHEN** a dev-script workspace boots with an empty `node_modules`
- **THEN** the health check SHALL run the restore, restart the dev-server path, and record the
  remediation

#### Scenario: Dev server never answers

- **WHEN** the dev server does not answer on the preview port within the grace window (after any
  first-boot setup completes)
- **THEN** the check SHALL record the failure and surface the tail of the dev log in the boot log

### Requirement: The auto dev server can be durably disabled

A workspace with a `dev` script is auto-served (`pnpm dev` on the preview port) at boot and supervised
thereafter. A pod that instead serves its OWN process on the preview port (e.g. a production build via
an agent-declared startup command) SHALL be able to durably turn the auto dev server OFF, so podway
does not race it for the port or overwrite its build artifacts. The opt-out SHALL be a persistent flag
under `~/.podway` (surviving every restart), toggled by an explicit command. While the flag is set,
neither the boot path NOR the supervisor SHALL launch or relaunch the auto dev server, and removing
the flag SHALL restore the normal auto-serve behavior. (Distinct from the transient `dev stop`, which
only pauses supervision briefly.)

#### Scenario: Disabled dev server is not started at boot or by the supervisor

- **WHEN** the durable disable flag is present and a dev-script workspace boots (or the supervisor runs)
- **THEN** the auto dev server SHALL NOT be launched or relaunched, leaving the preview port to the
  pod's own process

#### Scenario: Re-enabling restores the auto dev server

- **WHEN** the durable disable flag is removed
- **THEN** the auto dev server SHALL be eligible to run and be supervised as normal again

### Requirement: Agent-declared startup commands are re-launched on every boot

Because a pod restart (Update, Suspend, Resize, or a host reboot) kills all running processes and
only the home volume persists, an agent SHALL be able to declare long-running startup commands that
the boot path re-launches on every boot. Declared commands SHALL be read from `~/.podway/startup.json`
— on the persistent home volume and deliberately outside `~/work`, so the declaration never lands in
a BYO user's committed repository — as an object with a `commands` array whose entries are
`{ slug, command, enabled }`.

On every boot, after the workspace is in place, the boot path SHALL launch each enabled command as
the workspace-owning `dev` user in the background, capturing its pid and output under
`~/.podway/startup/<slug>.pid` and `~/.podway/startup/<slug>.log`. Before launching a command, the
boot path SHALL skip it when its recorded pid is still alive, so a command that survived (or was
already relaunched) is never double-started. The mechanism SHALL never modify `~/work`.

#### Scenario: Declared command relaunched after a restart

- **GIVEN** `~/.podway/startup.json` declares an enabled command whose process was killed by a restart
- **WHEN** the pod boots
- **THEN** the boot path SHALL relaunch the command as `dev`, recording its pid and log under
  `~/.podway/startup/`

#### Scenario: A live command is not double-started

- **GIVEN** a declared command whose recorded pid is still alive
- **WHEN** the boot path evaluates startup commands
- **THEN** it SHALL NOT start a second copy of that command

#### Scenario: A disabled command is not launched

- **WHEN** a declared command has `enabled: false`
- **THEN** the boot path SHALL NOT launch it

#### Scenario: BYO workspace is untouched

- **WHEN** startup commands are evaluated on a pod whose `~/work` holds a user's repository
- **THEN** the declaration and all pid/log state SHALL live under `~/.podway/` and `~/work` SHALL NOT
  be modified

#### Scenario: One out-of-memory kill does not take down every pod process

- **GIVEN** the kernel OOM killer kills one process in the pod-agent service (for example a headless
  browser)
- **WHEN** other processes (the agent session, a startup command) run in the same service
- **THEN** the pod-agent service SHALL keep running (`OOMPolicy=continue`) and those other processes
  SHALL NOT be stopped or relaunched

### Requirement: An agent can restart, stop, or start a declared startup command by slug

Boot-time relaunch and crash supervision cover a command across restarts and crashes, but an agent
that ships new code to a declared command (e.g. a custom ops server) needs to RELOAD it without
restarting the whole pod. The in-pod `podway` CLI SHALL expose per-slug control of a declared startup
command — `podway startup restart|stop|start <slug>` — routed through the pod-agent so it shares the
supervisor's pause/pidfile contract and never races the watchdog. A `restart` SHALL stop the process
gracefully and relaunch it through a fresh login shell, so it comes up on the latest on-disk code with
the pod's secrets re-sourced. A `stop` SHALL be session-only — the declaration stays registered and
the next boot relaunches it; `remove` remains the way to unregister. Hand-killing a supervised process
is NOT the sanctioned path (the watchdog races it). Whoever launches it (init.sh or the pod-agent), a startup command SHALL
run as the pod user WITH that user's supplementary groups (e.g. `docker`), so a command that works in
the agent's shell also works under supervision.

A declared command MAY record the TCP port it binds (`podway startup add --port`). When a port is
declared, `stop` and `restart` SHALL free that port reliably: after signalling the tracked pid, the
pod SHALL identify whatever process still listens on the port — even one the pidfile never tracked
(e.g. a grandchild whose command line does not match the declared command) — terminate it
(escalating from SIGTERM to SIGKILL), and WAIT for the port to actually clear before a `restart`
launches the replacement. Without this, a slow-to-exit or untracked prior instance leaves the new one
crash-looping on "address already in use", and a `stop`/`restart` that only touched the registry
would falsely report success while stale code kept serving.

Independently of a declared port, a `stop`/`restart` SHALL reap the tracked process's whole descendant
TREE, not merely its process group. The process that actually binds the port is frequently a grandchild
that has ESCAPED the tracked pid's group (a wrapper or framework that starts its own session), which a
group-kill alone leaves alive holding the port. The pod SHALL capture the descendant tree while the
parent is still alive (once it dies, children reparent to init and the link is lost) and terminate every
member (SIGTERM then SIGKILL) — so a restart frees the port even when no `--port` was declared.

Per-slug commands SHALL be serialized: while a `stop`/`start`/`restart` for a slug is in flight, another
command for the SAME slug SHALL be refused rather than run concurrently. Overlapping commands otherwise
spawn multiple replacements that all crash-loop on the port until the supervisor backs off.

#### Scenario: Restart frees the port even with no declared port

- **GIVEN** a running startup command with NO declared port whose real listener is a grandchild that
  escaped the tracked pid's process group
- **WHEN** the agent runs `podway startup restart <slug>`
- **THEN** the pod SHALL reap the whole descendant tree and free the port before relaunching, so the
  replacement binds instead of crash-looping on "address already in use"

#### Scenario: An overlapping command for the same slug is refused, not raced

- **GIVEN** a `podway startup restart <slug>` already in flight
- **WHEN** a second `restart`/`start`/`stop` for the SAME slug arrives before it finishes
- **THEN** the pod SHALL refuse the second command rather than spawn a competing process

#### Scenario: Restart reloads a declared command on the latest code

- **GIVEN** a declared, running startup command whose on-disk code changed
- **WHEN** the agent runs `podway startup restart <slug>`
- **THEN** the pod SHALL stop the process without the watchdog racing the swap and relaunch it via a
  fresh login shell, so it runs the new code with re-sourced secrets

#### Scenario: Restart of a port-declared command frees the port before relaunch

- **GIVEN** a declared command with a declared port whose real listener is a process the pidfile did
  not track (an untracked child/orphan still bound to the port)
- **WHEN** the agent runs `podway startup restart <slug>`
- **THEN** the pod SHALL terminate whatever holds the declared port (SIGTERM then SIGKILL) and wait
  for the port to be free before launching the replacement, so the new instance binds instead of
  crash-looping on "address already in use"

#### Scenario: Stop is session-only, start launches a not-yet-running command

- **WHEN** the agent runs `podway startup stop <slug>`
- **THEN** the pod SHALL stop the process and NOT respawn it this session, leaving the declaration
  registered so the next boot relaunches it
- **AND WHEN** the agent runs `podway startup start <slug>` on a registered command that is not running
- **THEN** the pod SHALL launch it and record its pid, without waiting for the next boot

### Requirement: Long-running processes that die MID-RUN are restarted, supervised

Boot-time relaunch alone left a gap: a declared startup command (or the dev server) killed mid-run
— most commonly by the out-of-memory killer — stayed dead until the next reboot, with the preview
dark and nothing telling the owner. The pod SHALL supervise its declared long-running processes
between boots: when a process whose pid was recorded is found dead, it SHALL be relaunched the same
way boot launches it, under the same capped-and-backed-off repair policy as agent repairs, and the
repair SHALL be reported (with `cause: oom` when a kill was just observed) so it reaches the owner
as an incident. A repeatedly-dying process SHALL be backed off (surfaced as a critical issue naming
the owner's slug) but NEVER permanently abandoned: EVERY supervised target — the dev server AND any
`podway startup` command — SHALL get a spaced-out recovery attempt (~every 10 minutes) so an
unattended pod heals itself rather than staying dead until a reboot. Before a recovery respawn the
pod SHALL clear any SURVIVOR of that command still holding its port (an incompletely-killed prior
generation is the usual crash-loop cause: every respawn dies `EADDRINUSE`). A backed-off process
SHALL also be recoverable IMMEDIATELY by the owner — `podway startup restart <slug>` (or `podway dev
restart`) and `podway doctor --fix` — each of which clears the cap, clears the survivor, and respawns
on the latest code. Owner-facing guidance SHALL point at these real actions, never at a nonexistent
"restart the pod" control.

Supervision SHALL strictly restart what DIED — never start what never ran (a missing pidfile means
boot owns the first launch), and never resurrect a removed or disabled declaration (the declaration
is re-read each pass).

#### Scenario: An OOM-killed startup command comes back without a reboot

- **GIVEN** a declared command whose recorded pid is dead, shortly after an observed OOM kill
- **WHEN** the supervisor next evaluates the pod
- **THEN** the command SHALL be relaunched as `dev` with its pid re-recorded, and the repair
  reported with `cause: oom`

#### Scenario: The dev server is not double-bound

- **GIVEN** the dev-server pidfile is dead but something (e.g. a hand-run `pnpm dev`) already
  answers on the app port
- **WHEN** the supervisor evaluates the dev server
- **THEN** it SHALL NOT start a second copy

#### Scenario: A never-started or removed command is left alone

- **WHEN** a declared command has no recorded pidfile, or a dead process's declaration has been
  removed or disabled
- **THEN** the supervisor SHALL NOT launch it

#### Scenario: A flapping process is backed off but self-heals

- **GIVEN** a supervised process (dev server OR a `podway startup` command) that keeps dying
- **WHEN** its repair attempts exhaust the shared repair policy
- **THEN** the supervisor SHALL stop the tight relaunch loop and surface a critical issue, but SHALL
  keep making a spaced-out recovery attempt so the process comes back without a reboot — the pod is
  never wedged until the owner restarts it

#### Scenario: A survivor holding the port is cleared before recovery

- **GIVEN** a supervised process was killed incompletely, so an old instance still holds its port and
  every respawn dies `EADDRINUSE`
- **WHEN** the pod makes a recovery respawn (or the owner runs `podway startup restart <slug>`)
- **THEN** it SHALL first kill the surviving instance of that command so the fresh process can bind

#### Scenario: doctor --fix recovers a backed-off process

- **WHEN** the owner runs `podway doctor --fix` on a pod with a backed-off `startup` process
- **THEN** doctor SHALL clear the cap, clear any port-holding survivor, and respawn it on the latest
  code — not merely report it — and the owner guidance SHALL NOT tell the owner to "restart the pod"
  naming the process

### Requirement: The agent restarts the dev server without fighting the supervisor

Because the dev server is supervised, an agent that restarts it by hand — most often to load a
secret added after boot — races the supervisor: the kill is indistinguishable from a crash, so the
supervisor relaunches the very process the agent just killed, and the ensuing hard-kill loop corrupts
the build cache into a genuine crash-loop (observed on a real pod, 2026-08-11). The pod SHALL provide
a sanctioned dev-server lifecycle (`podway dev restart | stop | start`) that the agent uses instead
of a raw kill. A restart SHALL pause supervision for the swap so the supervisor never races it, stop
the process cleanly, relaunch through a fresh login shell (which RE-SOURCES the pod's secrets), and
reset the process's repair cap. A stop SHALL leave the process stopped (its pidfile removed so the
supervisor treats it as intentionally down, not crashed) until an explicit start. The pause SHALL be
time-bounded so a restart that dies mid-swap can never disable crash-recovery permanently.

The supervised dev server SHALL be DISCOVERABLE from inside the pod — surfaced by `podway dev`,
`podway startup list`, and `podway doctor`, with its restart policy and capped state — and each
supervisor respawn SHALL leave a human-readable line in the process's own log, so an agent is never
left inferring that an invisible supervisor exists.

#### Scenario: A sanctioned restart is not fought

- **GIVEN** the dev server is supervised
- **WHEN** the agent runs `podway dev restart`
- **THEN** supervision SHALL be paused for the swap, the old process stopped and a fresh one launched
  through a login shell that re-sources secrets, and the supervisor SHALL NOT relaunch a competing copy

#### Scenario: A deliberate stop stays stopped

- **WHEN** the agent runs `podway dev stop`
- **THEN** the process SHALL be stopped and its pidfile removed, and the supervisor SHALL treat the
  missing pidfile as intentional and NOT relaunch it until `podway dev start`

### Requirement: Dev-server supervision counts outcomes and self-heals

The supervisor SHALL judge a dev-server respawn by whether it actually SERVES, not merely whether it
was launched: a respawn that answers on the preview port SHALL clear the process's repair history (a
healthy restart never accrues toward the cap), while a respawn that comes up but never serves SHALL
count as a failed serve. After a respawn that failed to serve, the supervisor SHALL wipe the dev
server's build cache (`.next`) before the next attempt, since a hard kill mid-build is the common
cause. Once the dev server is capped, the supervisor SHALL still attempt a single spaced-out recovery
(build-cache wiped first) on a long cooldown, so an unattended pod self-heals rather than staying
wedged until a reboot. This self-heal is opt-in to the dev server; the agent watchdog SHALL remain a
hard stop at the cap, so a deliberately-quit agent is never put back. The build-cache wipe SHALL apply only to the dev server: a recovery of any other
startup entry SHALL NOT touch `~/work/.next` (a time-boxed probe on crypto sail club wiped the site's cache
twice, 2026-11-13).
A startup command (not the dev server) that exits with code 0 is FINISHED: the supervisor SHALL NOT restart it,
SHALL clear its failure state (no "keeps failing" finding, no auto bug report) and SHALL log one line saying how to
start it again (`podway startup restart <slug>`). A timed job that ends on purpose was restarted, flagged and
bug-reported on crypto sail club (2026-11-15); the runtime rules tell agents to end such a job with exit 0.

#### Scenario: A healthy restart does not accrue toward the cap

- **GIVEN** the dev server is respawned and then answers on the preview port
- **WHEN** the supervisor checks the outcome
- **THEN** it SHALL clear that process's repair history, so a later crash starts from a full budget

#### Scenario: A corrupted build cache is recovered

- **GIVEN** a dev-server respawn that came up but never served
- **WHEN** the supervisor next relaunches it
- **THEN** it SHALL delete the workspace's `.next` build cache before relaunching, and SHALL NOT touch
  anything else under `~/work`

#### Scenario: A capped dev server self-heals on a cooldown

- **GIVEN** the dev server has exhausted its repair budget (capped)
- **WHEN** the recovery cooldown has elapsed since the last attempt
- **THEN** the supervisor SHALL make one recovery attempt (build cache wiped first); a served result
  SHALL clear the cap, and the agent watchdog's own cap SHALL be unaffected by this dev-server-only path

### Requirement: Pod resource-metrics history survives suspend/resume and recreate

The Stats sampler SHALL persist its sample ring to the pod's /home/dev block volume and restore it
on start, so resource history is not lost when the agent process ends (a suspend/resume, or an
image-update recreate). Writes SHALL be atomic (temp file + rename) and best-effort — a failed or
corrupt write SHALL never crash the agent, and an unreadable history SHALL start clean. Samples are
timestamped, so a suspended stretch is a real gap.

#### Scenario: History restored after resume

- **WHEN** the agent restarts (suspend/resume or recreate) and a persisted history exists on the volume
- **THEN** the sampler restores the prior samples (newest up to the cap) before taking new ones

#### Scenario: A suspended stretch is visible

- **WHEN** the Stats chart renders a series whose adjacent samples are more than a few sample
  intervals apart in time
- **THEN** it breaks the line at that point and marks the gap, rather than drawing a continuous line

### Requirement: The greeter answers the bypass-permissions gate

Claude launched with `--dangerously-skip-permissions` (used for a `bypassPermissions` env) shows an
interactive "Bypass Permissions mode" acceptance gate. Verified on a live pod (Claude 2.1.215,
2026-07-28): **no configuration key or flag suppresses this gate** — `bypassPermissionsModeAccepted`,
`hasTrustDialogAccepted`, and `--allow-dangerously-skip-permissions` were all present/tried and the
gate still appeared. It therefore cannot be prevented and MUST be answered. The greeter SHALL detect
this specific gate and accept it (select "Yes, I accept"), because the gate asks whether the machine
is a sandboxed, restorable container — which is exactly what a pod is. Acceptance is bounded (a small
maximum per greet) so a mis-detection cannot loop, and the answerer SHALL be distinguishable from the
working "bypass permissions on" status line so a healthy session is never typed into.

This replaces the earlier belief that `--dangerously-skip-permissions` was "non-interactive" or that
seeding a config key suppressed the gate — both false, and the cause of the recurring "stuck after
signin on RC" regressions.

#### Scenario: The gate appears on the work session

- **WHEN** the greeter is waiting for Claude to become ready and the pane shows the bypass acceptance
  gate
- **THEN** the greeter SHALL select "Yes, I accept", wait for the gate to clear, and then continue to
  remote control and the kickoff — rather than waiting at the gate until timeout

#### Scenario: The gate never clears

- **WHEN** the acceptance is sent but the gate does not clear
- **THEN** the greeter SHALL retry only up to a bounded maximum and then give up gracefully, without
  typing the kickoff into the gate and without looping

#### Scenario: A healthy bypass session is not mistaken for the gate

- **WHEN** the pane shows the working "bypass permissions on" status rather than the acceptance gate
- **THEN** the greeter SHALL NOT send an acceptance keystroke

#### Scenario: Launch flag by mode

- **WHEN** the launch command is built for mode `bypassPermissions`
- **THEN** it uses `--dangerously-skip-permissions`; any other mode uses `--permission-mode <mode>`

### Requirement: Codex directory-trust is pre-seeded so login is the only interactive step

First-boot setup SHALL pre-seed Codex's directory trust so its "Do you trust the contents of this
directory?" gate never blocks the post-login session — the Codex analog of the Claude first-run seed
(`hasTrustDialogAccepted`). It SHALL write `~/.codex/config.toml` marking the agent's workspace
`/home/dev/work` (and `/home/dev`, the `cd ~/work || cd ~` fallback) as `trust_level = "trusted"`.

Because Codex writes that file itself, the seed SHALL be a create-and-repair pass that runs every
boot: it appends a trusted entry only for a project path NOT already present, never rewrites a table
Codex or the user wrote (which risks invalid TOML), and leaves a present-but-untrusted path unchanged
so an explicit decline is respected.

#### Scenario: A fresh Codex pod

- **WHEN** first-boot setup runs and no `~/.codex/config.toml` exists
- **THEN** it creates one trusting `/home/dev/work` and `/home/dev` (`trust_level = "trusted"`), so
  Codex boots straight to its prompt with no trust gate

#### Scenario: Codex already wrote a config

- **WHEN** `~/.codex/config.toml` exists with Codex's own settings but no entry for the workspace
- **THEN** the trust entries are appended and Codex's existing settings are preserved

#### Scenario: The user declined trust for a path

- **WHEN** a project path is already present as `untrusted`
- **THEN** the seed leaves that path unchanged

#### Scenario: Codex has unattended pod defaults across entry points

- **WHEN** first-boot setup creates or repairs Codex's configuration
- **THEN** missing root-level `approval_policy` and `sandbox_mode` settings SHALL default to `"never"`
  and `"danger-full-access"`, respectively, for both cloud and self-host pods
- **AND** settings SHALL be written at the TOML root, even if a project or profile table already exists
- **AND** existing explicit values, profiles, unrelated settings, and invalid/unreadable files SHALL be
  preserved; repeating the seed SHALL not duplicate or rewrite existing settings
- **AND** remote-control daemon starts, including doctor recovery, SHALL receive these persisted defaults
  without relying on a terminal flag or daemon launcher override reaching the separate server process

### Requirement: A Codex pod receives its environment's skills

An environment ships skills in Claude shape (`.claude/skills/<name>/SKILL.md` plus support
files), which Codex never reads. First-boot setup SHALL make those same skills available to a
Codex pod by copying each skill directory into `~/.codex/skills/<name>/` — the location Codex
auto-discovers. The `SKILL.md` format is compatible (`name`/`description` frontmatter; Codex
tolerates Claude-only keys such as `allowed-tools`), so the translation is a per-directory copy
with support files preserved. This applies only to Codex pods and SHALL never touch Codex's
reserved `~/.codex/skills/.system/` built-ins. (Env rules reach Codex via `AGENTS.md`, not this
path — skills only.)

#### Scenario: A Codex pod with env skills

- **WHEN** first-boot setup runs for a pod whose agent is Codex and the env supplied skills
- **THEN** each env skill directory (with its support files) is copied into `~/.codex/skills/`,
  the `.system` built-ins are left untouched, and Codex discovers the env's skills

#### Scenario: A Claude pod

- **WHEN** the pod's agent is Claude
- **THEN** no `~/.codex/skills` translation runs

### Requirement: A Codex pod gets the runtime + environment rules via AGENTS.md

Claude reads its rules from `~/.claude/CLAUDE.md` (universal) and `~/work/CLAUDE.md` (env), which
Codex reads NEITHER — so without this a Codex pod runs without the universal confirm-before-outbound
rule or the env's rules. First-boot setup SHALL assemble the universal runtime rules and the env's
`.claude/rules` into the **global `~/.codex/AGENTS.md`** for Codex pods — the location Codex reads in
every project, which (unlike `~/work/AGENTS.md`) never dirties a BYO repo. The rules SHALL live in a
delimited podway block so the write is non-destructive (content the user or Codex placed outside the
block is preserved) and idempotent, and it SHALL be regenerated each boot so a rules update reaches
existing pods on the next image cycle. This applies only to Codex pods.

#### Scenario: A Codex pod boots

- **WHEN** first-boot setup runs for a Codex pod with universal rules and env rules present
- **THEN** `~/.codex/AGENTS.md` contains both, inside a delimited podway block

#### Scenario: Regenerating over prior content

- **WHEN** `~/.codex/AGENTS.md` already has a podway block plus other content
- **THEN** only the podway block is replaced and the other content is preserved

#### Scenario: A Claude pod

- **WHEN** the pod's agent is Claude
- **THEN** no `~/.codex/AGENTS.md` assembly runs

### Requirement: A Codex pod runs the remote-control daemon so it is pairable

A Codex pod SHALL run the Codex remote-control daemon (`codex remote-control start`) so the pod is
pairable from the Codex app — the codex analog of Claude's remote control. The daemon requires the
STANDALONE codex build (the npm build cannot daemonize), so first-boot setup SHALL seed the standalone
build (staged in the image) onto the pod's `~/.codex` volume for Codex pods, repointing its `current`
symlink relative so it resolves after the move. The pod-agent SHALL start the daemon when the pod is
a signed-in Codex pod with the standalone present — on boot, after login, and again on every wake
(the daemon process does not survive suspend/resume) — and SHALL start it ONLY when it is not already
running, since restarting the daemon invalidates outstanding pairing codes. Claude pods are unaffected.

#### Scenario: A signed-in Codex pod boots or wakes

- **WHEN** a Codex pod with the standalone build is authed and the daemon is not already running
- **THEN** the pod-agent starts `codex remote-control start`, and the pod registers with the Codex
  app as a device named by its hostname (the pod slug)

#### Scenario: The daemon is already running

- **WHEN** the daemon process is already up
- **THEN** the pod-agent does NOT restart it (which would invalidate an outstanding pairing code)

### Requirement: The pod mints Codex pairing codes on demand

The pod-agent SHALL expose an endpoint that mints a fresh, short-lived Codex pairing code
(`codex remote-control pair --json` → a manual code + expiry) for a signed-in Codex pod, ensuring the
daemon is up first. Codes are never persisted (single-use, ~10-min TTL); each request mints a new one
against the running daemon.

#### Scenario: The cockpit requests a pairing code

- **WHEN** the owner requests a pairing code for a running, signed-in Codex pod
- **THEN** the pod returns a manual pairing code + its expiry and the device name; on a Claude pod or
  a pod without the standalone/daemon it returns an error the UI can surface, not a code


### Requirement: A resumed agent orients from the handoff note before its transcript

When a pod restarts and an agent resumes an existing session, the agent SHALL read any handoff note
left for its window before starting new work. The instruction SHALL live in the deploy-shipped
universal configuration layer rather than in a value compiled into the pod-agent bundle, so it
reaches existing pods on their next seed without requiring a new pod-base image.

#### Scenario: Resume trigger fires with a note present

- **GIVEN** a pod that was updated or suspended while an agent was working, leaving a note
- **WHEN** the greeter sends the resume trigger and the agent takes its turn
- **THEN** the agent SHALL read the note for its window and orient from it before acting

#### Scenario: Universal layer carries the instruction

- **WHEN** the universal `.claude` layer is seeded onto a pod
- **THEN** it SHALL include the read-on-resume instruction, so no change to the compiled resume
  trigger text is required for the behavior to apply

### Requirement: The Codex remote-control session is identified by the pod's chosen name

A pod's Codex remote-control session SHALL be identifiable in the user's Codex app by the pod's
user-chosen name rather than an opaque identifier, so a user with several pods can tell them apart.
Where the CLI offers no direct naming flag, the pod SHALL set whatever identity the CLI reports (its
hostname) to the sanitized pod name. If no supported mechanism makes the chosen name visible, the
limitation SHALL be documented rather than worked around.

#### Scenario: Named pod appears in the Codex app

- **WHEN** a pod with a user-chosen name registers a Codex remote-control session
- **THEN** the session SHALL be identifiable by that name in the app

#### Scenario: No supported naming mechanism

- **WHEN** no supported mechanism can set the displayed identity
- **THEN** the pod SHALL keep its default identity and the limitation SHALL be recorded, rather than
  applying an unsupported workaround

### Requirement: The cloud pod-base image bakes Docker so an app-pod can deploy its own stack

The Incus/cloud pod-base image SHALL include a working Docker engine (`docker-ce` + the compose
plugin) so an app-pod (`kind: app`, e.g. the Baserow environment) can deploy and run its stack with
`docker compose` from first boot, with no per-environment install step. Docker's `data-root` SHALL be
placed on the persistent `/home/dev` volume (`/home/dev/.docker-data`), and `docker.service` SHALL be
ordered `After=`/`Requires=` the `/home/dev` block-volume mount, so the daemon never starts before its
data directory is mounted and never writes its data-root onto the pre-mount rootfs skeleton. The
unprivileged `dev` user SHALL be a member of the `docker` group so an agent can run `docker compose`
with no `sudo`.

Docker is baked into the IMAGE rather than installed per-environment because an unprivileged `dev`
user has no way to reinstall it after a pod update (which deletes and recreates the instance from the
image, carrying over only the `/home/dev` volume) — the capability must already be present in what
the pod boots from.

#### Scenario: An app-pod's stack starts on first boot with no manual install

- **WHEN** an app-pod's `setup` step runs `docker compose up` for the first time
- **THEN** Docker SHALL already be installed and running, requiring no engine install as part of the
  environment's own setup

#### Scenario: Docker data-root is mounted before the daemon starts

- **WHEN** a pod boots
- **THEN** `docker.service` SHALL start only after the `/home/dev` volume is mounted, so its
  `data-root` resolves onto the persistent volume rather than the ephemeral rootfs

### Requirement: The cloud pod-base image provisions per-pod swap so memory pressure thrashes instead of OOM-killing

The Incus/cloud pod-base image SHALL provision a swapfile on the persistent `/home/dev` volume, sized
`min(RAM, 4GiB)`, with `vm.swappiness` lowered (10) so swap holds cold pages rather than being used
eagerly. It SHALL be created by a systemd unit ordered `After=` the `/home/dev` block-volume mount (so
the swapfile lives on the persistent volume, like Docker's data-root), and `swapon` failure SHALL be
non-fatal (boot proceeds). The swapfile SHALL be allocated with `fallocate` (falling back to writing
zeros only when swap refuses that file), and the pod-agent SHALL NOT wait for it: writing up to 4 GB
of zeros before the agent started took 13-31 s of a new pod's first boot and delayed its sign-in link
(2026-11-10). This is an Incus-only capability: the OSS/self-host OCI-container edition
SHALL NOT attempt it (a container cannot `swapon`). The purpose is that a pod under memory pressure —
with page-cache-backed workloads — degrades to disk thrashing (recoverable, and surfaced as a
size-up hint per pod-observability) rather than an out-of-memory kill, which lets smaller tiers run
apps that would otherwise OOM at cold-deploy.

#### Scenario: A pod boots with swap active on the persistent volume

- **WHEN** an Incus/cloud pod boots from the pod-base image
- **THEN** a swapfile of `min(RAM, 4GiB)` SHALL be active on `/home/dev` with `vm.swappiness=10`, and
  a workload that exceeds RAM SHALL thrash into swap rather than trigger an out-of-memory kill

#### Scenario: A new pod's first boot does not wait for the swapfile

- **WHEN** a new Incus/cloud pod boots for the first time
- **THEN** the swapfile SHALL be allocated in well under a second, and the pod-agent SHALL start without
  waiting for it

### Requirement: An app-pod's container data survives an image update and the stack restarts on boot

Only `/home/dev` survives a pod-base image UPDATE (the rootfs is wiped and recreated from the new
image); an app-pod's Docker `data-root` and its compose-managed named volumes live under
`/home/dev/.docker-data`, so container data (databases, app state) SHALL survive both a plain restart
and an image update. An app-pod's `compose.yaml` SHALL set `restart: unless-stopped` on its services
so Docker itself brings the stack back up on every boot, with no boot hook or startup-command
registration required.

#### Scenario: Data survives an image update

- **WHEN** an app-pod's image is updated (instance deleted and recreated from the new image)
- **THEN** the app's database and volume contents SHALL be unchanged after the stack restarts, because
  they live under the persistent `/home/dev/.docker-data`, not the rootfs

#### Scenario: The stack auto-restarts on boot with no boot hook

- **WHEN** a pod boots (a plain restart, resume, or post-update boot)
- **THEN** Docker SHALL bring the app-pod's `unless-stopped` services back up on its own, with no
  Podway-authored boot hook or startup-command entry required to do so

### Requirement: The cloud pod-base kernel keeps warnings off the slow consoles

The cloud pod-base image SHALL set the guest kernel's console log level so that only emergency messages
are written to the VM's screen and serial console; every message SHALL still reach the kernel log and the
journal. On 2026-09-29 three guests froze: a stall report from every CPU queued all CPUs behind the slow
console (about 1.5 ms per line), and they spun in the console lock for days. Measured on a pod: 12,000
error lines took 18.8 s with console printing and 1.1 s without.

#### Scenario: A burst of kernel errors
- **GIVEN** a pod booted from the image
- **WHEN** the kernel logs many error-level messages at once
- **THEN** the messages SHALL appear in `dmesg`
- **AND** they SHALL NOT be written to the screen or serial console

### Requirement: Pods allow unprivileged user namespaces

The cloud pod-base image SHALL allow unprivileged user namespaces (`unshare -r`, rootless containers,
browser sandboxes) by setting `kernel.apparmor_restrict_unprivileged_userns = 0`; Ubuntu 24.04 blocks
them through AppArmor while the other sysctls advertise them. A pod is one tenant's own VM, so the added
kernel surface stays inside it. Existing pods with a `.bashrc` from before the podbay→podway rename SHALL
have its secrets hook pointed at `/etc/podway/secrets-load.sh` on boot.

#### Scenario: A rootless sandbox
- **WHEN** the pod user runs `unshare -r id -u`
- **THEN** it SHALL print 0 and exit 0

### Requirement: Claude's temp folder lives on the home volume

A restart or image update rebuilds the pod and erases everything outside `~`. Claude Code keeps its
scratchpad and background-task output in its temp folder (`/tmp` by default), so every pod SHALL point it
at `/home/dev/.cache/claude-tmp` (`CLAUDE_CODE_TMPDIR`): in the pod-agent's agent session and, via
`/etc/profile.d/podway-claude-tmp.sh`, in login shells. Boot SHALL create the folder dev-owned with mode
0700 (Claude requires a private folder) and delete files in it untouched for 14 days. Files an agent makes
by hand elsewhere outside `~` are still erased; the update request (`UPDATE_READY_REQUEST`) says so.
(The afisha crawler lost its uncommitted work in `/tmp` to an update, 2026-10-19.)

#### Scenario: Scratch work survives an update
- **WHEN** a Claude session on a pod writes to its scratchpad and the pod is then updated
- **THEN** the file is still there after the restart, under `~/.cache/claude-tmp`

### Requirement: dev's temp files live on the home volume

The root disk is a 9.6 GB clone of the image with about 2.5 GB free, and `/tmp` sits on it; test caches
filled it (ogo.co.il dev at 85%, 2026-11-13). Every pod SHALL set `TMPDIR=/home/dev/.cache/tmp` for dev:
in the pod-agent's agent session and, via `/etc/profile.d/podway-tmpdir.sh`, in dev's login shells. Root
keeps `/tmp`. Boot SHALL create the folder dev-owned with mode 0700 and delete files in it untouched for
14 days. Temp files then count against the home disk the owner pays for, not the shared root disk.

#### Scenario: A test run writes its cache
- **WHEN** dev runs Jest (or any tool that uses the system temp folder) on a pod
- **THEN** the cache lands under `~/.cache/tmp` on the home volume, and the root disk does not grow


### Requirement: After a restart, the dev server and startup commands wait for app secrets

A restart wipes `/etc/podway/secrets.env` and the control plane re-pushes it shortly after boot. When the pod
expects secrets (`~/.podway/secrets-keys` is non-empty), the boot path SHALL wait for `secrets.env` before
launching the dev server and the declared startup commands, up to a bounded time (default 120 s), and SHALL do
that wait in the background so the pod-agent's own start is not delayed.

#### Scenario: Secrets arrive a few seconds after boot

- **GIVEN** a pod with expected secrets whose `secrets.env` is written 14 s after boot
- **WHEN** the pod restarts
- **THEN** the dev server SHALL start only after `secrets.env` exists, with the app secrets in its environment

#### Scenario: Any supervised start in the gap also waits

- **WHEN** the dev server or a startup command is started by a respawn, `podway dev restart|start` or
  `podway startup restart|start` while the expected `secrets.env` is not there yet
- **THEN** that launch SHALL wait for the file (same bound) and load it into the process environment before
  running the command

### Requirement: The port reaper only stops the pod user's processes

When the supervisor frees a declared port before a restart, it SHALL only signal processes owned by the pod
user (uid 1000). Root-owned holders — for example Docker's `docker-proxy` for a published container port —
SHALL be left alone, so freeing the port never breaks the container's localhost forwarding.

#### Scenario: A Docker-published port

- **GIVEN** a startup command runs `docker compose up` with a container publishing :3000
- **WHEN** the supervisor restarts that command
- **THEN** it SHALL NOT kill `docker-proxy`, and localhost:3000 SHALL keep reaching the container

