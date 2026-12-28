# self-host-apps Specification

## Purpose
Defines how Podway deploys and maintains a self-host OSS app inside a pod, so a new app can be added
as a thin config rather than a reimplementation: the app-env contract, the shared maintenance engine,
the persistence guarantee, the cloud-only constraint, and the smoke-test bar for entering the catalog.

## Requirements

### Requirement: An app env deploys and self-maintains through a shared engine

An `kind: app` environment SHALL deploy and maintain its service through a SHARED maintenance engine
driven by a small per-app manifest (health URL, container + volume names, DB dump command, key-guard
on/off, image pin), NOT a per-app reimplementation of that logic. The engine's database adapters are
`postgres`, `mysql` and `mongo` (`mongodump --archive` of the app's database; a restore drops that
database first, then runs `mongorestore`), or `none`.

#### Scenario: First deploy brings the stack up healthy
- **WHEN** an app env's first-run setup runs the engine's `deploy`
- **THEN** the app's containers start and the engine reports the stack healthy (HTTP 200 on the
  pod's preview port) before the pod is treated as ready

#### Scenario: Another compose up runs beside the deploy
- **WHEN** `docker compose up` in the engine fails, for example on a container name conflict
- **THEN** the engine waits 15 s and runs it once more before the deploy fails

#### Scenario: A retried deploy recreates a half-created container
- **WHEN** an earlier `up` left a container in Docker's `created` state (it failed to start, e.g. a
  taken port) and `deploy`, `restore` or `safe-upgrade` runs `up` again
- **THEN** the engine removes that container first so it is recreated with its network (running
  containers are left alone), and an unhealthy `deploy` prints the container states and the last 20
  log lines (never the env)

#### Scenario: Status reports health and running version
- **WHEN** the engine's `status` is queried
- **THEN** it reports whether the stack is healthy and which app version is running

### Requirement: Upgrades are safe by construction

An app upgrade SHALL pull the new image first (a failed pull changes nothing and takes no snapshot),
then snapshot, and only then touch the running app. It health-probes after and SHALL AUTO-ROLLBACK both
the app version and its data if the new version is unhealthy. The engine
SHALL refuse any upgrade or restore that would change or drop the app's encryption key, since that
would silently brick stored credentials.

A restore SHALL put the data back EXACTLY as snapshotted: it stops every app container first (the
failed release and any sidecar on its image must not write during the restore), REBUILDS the database
from the dump (dropping objects a failed migration added — `pg_restore --clean` alone left them, so the
next upgrade died on "already exists"), restores the volumes, then starts ALL services on the old tag.
An upgrade likewise moves ALL services sharing the image (e.g. Twenty's worker), not only the main one.
A restore error SHALL surface as MANUAL ATTENTION, never as "stack intact". Proven on real migrations
(2026-10-06): Twenty v2.44.0→v2.45.6, Umami 3.1.0→3.3.1, Gitea 1.27.3→28.0.0 — the new release migrated
the data, never passed health, and the rollback left the data identical to the snapshot
(`scripts/incus/app-smoke.sh` REAL-ROLLBACK mode).

An app whose state is BIND-MOUNTED instead of a named volume lists those dirs (relative to `~/work`) in
`APP_DATA_DIRS`; snapshot and restore archive them like volumes (`dir-<name>.tgz`, through a root
container, since the app writes them as its own uid). `APP_SNAPSHOT_STOP=1` stops the app service while
a snapshot copies its data and starts it again only if it was running, for apps that keep live SQLite
files there (OpenClaw); `APP_SNAPSHOT_STOP` may instead name the services to stop (SigNoz stops nginx,
the collector, SigNoz and ClickHouse so ClickHouse's files hold still). Apps that set neither behave
exactly as before.

Multi-image apps: `APP_TAG_VARS` lists more `.env` image vars that run the SAME tag as the app's image
(Dify's `langgenius/dify-web` next to `langgenius/dify-api`). `safe-upgrade` pulls the whole stack on the
target tag before it touches anything, moves every listed var to that tag after the snapshot, and the
snapshot's `.env` carries the old tags, so a rollback brings them back together. `DB_EXTRA_NAMES`
(postgres) lists more databases on the same server that are dumped next to `DB_NAME`
(`db-<name>.dump`) and rebuilt from their own dump on restore (Dify's plugin daemon keeps `dify_plugin`).

A Postgres app whose state spans more than one database on its server lists the others in
`DB_EXTRA_NAMES`; snapshot dumps each to `db-<name>.dump` beside `db.dump`, and restore rebuilds and loads
each the same way, so they roll back together (Formbricks' `spicedb` permission graph).

An ON-DEMAND restore (`app-admin.sh restore <snapshot>`, e.g. for a QUIET break found days after an
upgrade, when the app stayed healthy) SHALL first snapshot the CURRENT state, so data written since the
older snapshot is never lost for good — the owner can restore that newer snapshot back (2026-10-07).
The automatic rollback inside `safe-upgrade` does not take this extra snapshot.

Podway itself (not only the agent) applies these upgrades: once a week, only on the engine's
`ADVICE: SAFE`, through `safe-upgrade` (control-plane spec, "Automatic app updates"). So the /selfhost
landing's "Snapshot before every upgrade" and "Automatic rollback after a failed upgrade" hold even when
the owner never talks to the agent.

#### Scenario: Restoring an old snapshot keeps the newer data recoverable
- **WHEN** an owner asks the admin to restore the pre-upgrade snapshot after new data was written
- **THEN** the engine SHALL save the current state as a new snapshot first, restore the old one, and
  say where the saved state is

#### Scenario: A release that breaks after migrating is fully undone
- **WHEN** a new release migrates the data and then fails its health probe
- **THEN** the engine rolls back to the previous release and the data SHALL match the pre-upgrade
  snapshot exactly — no tables, columns or files from the failed release remain

#### Scenario: A bad upgrade rolls back automatically
- **WHEN** a `safe-upgrade` to a new version fails its post-upgrade health probe
- **THEN** the engine restores the pre-upgrade snapshot (code AND data) and the app is healthy again
  on the previous version, with data intact — without owner intervention

#### Scenario: A key change is refused
- **WHEN** a deploy, upgrade, or restore would run against a different or empty encryption key than
  the one pinned on first deploy
- **THEN** the engine refuses the operation rather than proceed

### Requirement: Every app installs an exact, tested version

Every app env (owner, 2026-10-11 — extended from the landing lineup to ALL apps) SHALL install an
EXACT image tag, including helper images in its compose file — never `latest` or a moving alias — so the version a pod runs is known, a new install
never jumps a major version the day it is released, and "big jumps wait for you" holds. A version bump
is a reviewed change to the env's `podway.yaml`, smoke-tested (`scripts/incus/app-smoke.sh`) before it
lands. Guarded by `apps/web/test/selfhost-lineup.test.ts` and, for every env,
`packages/provider/test/env-pins.test.ts`. The one exception is Excalidraw, which publishes no version
tags. A manifest MAY carry a one-line `sizeNote` that the launch wizard shows under the size picker
(Twenty: "runs slowly on Small" — kept at Small by owner decision after a 2 GB smoke swapped 47%).

#### Scenario: A lineup app cannot drift back to latest
- **WHEN** any app's install default (or a compose helper image) is changed to `latest` or no tag
- **THEN** the env-pins test SHALL fail

### Requirement: App data survives restart AND image-update

Everything an app owns — compose file, config, encryption key, and container data volumes — SHALL live
on the pod's persistent home volume, so it survives both a plain restart and an image-update (which
recreates the instance and carries over only the home volume). The stack SHALL return automatically on
every boot with no manual step.

#### Scenario: Restart preserves the running app
- **WHEN** the pod is restarted
- **THEN** the app's containers start again on their own and the stack is healthy with its data intact

#### Scenario: Image-update preserves the app
- **WHEN** the pod is recreated by an image-update
- **THEN** the app redeploys from the home volume and its stored data survives

### Requirement: App envs are cloud-only

`kind: app` SHALL be available only on the cloud edition. On the self-host (OSS) edition it SHALL be
hidden from the catalog and refused at launch, because its docker-compose deploy cannot run in the OSS
OCI-container model (docker-in-docker is unavailable there).

#### Scenario: Self-host hides and refuses apps
- **WHEN** the catalog renders or a launch is attempted on the self-host edition
- **THEN** `kind: app` environments are not offered, and a launch of one is refused with a clear reason

### Requirement: An app env ships a passing smoke test before it is launchable

Every app env SHALL have an automated smoke test that proves, on real infra (a scratch pod),
deploy→healthy, restart-survival, image-update-survival, and safe-upgrade auto-rollback. An app env
without a passing smoke test SHALL NOT be surfaced as launchable in the catalog.

#### Scenario: An unverified app is not offered
- **WHEN** an app env has no passing smoke test
- **THEN** it does not appear as a launchable tile in the catalog

### Requirement: An app env's kickoff makes the agent the service's admin

An app env SHALL, through its kickoff charter, direct the agent to act as the service's always-on
admin: confirm the app is healthy on first run, then offer the user the app's first concrete action,
and end each working turn with a one-line status.

#### Scenario: First run confirms health then offers an action
- **WHEN** an app pod reaches ready for the first time
- **THEN** the agent confirms the app is serving and offers the user a concrete first step for that app

### Requirement: An open-core app ships only its free core

When a catalog app is open-core (an OSS core plus commercially licensed premium/enterprise code in the
same image), its env SHALL run the free core only: Podway SHALL NOT install a license key, enable, or
advertise the paid features, and the env's kickoff SHALL tell the agent the same. Baserow (MIT core;
`premium/` and `enterprise/` are commercial) is the first such app; Semaphore UI (MIT; Pro/Enterprise
features unlock with a paid subscription key, which Podway never installs) is the second. It replaced NocoDB as the catalog's
Airtable alternative on 2026-11-02, after NocoDB moved to the Sustainable Use License, which requires a
commercial license to offer the app as a hosted service.

#### Scenario: Baserow pods carry no paid features
- **WHEN** a Baserow app pod is launched
- **THEN** it runs the official image with no license key, and the agent is instructed not to enable
  or promote premium/enterprise features

### Requirement: An app never serves a default credential or an open sign-up

An app's first admin SHALL sign in with the generated `ADMIN_PASSWORD` (Secrets tab), never a default
the app ships with, and public sign-up SHALL be off. When the app's installer always seeds a default
user (wallabag creates `wallabag`/`wallabag`), the env's setup SHALL replace that password with
`ADMIN_PASSWORD` right after the first deploy, and SHALL stop the app if it cannot, so the default never
serves. An app that fetches arbitrary URLs for whoever calls it (RSS-Bridge) SHALL keep a private
preview, and its kickoff SHALL turn on the app's own access token before the preview is made public.
An app with no login or access token at all (Kroki, a diagram-rendering API) SHALL keep a private
preview and run in its most restrictive mode (Kroki `KROKI_SAFE_MODE=secure`: a diagram cannot read pod
files or fetch URLs; the `/services` registration API stays off), and its card and kickoff SHALL say
plainly that it has no login and what a public address means (anyone can render on the owner's pod)
before the owner makes it public. Kroki ships core + BPMN + Excalidraw only; its card and kickoff say
Mermaid is not included because its companion needs a bigger pod.

#### Scenario: wallabag's default password does not work
- **WHEN** a wallabag pod finishes first-boot setup
- **THEN** user `wallabag` signs in with `ADMIN_PASSWORD`, the password `wallabag` is refused, and
  `/register` redirects to the login page

#### Scenario: The password step fails
- **WHEN** setup cannot change wallabag's default password
- **THEN** the wallabag container is stopped and setup reports the failure

#### Scenario: Kroki stays owner-only
- **WHEN** a new Kroki pod finishes setup
- **THEN** its preview is private, Kroki runs in SECURE mode, and PlantUML, Graphviz, BPMN and Excalidraw
  render while a Mermaid request is refused (no companion)

### Requirement: Vaultwarden's first account comes from an invite, not open sign-up

A new Vaultwarden pod SHALL run with `SIGNUPS_ALLOWED=false` and an `/admin` token: the env declares a
generated `ADMIN_TOKEN` pod secret (Secrets tab), and setup writes only its Argon2id hash
(`ADMIN_TOKEN_HASH`, made with node's `crypto.argon2Sync`) to `~/work/.env`, which compose passes as
Vaultwarden's `ADMIN_TOKEN`. With no SMTP, the owner makes their account by opening `/admin`, pasting the
token, inviting their own email, then choosing "Create account" in the vault with that email; Vaultwarden
lets an invited email register without email verification. Compose sets `IP_HEADER=X-Real-IP`, which
the login and admin limiters key on; podway-gateway sets it to the trusted visitor address and drops a
client-sent copy, so it is neither forgeable nor one shared gateway address. The kickoff tells the agent these steps and
never to re-enable sign-up. Pods created before this change keep their `compose.yaml` and `.env`
unchanged (sign-up stays open there until the owner or agent changes it); new pods only.

#### Scenario: A stranger cannot register
- **WHEN** someone who was not invited tries "Create account" on a new Vaultwarden pod
- **THEN** the vault refuses with "Registration not allowed or user already exists"

#### Scenario: The owner's first login
- **WHEN** the owner invites their email from `/admin` with the `ADMIN_TOKEN` secret and then creates an
  account with that email
- **THEN** the account is created, they are signed in to the web vault, and the account survives a
  snapshot and a pod restart

### Requirement: OpenClaw starts owner-only and sandboxed

A new OpenClaw pod (`environments/openclaw`, `ghcr.io/openclaw/openclaw:2026.11.3`, MIT) SHALL start
with the owner-approved safe defaults (2026-11-16), written by `bin/configure.sh` through OpenClaw's own
CLI at setup and re-applied on every later run: gateway token auth (`OPENCLAW_GATEWAY_TOKEN`, a generated
pod secret, referenced from the environment, never copied into the config) with a failed-auth rate
limit; browser origins limited to the owner-only preview address (plus `OPENCLAW_EXTRA_ORIGINS` from
`.env` for a custom domain); `X-Forwarded-For` trusted only from the preview path; Telegram owner-only
(`dmPolicy: allowlist`, `allowFrom` = the numeric `TELEGRAM_OWNER_ID`, `commands.ownerAllowFrom`,
groups blocked) and off unless both `TELEGRAM_BOT_TOKEN` and the owner ID are set; every agent tool in
the Docker sandbox (`mode: all`, `scope: session`, `workspaceAccess: none`, network none, read-only
root, all capabilities dropped; image `openclaw-sandbox:bookworm-slim` built on the pod at setup);
elevated tools off; exec denied; skill and plugin installs blocked (`security.installPolicy` enabled
with no command, which fails closed); no SSH auto-approval of node pairing. Models use an API key by
reference only: `OPENROUTER_API_KEY` (preferred, `openrouter/auto`), or `OPENAI_API_KEY` /
`OPENCLAW_ANTHROPIC_API_KEY`; the compose file carries none of upstream's `CLAUDE_AI_SESSION_KEY` /
`CLAUDE_WEB_*` variables. Web access (owner-approved 2026-11-16) runs in the GATEWAY, never the
sandbox: `web_fetch` enabled and allowed in sandboxed sessions (`tools.sandbox.tools.alsoAllow:
[web_fetch, web_search, automations]`; `automations` = scheduled reminders that message the owner,
owner-approved 2026-11-16 — jobs that run shell commands still need `operator.admin`, which the agent lacks), with OpenClaw's private-network block rewritten on every run
(`tools.web.fetch.ssrfPolicy` = `{dangerouslyAllowPrivateNetwork: false}`, `useTrustedEnvProxy: false`),
so model-chosen URLs cannot reach loopback, the pod-agent, RFC1918 (box 10.200/16, WireGuard 10.77/24,
Docker 172.16/12), link-local/metadata or their IPv6 equivalents, also after DNS and redirects.
`web_search` is optional by key presence: with the `GEMINI_API_KEY` pod secret set (an optional launch
secret, passed into the gateway by reference) configure.sh sets `tools.web.search.enabled: true`,
`tools.web.search.provider: gemini` and `plugins.entries.google.config.webSearch.apiKey` as an env
SecretRef (`{source: env, provider: default, id: GEMINI_API_KEY}`), so the key is never copied into
OpenClaw's files; without it, `tools.web.search.enabled: false` (no auto-detected provider, no error).
Gemini search uses Google Search grounding, which a free-tier key is refused (HTTP 429). The agent's workspace `AGENTS.md` gets a short
"Where you run (Podway)" note once (a flag file records it, so the owner's edits or deletion stick):
it runs on Podway inside the owner's pod, Claude Code is the pod's admin, pod/app/setting/update/secret
requests go to Claude, its tools are sandboxed, and it must not claim abilities it lacks. OpenClaw's
first-run ritual (`BOOTSTRAP.md`: name the agent, pick an avatar, install plugins) is skipped
(`agents.defaults.skipBootstrap: true`; configure.sh deletes any seeded `BOOTSTRAP.md` in the workspace
and the session sandboxes), because it needs workspace access the sandbox never gives and otherwise
answers the owner's first message with "setup is still pending"; a second write-once `AGENTS.md`
section ("First hello", flag `.podway-agents-hello`) has the agent answer a hello or `/start` with a
short greeting that says what it can do. The gateway reaches the pod's Docker daemon through the mounted socket (the
sandbox needs it) with the pod's own docker CLI mounted read-only. State is bind-mounted under
`~/work/data` and snapshotted with the gateway stopped (`APP_DATA_DIRS`, `APP_SNAPSHOT_STOP`). The
kickoff forbids loosening any default, enabling WhatsApp (and then only on a dedicated number, after a
ban-risk warning), installing skills, or making the preview public without the owner's explicit OK.
`compose.yaml` names the project `openclaw` (`name: openclaw`, the same project as `APP_PROJECT` and
configure.sh's `COMPOSE_PROJECT_NAME`), so a plain `docker compose` in `~/work` reaches the running
gateway; the kickoff's compose commands also pass `-p openclaw`. The kickoff gives the first-login
steps: through the preview even the FIRST browser needs a device approval (the Control UI says "Approve
this browser" with a request ID; the agent or the owner runs `docker compose -p openclaw exec
openclaw-gateway node dist/index.js devices approve <REQUEST_ID>` in `~/work`), later browsers are
approved in Settings > Devices, and the owner must not use OpenClaw's own "Update now" (it skips the
snapshot and rollback; upgrades go through `app-admin.sh safe-upgrade`).
`configure.sh` runs one at a time (`flock` on `data/.configure.lock`; two OpenClaw CLI runs on the same
state fight over its state lease and both fail), and setup starts the gateway only when `configure.sh`
succeeded (`configure.sh && app-admin.sh deploy`): a config without `gateway.mode` makes OpenClaw exit 0
on every start, which `restart: unless-stopped` turns into an endless restart loop with a 40 s doctor pass
each time (male-zebra-5d96, 2026-12-01). A failed configure leaves the gateway down, and the kickoff tells
the agent to fix it, re-run configure.sh, then deploy.
The env is offered in the catalog since its real-bot test on test:2 (2026-11-16).

#### Scenario: A stranger reaches the gateway
- **WHEN** someone calls the gateway (port 3000) without the gateway token
- **THEN** the WebSocket/API refuses them; only `/healthz`-style probes answer

#### Scenario: Someone other than the owner messages the bot
- **WHEN** a Telegram account whose ID is not `TELEGRAM_OWNER_ID` sends the bot a message
- **THEN** the bot does not answer it or run any tool for it

#### Scenario: The model asks to fetch an internal address
- **WHEN** the OpenClaw agent calls `web_fetch` on `http://127.0.0.1:8080/healthz`, `http://10.200.0.1/`,
  `http://169.254.169.254/` or a public name that resolves to a private address
- **THEN** the tool refuses ("Blocked … private/internal/special-use IP address") and a public page
  such as `https://example.com` still fetches

#### Scenario: The owner sends /start to a new bot
- **WHEN** the owner's first message to a freshly set-up OpenClaw is `/start`
- **THEN** it replies with a friendly greeting listing what it can do, never "setup isn't finished"

#### Scenario: The owner opens the Control UI for the first time
- **WHEN** the owner pastes the gateway token into the Control UI in a new browser
- **THEN** the page asks to "Approve this browser"; the kickoff's `devices approve <REQUEST_ID>` command,
  run in `~/work`, pairs it and the page connects without a reload

#### Scenario: configure.sh fails at first boot
- **WHEN** `bin/configure.sh` exits non-zero during setup
- **THEN** setup does not start the gateway, so it cannot restart in a loop on a config without `gateway.mode`

#### Scenario: A safe default is changed by hand
- **WHEN** a setting such as the sandbox mode was loosened and `bin/configure.sh` runs again
- **THEN** it is set back to the approved value
### Requirement: Hermes Agent starts behind a password and inside its own container

A new Hermes Agent pod (`environments/hermes-agent`, `nousresearch/hermes-agent`, MIT) SHALL run one
container that serves Hermes' browser app on port 3000 behind a sign-in (user `admin`, the generated
`ADMIN_PASSWORD` pod secret); compose refuses to start with an empty password, and the preview stays
owner-only by default. Hermes runs commands, so the container SHALL get no Docker socket and no mount except
`./data` (its settings, keys, chats and memory, snapshotted with the app stopped). No key is required to
create the pod: with none, Hermes' own first screen asks for an AI provider. Telegram SHALL answer only the
numeric `TELEGRAM_OWNER_ID`; without it the bot answers nobody and sends no pairing code
(`unauthorized_dm_behavior: ignore`). An Anthropic key for Hermes has its own name
(`HERMES_ANTHROPIC_API_KEY`), so the pod agent's key never reaches it.

`bin/configure.sh` SHALL run before the first start and on "Restart app" after a key change. It writes only
what Podway owns in `data/config.yaml` and keeps every other setting: the browser app's one accepted address
(`webapp.public_url` = the preview, or `HERMES_PUBLIC_URL` in `.env` for a custom domain; with a wrong address
the page never connects), the trusted preview path, the Telegram rule, and OpenRouter's automatic model only
when that key is set and no model was chosen. Setup starts Hermes only after it succeeded.

#### Scenario: A stranger opens the browser app
- **WHEN** someone without the password opens the address or calls its API
- **THEN** the page goes to the sign-in and the API answers 401

#### Scenario: The owner chose a model in Hermes
- **WHEN** a model is set in Hermes and `bin/configure.sh` runs again with `OPENROUTER_API_KEY`
- **THEN** the owner's model and all other settings stay

### Requirement: App containers cannot reach the pod-agent

The pod-agent (port 8080) has no sign-in of its own; the gateway checks the owner before it forwards. So on
every boot `init.sh` SHALL drop TCP 8080 that comes from a Docker bridge (`docker0`, `br-*`) to the pod
itself. Containers that talk to each other on 8080 are not affected.

#### Scenario: An app is tricked into calling the pod
- **WHEN** a process in an app container calls port 8080 on the pod's bridge address
- **THEN** the connection gets no answer, while the gateway still reaches the pod-agent

### Requirement: Open WebUI's admin exists before anyone can sign up

Open WebUI makes the first person who signs up its admin, even with sign-up turned off. A new Open WebUI
pod SHALL therefore create its admin at the first start, before the server answers: compose passes
`WEBUI_ADMIN_EMAIL=admin@localhost` and `WEBUI_ADMIN_PASSWORD` from the generated `ADMIN_PASSWORD` pod
secret (Secrets tab), and refuses to start when that password is empty. It SHALL also run with
`ENABLE_SIGNUP=false`, `DEFAULT_USER_ROLE=pending`, a per-pod generated `WEBUI_SECRET_KEY` (pinned by the
app-admin key guard), Ollama and community sharing off. Models come from OpenRouter
(`OPENAI_API_BASE_URL=https://openrouter.ai/api/v1`) with the owner's optional `OPENROUTER_API_KEY` launch
secret. The chat picker SHALL default to a chosen current, low-cost general model (`DEFAULT_MODELS`,
`anthropic/claude-haiku-5.5` since 2026-11-16) instead of the first model OpenRouter lists; with no key
the setting is harmless. Open WebUI stores these settings in its own database on the first start, so a key added to the
Secrets tab later has no effect until it is entered in Admin Panel → Settings → Connections; the kickoff
tells the agent this. The "Open WebUI" name and logo stay unchanged (its license's branding clause).
Snapshots hold the `data` volume (SQLite, uploads, vector DB) only: the embedding models Open WebUI
downloads on its first start live in a separate `cache` volume, and setup empties the image's copy of
that cache from `data` once, so a snapshot stays in the kilobytes-to-megabytes range.

#### Scenario: A stranger cannot sign up or become admin
- **WHEN** someone posts to `/api/v1/auths/signup` or uses the sign-up screen on a new Open WebUI pod
- **THEN** the request is refused with 403 and no account is created

#### Scenario: The owner's first login
- **WHEN** the owner signs in with `admin@localhost` and the `ADMIN_PASSWORD` secret
- **THEN** they are signed in as admin, and the OpenRouter connection is already configured

#### Scenario: A new chat starts on the default model
- **WHEN** the owner, with an OpenRouter key set, opens a new chat on a new Open WebUI pod
- **THEN** the model picker shows the `DEFAULT_MODELS` model, not the first one in OpenRouter's list

### Requirement: LibreChat starts with registration closed and its admin created

LibreChat makes the first account ADMIN and ships with registration open. A new LibreChat pod SHALL run
with `ALLOW_REGISTRATION=false` (and social registration, social login and password reset off) from its
first start, and setup SHALL create the admin `admin@example.com` from the generated `ADMIN_PASSWORD`
pod secret (Secrets tab) right after the first deploy, with LibreChat's own `create-user` script (the
password goes in on stdin). The step is skipped when the database already has users, and fails setup
when the account cannot be created. `CREDS_KEY`, `CREDS_IV`, `JWT_SECRET`, `JWT_REFRESH_SECRET` and the
Meilisearch master key are generated once per pod into `.env`; compose refuses to start without them and
the key guard pins `CREDS_KEY`. The stack is the app, MongoDB and Meilisearch only (upstream's RAG
services are left out, so it fits a Small pod). Models come from OpenRouter as a custom endpoint, with the
owner's optional `OPENROUTER_API_KEY` launch secret, passed as `OPENROUTER_KEY` (`user_provided` when
empty, so LibreChat asks for the key in its own UI); a new chat starts on `anthropic/claude-haiku-5.5`, and
`interface.modelSelect: true` keeps every OpenRouter model in the picker (with `modelSpecs` alone LibreChat
offers only the spec, found on a scratch pod 2026-11-16).
Snapshots hold a MongoDB dump plus the upload and image volumes (Meilisearch is a rebuildable index).
`DOMAIN_CLIENT` and `DOMAIN_SERVER` are the pod's https preview URL (`podway preview`, from the pod spec,
written to `.env` at setup; `http://localhost:3000` only where there is no preview), so LibreChat sets its
login cookies `Secure` and `SameSite=Strict`, trusts the gateway's `X-Forwarded-Proto` and accepts a login
whose `Origin` is the preview URL. Compose sets `TRUST_PROXY=1`: the app's socket peer is podway-gateway, which replaces `X-Forwarded-For`
with exactly the trusted visitor address (runtime-literacy-v0, "The visitor's address cannot be forged"),
so `req.ip`, which the login limiter (7 tries per 5 minutes) and IP bans key on, is the visitor. LibreChat
on the old gateway chain needed `3` (Fly's edge, Fly's proxy, the gateway each appended, with a client-sent
value at the front), and `1` there made every visitor the same Fly proxy address, so one stranger's failed
logins locked out the owner; `3` stays harmless on the new gateway (Express falls back to the one address).

#### Scenario: A stranger cannot register on a new LibreChat pod
- **WHEN** someone posts to `/api/auth/register` or opens the login screen
- **THEN** the request is refused with 403, `/api/config` reports registration off, the login screen
  has no sign-up link, and no account is created

#### Scenario: The owner's first login on LibreChat
- **WHEN** the owner signs in with `admin@example.com` and the `ADMIN_PASSWORD` secret
- **THEN** they are signed in with the ADMIN role, and chat uses Claude Haiku 5.5 through OpenRouter
  once a key is set

#### Scenario: Signing in through the https preview
- **WHEN** the owner signs in on the https preview and reloads the page or opens a new tab
- **THEN** they stay signed in: the `refreshToken` cookie is `Secure`, `HttpOnly`, `SameSite=Strict`, and a
  login posted from another origin is refused with 403

#### Scenario: A stranger's failed logins do not lock out the owner
- **WHEN** one address fails to sign in 7 times through the preview
- **THEN** that address gets 429 for the rest of the window, a client-sent `X-Forwarded-For` does not
  get it out, and the owner signing in from another address still gets in

#### Scenario: No OpenRouter key at launch
- **WHEN** the pod was created without `OPENROUTER_API_KEY` and the owner sends a message
- **THEN** LibreChat answers "Add your own OpenRouter API key to send messages" with an "Add your key"
  button, and the key the owner saves there is stored encrypted for that user

### Requirement: AnythingLLM is password-protected from its first start

AnythingLLM has no password by default, so every visitor is admin. Before its first start, setup SHALL
write AnythingLLM's own settings file (`anythingllm/server.env`, bind-mounted as the server's `.env`) with
`AUTH_TOKEN` = the generated `ADMIN_PASSWORD` pod secret (Secrets tab), generated `JWT_SECRET`, `SIG_KEY`
and `SIG_SALT`, and OpenRouter as the model provider (`anthropic/claude-haiku-5.5`, the owner's optional
`OPENROUTER_API_KEY`), and SHALL refuse to deploy when that file has no password. Compose SHALL NOT set
these keys itself: AnythingLLM saves settings changed in its UI into that file, and a compose value would
override them on every restart. `anythingllm/storage` (SQLite, LanceDB vectors, documents) and the
settings file are both bind-mounted under `~/work/anythingllm`, which snapshots copy with the app
stopped. Upstream's `SYS_ADMIN` capability is not granted; Chromium runs with `--no-sandbox` inside the
container. LanceDB needs a CPU with AVX2. Telemetry is off: compose sets `DISABLE_TELEMETRY=true`, which
wins over the settings file on every start (AnythingLLM reads that file without overriding the
environment), so a telemetry toggle in its UI lasts only until the next restart. The instance stays
single-user: nothing in setup or compose turns on multi-user mode, and the kickoff tells the owner it can be
turned on later in AnythingLLM's settings but never turned off again.

#### Scenario: A stranger cannot use a new AnythingLLM pod
- **WHEN** someone without the password calls the API (workspaces, settings, multi-user mode) or signs
  in with a wrong password
- **THEN** every call answers 401 and the login screen stays

#### Scenario: Settings survive a restart
- **WHEN** the owner changes a setting in AnythingLLM (for example the model) and the pod restarts
- **THEN** the setting, the password and the workspaces are unchanged

### Requirement: No app whose license forbids hosting it as a service

The catalog SHALL NOT include an app whose license requires a commercial agreement to offer it as a
hosted service (e.g. the Sustainable Use License). NocoDB left for this reason on 2026-11-02 and n8n
on 2026-11-03. A removed app's old `/start?app=<slug>` links SHALL keep working through the
unknown-app fallback (sign-in when signed out, the catalog when signed in), never an error page.

#### Scenario: An old n8n link after the removal
- **WHEN** a visitor opens `/start?app=n8n`
- **THEN** they are sent to sign-in (signed out) or the create catalog (signed in), with no 404 or error

### Requirement: No catalog app lets the first visitor become admin

A pod's address can become public, so a FRESH app pod SHALL NOT give its admin account to whoever opens
it first, SHALL NOT accept a login the app ships with, and SHALL NOT serve a dashboard with no login.
Every app that would (Umami, Glance, Uptime Kuma, Metabase, Ghost, Actual Budget, listmonk, Password
Pusher, Checkmate, Dolibarr, Headscale's web admin, Kener, DocuSeal, HeyForm, Formbricks, changedetection.io,
Dify, Discourse, SigNoz)
declares a
generated `ADMIN_PASSWORD` pod secret (Secrets tab; setup writes a local random one to `.env` on a pod
without it), and its kickoff tells the owner the sign-in and that the password is in the Secrets tab.
The lock is the smallest the app supports:
- the app creates its admin from config at first start: listmonk (`LISTMONK_ADMIN_USER=admin` +
  `LISTMONK_ADMIN_PASSWORD` for `--install`); compose refuses to start with an empty password;
- the app has no login unless configured: Glance's `glance.yml` sets `auth:` (user `admin`, a generated
  64-byte `GLANCE_SECRET_KEY`), both passed by compose, which refuses to start without them;
- the app only offers a first-visitor setup API: setup's LAST step, right after the first deploy (the
  preview is still owner-only), calls it with `ADMIN_PASSWORD` — Uptime Kuma's socket `setup` (user
  `admin`), Metabase's `/api/setup` with its setup token (`admin@example.com`), Ghost's
  `/ghost/api/admin/authentication/setup/` (owner `admin@example.com`), Actual Budget's
  `/account/bootstrap` (server password);
- the app seeds a default login: Umami's `admin`/`umami` is changed to `ADMIN_PASSWORD` by setup's
  last step through `/api/me/password`.
- the app makes its first account admin on a "first run" page: Password Pusher (guarded upstream by a boot
  code in the container log). Setup's last step creates `admin@example.com` as admin with a `rails runner`
  (the password on stdin) before anyone can reach that page. Its compose also sets
  `PWP__DISABLE_SIGNUPS=true` and `PWP__ALLOW_ANONYMOUS=false`: only a signed-in user creates a push, so a
  public address is not a free file and link host for strangers, while opening a push link needs no
  account (upstream always allows that). URL and QR pushes are off (`PWP__ENABLE_URL_PUSHES=false`,
  `PWP__ENABLE_QR_PUSHES=false`) because 2.17.3's anonymous switch misses them (upstream #5091; owner,
  2026-11-22). `PWPUSH_MASTER_KEY` (upstream falls back to a public default
  key) and `SECRET_KEY_BASE` are generated per pod, compose refuses to start without them, and the key
  guard pins `PWPUSH_MASTER_KEY`.
- the app makes whoever registers FIRST its superadmin and has no switch to close registration: Checkmate.
  Setup's last step registers `admin@example.com` through `/api/v1/auth/register` (body `{"user":{…}}`)
  with a throwaway password, because Checkmate's password rule (upper, lower, digit, symbol) refuses the
  generated hex `ADMIN_PASSWORD`; it then sets the stored bcrypt hash to `ADMIN_PASSWORD` with the app's
  own bcryptjs, and passes only if a sign-in with `ADMIN_PASSWORD` returns a superadmin (otherwise someone
  else registered first). Once a superadmin exists, upstream requires an invite token to register, so
  the lock holds without a setting. `JWT_SECRET` and `ENCRYPTION_KEY` are generated per pod, compose
  refuses to start without them, and the key guard pins `ENCRYPTION_KEY`. Upstream's daily anonymous
  usage report is off (`TELEMETRY_ENABLED: "false"`), as AnythingLLM's is.
- the app has a web installer that sets up the database and the admin for whoever opens it: Dolibarr
  (`install.php`). The official image installs at first start BEFORE Apache serves anything, creating
  `admin` from `ADMIN_PASSWORD` (compose refuses a missing one; upstream defaults to `admin`/`admin`) and
  writing `documents/install.lock`, which shuts every install and upgrade page. The env's `start.sh` wraps
  the image's entrypoint and refuses to start Apache without the lock; on an image-version change it drops
  the lock before Apache runs so the image migrates the database, then the lock is back. Setup's last step
  sets what Dolibarr's own installer would and the image skips (`DATABASE_PWD_ENCRYPTED`,
  `MAIN_SECURITY_HASH_ALGO=password_hash`, a random `PAYMENT_SECURITY_TOKEN`), stores `ADMIN_PASSWORD` again
  with Dolibarr's `setPassword` (bcrypt, no clear-text copy instead of the image's unsalted md5), and passes
  only if there is one user, `install.php` answers "disabled", and a real sign-in with `ADMIN_PASSWORD`
  reaches a signed-in page; otherwise it stops `dolibarr` and `cron`. Public pages (membership sign-up,
  tickets, payments, event registration, the REST API) stay off with their modules; only `Cron` is turned
  on, for the scheduled-jobs container (upstream's `DOLI_CRON=1` on the same image). `DOLI_INSTANCE_UNIQUE_ID`
  (the key stored passwords are encrypted with; upstream falls back to a public value) and `DOLI_CRON_KEY`
  are generated per pod and the key guard pins the first. `DOLI_URL_ROOT` (`dolibarr_main_url_root`, the
  address in email and PDF links) is the pod's preview URL from `podway preview` (localhost only without one).
- the app makes its FIRST sign-up the owner from its sign-in page: Kener (`/account/signin?/signup`, answered
  "Set up already done" once a user exists). Setup's last step posts that form action with a throwaway
  password, because Kener's password rule (upper, lower, digit) refuses the generated hex `ADMIN_PASSWORD`,
  sets the stored bcrypt hash to `ADMIN_PASSWORD` with the app's own bcrypt, and passes only with exactly one
  user who is the owner (`is_owner`) and a real sign-in that lands in `/manage/`. `KENER_SECRET_KEY` (signs
  sessions and API keys) is generated per pod and pinned by the key guard; `ORIGIN` is the pod's preview URL
  (SvelteKit refuses form posts from any other origin, so a custom domain needs `ORIGIN` changed — the
  kickoff says so). Compose refuses to start without either. The status page itself has no sign-in, so the
  preview stays private until the owner publishes it.
- the app gives the account and admin to whoever opens `/setup` first: DocuSeal. Setup's last step fills that
  form through the app's own CSRF-protected POST (password on curl's stdin, app URL = the pod's preview URL)
  only while there are no users, then passes only with exactly one user, a sign-in with `ADMIN_PASSWORD`, and
  a signed-in `/settings/profile`. DocuSeal has no public sign-up. Postgres (not upstream's SQLite default) so
  the engine snapshots with `pg_dump`; `SECRET_KEY_BASE` (it derives the key that encrypts the stored signing
  certificate) is generated per pod and pinned by the key guard. The official image runs unmodified
  (AGPL-3.0 with an attribution term: its "Powered by DocuSeal" stays).
- the app's open registration can be closed but then has no way to make the first account: HeyForm
  (`APP_DISABLE_REGISTRATION: "true"` from the first start; others join only through a workspace invite
  link). Setup's last step creates `admin@example.com` with the app's own user schema and bcrypt (email
  verified; `VERIFY_USER_EMAIL: "false"` because a pod has no mail) only while there are no users, and passes
  only with exactly one user and a GraphQL sign-in with `ADMIN_PASSWORD`. `SESSION_KEY`, `FORM_ENCRYPTION_KEY`
  and `INTEGRATION_ENCRYPTION_KEY` are generated per pod (the key guard pins the last); `TRUST_PROXY: "1"`
  (podway-gateway is the one proxy). MongoDB is the official `mongo` image (it carries mongodump for
  snapshots) and Redis replaces upstream's KeyDB.
- the app gives its admin to whoever finishes `/install` first: Dify. `INIT_PASSWORD` (generated per pod,
  ≤30 characters, Dify's cap) locks `/install` from the first start; setup's last step unlocks it
  (`/console/api/init`), creates `admin@example.com` with `ADMIN_PASSWORD` (`/console/api/setup`), and
  passes only when setup reads `finished` and a real sign-in (Dify takes the password base64-encoded)
  reaches `/console/api/account/profile`; on failure it stops the `api` service. `ALLOW_REGISTER` and
  `ALLOW_CREATE_WORKSPACE` are false (people join by invite). The secrets upstream ships as fixed defaults
  (plugin daemon key, inner API key, sandbox key, Redis password) are generated per pod, `SECRET_KEY`
  (encrypts saved model-provider keys) is pinned by the key guard, the update check, Sentry and Next.js
  telemetry are off, and the code sandbox's only route out is the SSRF proxy (an `internal` network).
- the app's first admin would confirm by EMAIL, which a pod cannot send: Discourse (the official prebuilt
  `discourse/discourse` web image, ESR line, with Postgres 18 + pgvector and Redis). Setup's last step runs
  `admin.rb` through `rails runner` (password in the environment, script on stdin): an active, approved
  `admin@example.com` admin, then `invite_only` and `must_approve_users` on, anonymous statistics and
  version checks off; it passes only with exactly one user who is the admin and a real CSRF + session
  sign-in. With `invite_only`, Discourse answers a sign-up with a fake "activation mail sent" and creates no
  user. Without SMTP it sends no mail at all (sign-up, invite, reset): people join through invite LINKS,
  and the long description and kickoff say so; optional `DISCOURSE_SMTP_*` in `.env` turn mail on.
- the app makes whoever registers first the admin of its only organisation: SigNoz. Setup's last step
  registers `admin@example.com` (`/api/v1/register`) with a throwaway password, because SigNoz's rule (upper,
  lower, digit, symbol) refuses the generated hex, sets the stored bcrypt hash to `ADMIN_PASSWORD`
  (`config/admin-password.sql`, pgcrypto in the maintenance database), and passes only with a sign-in that
  reads the signed-in user; SigNoz then answers further registrations "self-registration is disabled".
  Telemetry INTO SigNoz (OTLP/HTTP `/v1/traces|metrics|logs` through the :3000 front door) needs the
  generated `INGEST_TOKEN` secret (`Authorization: Bearer` or `signoz-ingestion-key`), else 401; the
  collector's own ports are never published. The stats reporter and analytics are off and the JWT secret
  is generated per pod.
- the app has no accounts, only one optional password that is off by default: changedetection.io (anyone who
  reaches it could add watches that make the pod fetch any URL). Setup writes `SALTED_PASS` (the app's own
  format: base64 of a 32-byte salt + PBKDF2-SHA256 of `ADMIN_PASSWORD`, 100000 rounds) to `.env` and compose
  passes it, so the password is on from the first start; the secret's sign-in has no user name. `BASE_URL`
  (links in change alerts) is the pod's preview URL. An `.env` from before has no `SALTED_PASS` and runs as
  it did (the preview stays owner-only).
- the app gives the first admin to whoever signs up on a FRESH instance unless `SETUP_TOKEN` is set:
  Formbricks 6. Compose refuses to start without a generated `SETUP_TOKEN`; setup's last step uses it at once
  on the app's own `/api/internal/signups` (mailing-list opt-ins false) with a throwaway password, because
  Formbricks' password rule (an upper-case letter and a digit) refuses the generated hex `ADMIN_PASSWORD`;
  it then sets the credential account's bcrypt hash to `ADMIN_PASSWORD` (pgcrypto, computed in the server's
  maintenance database, password on stdin) and passes only with exactly one user and a Better Auth sign-in
  (`/api/auth/sign-in/email`) with `ADMIN_PASSWORD`. After the first user, self-hosted sign-up is invite-only
  upstream. `TELEMETRY_DISABLED=1`; email verification and password reset are off (a pod has no mail; the
  owner can add SMTP). Formbricks 6 needs SpiceDB, Hub and Cube, so the stack is upstream's compose minus
  the optional services; SpiceDB keeps its graph in a `spicedb` database on the same Postgres, which the
  engine dumps and restores with the app's (`DB_EXTRA_NAMES`), and `authzed-initialize` (`formbricks-authzed
  upgrade prepare`) reconciles it from Postgres on every `up`. `ENCRYPTION_KEY` is pinned by the key guard.
If such a setup step fails, it SHALL stop the app container and fail setup, so the open setup screen or
the default login never serves (wallabag's rule). Ghost runs with `security__staffDeviceVerification=false`
because a pod has no mail and the emailed new-device code would lock the owner out. Pods created before
this change keep their files unchanged; new pods only (the envs ship in the next pod-base image).

#### Scenario: A stranger tries to claim a new app
- **WHEN** someone posts the app's first-run setup (Uptime Kuma `setup`, Metabase `/api/setup`, Ghost
  setup, Actual `/account/bootstrap`, listmonk's first-user form, Password Pusher's first-run page or
  sign-up form, Checkmate's `/api/v1/auth/register` with or without a made-up invite token, Dolibarr's
  `install.php` or any `/install/` step, Kener's sign-up action, DocuSeal's `/setup`, HeyForm's `signUp`
  with or without a made-up invite, Formbricks' `/api/internal/signups` with or without a made-up setup
  token, Dify's `/console/api/setup` with or without `/console/api/init`, Discourse's sign-up, SigNoz's
  `/api/v1/register`) on a new
  pod after setup
- **THEN** the app refuses (already set up) and no new admin exists

#### Scenario: Default and anonymous access are refused
- **WHEN** someone signs in to a new Umami pod as `admin`/`umami`, or opens a new Glance pod without
  signing in
- **THEN** Umami answers 401, and Glance redirects to `/login`

#### Scenario: The owner's first login
- **WHEN** the owner signs in with the app's admin user and the `ADMIN_PASSWORD` secret
- **THEN** they are signed in as the app's admin (Uptime Kuma, Metabase superuser, Ghost Owner,
  listmonk Super Admin, Umami admin, Glance, Actual Budget, Password Pusher admin, Checkmate Super Admin,
  Dolibarr `admin`, Headscale's Headplane owner, Kener owner, DocuSeal admin, HeyForm account, Formbricks
  owner, changedetection.io, Dify admin, Discourse admin, SigNoz admin)

#### Scenario: A stranger cannot create a Password Pusher push
- **WHEN** someone who is not signed in tries to create a push (the web form or `POST /p.json`)
- **THEN** they are sent to sign in (401 for the API), while the owner's push links still open for anyone
  who has them

### Requirement: Headscale is a network for the owner's own devices only

Headscale (a Tailscale-compatible control server, `environments/headscale`, offered in the catalog
since pod-base 0.8.138 baked it) runs three containers: `headscale/headscale`, Headplane (its web admin, MIT) at
`/admin`, and Caddy serving both on port 3000. Only Caddy publishes a port.
- **Sign-in:** `/admin` SHALL need HTTP basic auth as `admin` with `ADMIN_PASSWORD` (Caddy keeps only a
  bcrypt `ADMIN_HASH`; compose refuses to start without it). Headplane runs in proxy-auth mode and trusts
  only the `Remote-User` header Caddy sets from the checked sign-in (Caddy drops the other identity
  headers); its server-side Headscale API key is made by setup (`headscale apikeys create`, 10 years) and
  kept in `.env`. Headscale's own REST API needs an API key; a device needs a key the admin makes.
- **No exit nodes:** the policy is a read-only file (`policy.mode: file`; Headplane shows it read-only).
  It SHALL allow traffic only to the tailnet ranges and private LANs (10/8, 172.16/12, 192.168/16): no
  `*` destination, no `autogroup:internet`, no `autoApprovers`. So an exit node carries nothing even if
  approved, and every route waits for the admin. `caps.sh` also withdraws any approved `0.0.0.0/0`/`::/0`.
- **Caps:** at most `MAX_NODES` devices (default 20) and `MAX_USERS` users (default 5), in `.env`.
  `caps.sh`, scheduled every 5 minutes by setup (`podway schedule` "Headscale caps", an `--exec` job),
  removes the newest devices/users beyond them and exits 1 when it acted (the agent is told).
- **No inbound UDP:** the embedded DERP/STUN server is off; devices relay through Tailscale's public DERP
  map (`derp.urls` default) when they cannot connect directly.
- **Address:** `server_url` (`HEADSCALE_SERVER_URL`) and Headplane's `base_url` are `SERVER_URL` in `.env`,
  the pod's preview URL from `podway preview` (localhost without one). The preview starts PUBLIC (devices
  must reach it; /admin, the API and device sign-up stay behind the password and keys). A changed address needs
  every device to sign in again.
- Setup's last step SHALL prove the policy loads, `/admin` answers 401 without the password, and with it
  lands on Headplane's machine list (not its API-key login); otherwise it stops all three containers.
- The card and the create screen say it is for the owner's own access to their own devices and pods and
  link Podway's Terms (section 4: no sharing access, no exit nodes or proxies for others, no reselling, no
  getting around network blocks); the create screen renders "Podway's Terms" in an app's long description
  as a link to `/terms`.

#### Scenario: An exit node is advertised
- **WHEN** a device on a new Headscale pod advertises itself as an exit node
- **THEN** the route stays unapproved, other devices see no exit node to use, and if the admin approves it
  anyway the device's packet filter still holds no internet range and `caps.sh` withdraws the approval

#### Scenario: A stranger opens the admin
- **WHEN** someone opens `/admin` without the password, with a wrong one, or with a forged `Remote-User`
- **THEN** Caddy answers 401 and nothing reaches Headplane

### Requirement: listmonk's email links use the pod's address

listmonk installs Settings > General > Root URL (`app.root_url` in its `settings` table) as
`http://localhost:9000` and reads it only from that table (`LISTMONK_app__root_url` is ignored), so the
confirm, unsubscribe and archive links in every email would point at localhost. Setup's last step SHALL set
it to the pod's preview URL (`podway preview`, no trailing slash) with one SQL `UPDATE` guarded on the
localhost default, then restart listmonk so it reloads the value. A value the owner set is never replaced,
and a re-run changes nothing. A custom domain is not followed: the kickoff tells the agent to change Root URL.

#### Scenario: A fresh listmonk pod
- **WHEN** setup finishes on a new listmonk pod
- **THEN** `app.root_url` is the pod's preview URL, and running setup again leaves it (and an owner-changed
  value) unchanged
