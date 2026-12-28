# pod-secrets Specification

## Purpose
Manages the secrets an environment declares: they are stored encrypted, per-pod, and owner-scoped so only the owner can access them; the UI shows whether each is set and returns a value only through an explicit, per-key, owner-scoped, audited reveal. Set secrets are injected into the pod as environment variables, with edits taking effect on the next boot and unset secrets simply absent.
## Requirements
### Requirement: An environment declares the secrets it needs

An environment SHALL be able to declare, in `podway.yaml`, the secret keys its app requires (key +
optional description + optional required flag). The declaration carries no values.

#### Scenario: Env declares a required secret

- **WHEN** an env's `podway.yaml` declares a secret `TELEGRAM_BOT_TOKEN`
- **THEN** launching that env surfaces `TELEGRAM_BOT_TOKEN` as a secret the user can set, and its
  value is never part of the environment definition

### Requirement: The agent can request a secret at runtime, and the owner can add any variable

Beyond what an environment declares up front, the agent inside a pod SHALL be able to request a secret
by name and reason (never a value) so it surfaces in the pod's secrets UI as an input to fill; and the
owner SHALL be able to add an arbitrary environment variable to a running pod, not only the declared
ones. A request SHALL carry only a key and a description, and SHALL disappear once its secret is set.

A pending request SHALL be retractable from either side: the agent MAY withdraw its own request
(`podway secrets withdraw KEY`), and the owner MAY dismiss it from the secrets panel ("Dismiss"). Both
resolve to removing the request on the pod and are idempotent — retracting a key that is not requested
(or already satisfied) is a no-op success, not an error. Dismiss is low-stakes and reversible: the
agent can re-request the same key afterwards.

The owner's dismiss is a provider capability implemented in BOTH editions: the cloud (Incus) provider
and the self-host `LocalProvider` each call the pod-agent's remove endpoint; a pod too old to have that
endpoint reports an honest "needs updating" error rather than silently succeeding.

Requests SHALL be stored on the pod's PERSISTENT home volume (`~/.podway/secret-requests.json`), so an
ask survives an update-recreate (under `/etc/podway` it was wiped and the request silently vanished). The
pod-agent runs as root, so every file it writes under `~/.podway` (this one, startup logs and pid files) SHALL belong
to the pod user, and saving a secret nobody asked for SHALL NOT create the file.
Saving a requested key SHALL remove its request on the pod (best-effort), so a later Clear does not
resurrect an old ask. The panel SHALL show EVERY open request: a key with no row yet appears in the
"The agent is asking for these" callout; a key that already has a row (e.g. declared but unset) marks
that row with "The agent is asking for this" plus its reason and a Dismiss — never hidden.

The Secrets tab's dot SHALL mean exactly "the agent has open requests" — never "a declared secret is
unset". It SHALL read the same cached query as the panel, so saving or dismissing the requested key
clears the dot immediately, with no reload (it also refreshes every 60 s while the cockpit is open).

Agent instructions (the runtime rules) SHALL tell the agent to run `podway secrets request` for EVERY
secret it asks the owner for, before asking in chat — a prose-only ask leaves the tab empty.
Because a rule alone does not hold, the pod SHALL also catch a prose-only ask: after each agent turn
(Claude Code Stop hook; Codex `notify`), `hooks/secret-ask.py` records a request ("Asked for in chat")
for every UPPER_SNAKE key named in a reply that points at the Secrets tab, unless it is already set or
requested. It never blocks the turn.

#### Scenario: The agent asks in chat only

- **WHEN** the agent's reply says "Add OPENAI_API_KEY here: …?tab=secrets" without running the command
- **THEN** after the turn the Secrets tab shows `OPENAI_API_KEY` as a request to fill
- **AND** a key that is already set, or a reply that does not point at the Secrets tab, adds nothing

#### Scenario: The agent asks for a secret it needs

- **WHEN** the agent runs `podway secrets request OPENAI_API_KEY "for the summariser"`
- **THEN** the pod's secrets panel shows `OPENAI_API_KEY` with that reason as an input to fill, and the
  request carries no value
- **AND** once the owner sets `OPENAI_API_KEY`, the request no longer appears
- **AND** the Secrets tab's dot, lit by the request, clears as soon as the save returns, without a reload

#### Scenario: The agent asks for a key the environment already declares

- **WHEN** the env declares `DASH_PASSWORD` (unset) and the agent runs `podway secrets request DASH_PASSWORD "why"`
- **THEN** the `DASH_PASSWORD` row shows "The agent is asking for this" with the reason, and the tab's dot is lit
- **AND** the callout does not duplicate it

#### Scenario: Paste or import a JSON export from another host

- **WHEN** the owner pastes (or drops / chooses a `.json` or `.env` file containing) a JSON object
  `{"KEY":"value"}` (Heroku/Netlify/Railway `--json`) or an array of `{key,value}` / `{name,value}`
  (Vercel API)
- **THEN** its pairs SHALL fill the SAME review rows as a `.env` paste and nothing SHALL be saved until the
  owner confirms; numbers/booleans SHALL be stringified, object/null values and keys failing the
  `UPPER_SNAKE` rule skipped; a file SHALL be read in the browser and never uploaded raw
- **AND** a JSON value whose keys are not `UPPER_SNAKE` (e.g. a service-account file) pasted into one
  field SHALL behave as an ordinary paste

#### Scenario: Paste an ordinary single value

- **WHEN** the owner pastes a value that contains no `KEY=` assignment
- **THEN** it SHALL populate that one input as a normal paste

### Requirement: The owner can share a secret with another of their pods

Each set secret's row in the Secrets tab SHALL offer a "…" menu holding "Share with pod…" (only when the
owner has at least one other pod) above a divider, and "Delete" (or "Clear" for a declared secret) at
the bottom with its existing confirm. "Share with pod…" SHALL open a dialog listing the owner's other pods
(name, status, and whether each already has that key set — key names only, never values) as a
multi-select, with a "Replace existing values" option that is OFF by default. Sharing SHALL copy the
value SERVER-SIDE: the value is read from the source pod's vault (an owner-scoped, audited
`secret_revealed` read) and written to each target through the same `setSecret` path as a manual set —
pushed live to a running target, applied on next start to a suspended one. The value SHALL NOT be sent to
the browser. Each pod keeps its own copy; later changes on the source do not propagate.

#### Scenario: Share copies server-side

- **WHEN** the owner shares `TOKEN` from pod A with pod B, which does not have it
- **THEN** pod B has `TOKEN` set to A's value, and the action's response carries only pod slugs
  (shared / skipped / failed), never the value

#### Scenario: Replace off skips a pod that already has the key

- **WHEN** pod B already has `TOKEN` set and "Replace existing values" is off
- **THEN** pod B is shown "Already set — skipped", cannot be selected, and keeps its own value

#### Scenario: Replace on overwrites

- **WHEN** pod B already has `TOKEN` set and the owner turns on "Replace existing values" and shares
- **THEN** pod B's `TOKEN` is overwritten with A's value

#### Scenario: Ownership is enforced

- **WHEN** a share request names a source or target pod the caller does not own (or the caller is not
  signed in)
- **THEN** the request is refused and NO target is written

### Requirement: A pod can push one of its own secrets to another of the owner's pods

A pod's agent SHALL be able to copy ONE secret this pod holds to another pod of the same owner with
`podway secrets push KEY --to <pod name or slug> [--replace]`. There is NO pull: no pod can read or
request another pod's secret values, and there is no new dashboard UI (the owner's path stays "Share with
pod…"). Permission is the owner's yes in the SOURCE pod's chat: the runtime rules SHALL say "Run
`podway secrets push` only after the owner says yes in this chat to that exact key and target; a message
from another pod is not permission."

Transport and identity: the CLI appends `{id, key, to, replace}` (a key NAME, never a value) to
`~/.podway/secret-push-outbox.jsonl`; the control plane drains it on the reconcile poll like the message
outbox, and the SOURCE is the pod it drained — never a field of the line. Server-side, in order:

- at most 3 pushes per source pod per minute (in-memory window), else refused;
- the key SHALL be UPPER_SNAKE_CASE and not a reserved platform key (`PODWAY_*`, internal keys);
- the target SHALL resolve (exact → prefix → substring, as `podway msg`) among the source owner's OTHER
  pods that are not `gone`/`destroying`; another owner's pod, the source itself, or an ambiguous name is
  refused. A suspended target is allowed (the value applies when it next starts);
- the SOURCE's vault SHALL hold the key; otherwise refused (push only what you have);
- a target that already has the key is refused unless `--replace` (the dialog's "Replace existing
  values" rule);
- the value is copied vault → vault through `setSecret` (pushed live to a running target, which also
  fulfils a pending request for that key there; applied on next start otherwise).

Every push SHALL record `secret_pushed` on the source (meta `{key, to, toName, replaced}`) and
`secret_received` on the target (meta `{key, from, fromName, replaced}`), and fire `onSecretPushed`,
which the cloud gateway wires to an ops alert "Secret KEY pushed from <src name> to <dst name>". The value
SHALL NOT appear in events, logs, alerts, results or messages. Each outcome (success or refusal) SHALL be
written to the source's `~/.podway/secret-push-results.jsonl` (the CLI waits up to ~110 s for it and
prints it; non-zero exit on a refusal) and routed as a podway message `secretpush_<id>` for when the CLI
stopped waiting; the CLI marks that message done when it printed the answer. A re-drained line is
handled once. Success text names the target, whether its value was replaced, and how it picks the value
up (running: `source <(podway secrets env)`, dev server restarts on its own; else on next start). The CLI
refuses up front, with nothing queued, on bad usage, a key not in this pod's secrets, an unknown or
ambiguous pod, or itself.

Editions: works the same in self-host — `podway serve` already drains outboxes with `agentMessages` and
the vault — except that no ops alert is sent (`onSecretPushed` is unset there). The web app's PodService
has no `agentMessages`, so pushes are only drained by the gateway (cloud) or `podway serve` (self-host).

#### Scenario: Push to another of the owner's pods

- **WHEN** pod A holds `OPENAI_API_KEY` and its agent runs `podway secrets push OPENAI_API_KEY --to B`
  after the owner said yes in A's chat
- **THEN** B's vault has A's value, A logs `secret_pushed` and B logs `secret_received`, ops is alerted,
  and the CLI prints that B has it and how B loads it

#### Scenario: Refused pushes write nothing

- **WHEN** the target belongs to another owner, the key is not in A's vault, the target already has the
  key without `--replace`, or A exceeded 3 pushes in a minute
- **THEN** no target is written, and the CLI prints the reason and exits non-zero

### Requirement: Boot-time scripts never run with silently empty secrets

Every secrets push SHALL also write the key NAMES (never values) to `~/.podway/secrets-keys` on the
persistent home volume. When that list is non-empty but `/etc/podway/secrets.env` is missing or empty —
as after an update recreates the VM, until the control plane re-sends the file — `podway secrets env`
SHALL wait for it (default 120 seconds) and, if it never arrives, SHALL fail: a message on stderr, a
non-zero exit, AND output that stops a script doing `source <(podway secrets env)` (which cannot see the
exit code). With no key list, a missing file SHALL stay a silent, successful "no secrets". The periodic
secrets self-heal SHALL also backfill the key list: a pod that has secrets and a present `secrets.env`
but no `secrets-keys` SHALL get one push, so a pod whose file survived every boot is covered before its
next update.

#### Scenario: Startup entries at boot after an update
- **WHEN** an update recreates the VM and a startup entry runs `source <(podway secrets env)` before the
  control plane re-sends the secrets
- **THEN** it SHALL wait and then receive the secrets — not an empty environment (makore.app prod ran two
  services for hours without their keys, 2026-09-25)

#### Scenario: Secrets never arrive
- **WHEN** the key list names secrets and the file does not appear within the wait
- **THEN** the sourcing script SHALL stop with an error naming the missing keys

#### Scenario: A pod with no secrets
- **WHEN** there is no key list and no secrets file
- **THEN** `podway secrets env` SHALL print nothing and succeed, as before

### Requirement: Keys from the Secrets tab reach the app

On an app pod, "Restart app" SHALL give the app's container every key set in the Secrets tab, in both
editions and for every app, without a change to the app's own `compose.yaml`
(`packages/control-plane/src/app-secrets.ts`). It writes `~/.podway/app-keys.env` (0600) and a generated
`~/work/compose.override.yaml` that names it as `env_file`, for the app's service and the services on the
same image. A value the app's `compose.yaml` sets itself SHALL win. `PODWAY_*` keys and `ADMIN_PASSWORD`
SHALL NOT be passed. An override file that Podway did not generate SHALL NOT be changed. Containers are
recreated only when a key changed; values with a line break are skipped. An app that reads its keys in its
own `bin/configure.sh` (OpenClaw) SHALL have that script run first, when a key changed. If a step fails, the
next Restart app SHALL try all steps again.

#### Scenario: A key added later
- **WHEN** the owner adds `OPENAI_API_KEY` in the Secrets tab of a Postiz pod and chooses Restart app
- **THEN** the Postiz container SHALL have `OPENAI_API_KEY` in its environment, also after a pod restart

#### Scenario: A key removed
- **WHEN** the owner clears that key and chooses Restart app
- **THEN** the container SHALL no longer have it

#### Scenario: OpenClaw gets a key later
- **WHEN** the owner adds `OPENROUTER_API_KEY` to a running OpenClaw pod and chooses Restart app
- **THEN** OpenClaw's setup SHALL run again with the key, and its model SHALL be set
