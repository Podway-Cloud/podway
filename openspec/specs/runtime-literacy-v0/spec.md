# runtime-literacy-v0 Specification

## Purpose
Makes a pod self-documenting about its own runtime through a `podway` CLI (info and preview commands) and universal runtime rules that point the agent at that CLI. It exposes a running app on port 3000 at a preview URL, with access restricted to the owner unless the pod is explicitly made public.
## Requirements
### Requirement: The pod self-documents its runtime via a CLI

Every pod SHALL provide a `podway` command on PATH that prints the pod's live runtime facts read
from local metadata, so the agent never relies on a hardcoded or drifting description.

#### Scenario: `podway info` reports the environment

- **WHEN** `podway info` runs in a pod
- **THEN** it prints the slug, environment name, preview URL, what persists (`~/work`) versus what
  resets, egress policy, and the agent
- **AND** it prints when the pod spec was last updated and when the image was built, so an agent
  can tell a stale reading from a current one before it reports a measurement
- **AND** it prints a `db:` line naming the built-in Postgres (localhost:5432, data `~/.pgdata`,
  database `app`, `$DATABASE_URL`), and the runtime rules say the same, so an agent uses it instead
  of installing a second database

#### Scenario: `podway info` always surfaces the owner's dashboard link

- **WHEN** `podway info` runs in a pod that has a preview URL
- **THEN** it prints the owner's control-page (`cockpit:`) URL — where secrets and settings are
  managed — using the spec's `cockpitUrl` when present, and otherwise DERIVING it from the preview
  URL, so the link is never silently omitted for an older pod whose spec predates the field. Podway's
  own preview roots (`podway.site`, legacy `preview.podway.cloud`) derive `podway.io`, never the
  preview domain itself, which hosts no dashboard

#### Scenario: `podway preview` reports the URL for a port

- **WHEN** `podway preview` runs (optionally with a port; default 3000)
- **THEN** it prints the preview URL for that port and notes it is owner-only until made public

### Requirement: Every pod carries universal runtime rules

A podway-authored runtime-rules document SHALL be present at the user-level `~/.claude/CLAUDE.md`
in every pod, stating the disposable-pod facts and pointing at the `podway` CLI for live values,
without clobbering a file the user already has.

#### Scenario: Rules are present and point at the CLI

- **WHEN** a pod boots
- **THEN** `~/.claude/CLAUDE.md` exists and references `podway info` for the environment/preview URL

#### Scenario: Rules state the user is not on the machine

- **WHEN** the runtime rules are read by the agent
- **THEN** they SHALL tell it that the user reaches the pod remotely and cannot open `localhost`
  URLs, pod file paths, or (for a document) the preview URL — and to surface content by printing it
  into the conversation or committing and sharing the repo link, reserving the preview URL for a
  running app and only when reachable

### Requirement: The always-loaded rules enumerate the podway capability surface

The runtime rules (always in the agent's context, not an on-demand skill) SHALL name the `podway`
capabilities an agent is otherwise liable to overlook and reinvent, so an agent reaches for the
built-in before improvising, installing a system package, or standing up its own tunnel. At minimum
they SHALL cover: the owner's **relay** as the sanctioned residential egress (`podway relay status`,
`$PODWAY_RELAY_PROXY`), inter-pod **messaging** (`podway msg`), sanctioned web **fetch**
(`podway fetch`), the **secrets** command family (`podway secrets`), and durable **schedule/startup**.
The guidance SHALL NOT be gated behind an environment capability flag.

#### Scenario: An agent restoring egress is pointed at the relay, not a foreign tunnel

- **WHEN** the always-loaded rules address network egress
- **THEN** they SHALL name the owner's relay (`$PODWAY_RELAY_PROXY` / `podway relay status`) as the
  sanctioned path and SHALL distinguish it from evasion, so the agent does not reach for tailscale,
  a VPN, or a hand-rolled tunnel — and `podway info` SHALL surface the relay's presence and state

#### Scenario: An agent can discover inter-pod messaging without prior knowledge

- **WHEN** the always-loaded rules or `podway info` are read
- **THEN** they SHALL reference `podway msg` (and `podway --help` for the full surface), so an agent
  learns it can message the owner's other pods without being told out of band

#### Scenario: A workload can verify its live egress identity, not just "connected"

- **WHEN** a workload requires the owner's residential egress and needs to confirm its traffic is
  actually diverted there (not silently exiting the datacenter)
- **THEN** `podway relay check` SHALL measure the LIVE exit IP end-to-end through
  `$PODWAY_RELAY_PROXY`, classify it as residential vs hosting/datacenter (by hosting/ASN, so a
  normal residential-IP rotation is NOT flagged), compare it to the pod's own datacenter egress, and
  exit non-zero unless egress is genuinely diverted — so a workload can gate on it rather than
  hand-rolling an IP check that misreads a rotated address as a datacenter fallback

#### Scenario: The agent hands the user a working file link, never a dead pod path

- **WHEN** the agent needs the user to open a file that lives on the pod
- **THEN** it SHALL give a reference the user's own device can resolve — for a committed file,
  `podway link <path>` prints the file's **GitHub URL** — or hand the file over (file-send tool) or
  paste it inline; it SHALL NOT present a pod path (absolute like `/home/dev/…` or repo-relative like
  `docs/x.md`) as something to click, because such a path resolves against the user's device and fails

#### Scenario: A pod asks the owner for a secret via the dashboard, never a raw command

- **WHEN** the agent needs a secret the owner has not set
- **THEN** the guidance and CLI SHALL direct it to `podway secrets request KEY "why"` (which records
  the ask and prints the dashboard link), and there SHALL be no pod-writable `secrets set`; an
  attempt at `podway secrets set` (or another unknown subcommand) SHALL fail with a message naming
  `podway secrets request` and stating the owner adds secrets in the dashboard — so a user is never
  told to run a raw CLI command to store a secret

#### Scenario: Moving an existing project in asks for all its settings at once

- **WHEN** the agent moves an existing project onto the pod
- **THEN** the always-loaded rules SHALL tell it to first find every env name the project uses, then
  send ONE message (no per-key secret requests) with the names, the Secrets-tab link and the export
  step for the detected host (Vercel `vercel env pull`, Netlify `netlify env:list --plain`, Railway Raw
  Editor, Heroku `heroku config --shell`, Render's Environment page; Fly values can't be read back)
- **AND** after the paste, ask only for what is still missing in one message (never key-by-key unless
  1-2 remain), repoint URL-type settings at the preview URL, name the OAuth consoles/webhooks still on
  the old host, and translate host config (crons → `podway schedule`, workers → `podway startup`, the
  web process → :3000)

### Requirement: A running app on port 3000 is reachable at a preview URL

The gateway SHALL serve `<slug>.<PODWAY_PREVIEW_BASE>` (`<slug>.podway.site` on cloud) by proxying HTTP and WebSocket traffic to the
pod's port 3000 over the private network.

#### Scenario: Owner opens the preview

- **WHEN** the authenticated owner requests the pod's preview URL and an app is listening on 3000
- **THEN** the gateway proxies the response (including WebSocket upgrades for HMR)

#### Scenario: The app learns the public address it was asked for

- **WHEN** a request reaches the pod through a preview host or a custom domain (HTTP or WebSocket)
- **THEN** the gateway sends `X-Forwarded-Host` (the original Host), `X-Forwarded-Proto` (the incoming
  value, else `https`), and `X-Forwarded-For` and `X-Real-IP`, each exactly one address: the trusted
  visitor address; the HTTP Host sent upstream stays the pod's own address, since dev servers check it

#### Scenario: The visitor's address cannot be forged

- **WHEN** a preview or custom-domain request (HTTP or WebSocket) carries client-sent `X-Forwarded-For`,
  `X-Real-IP`, `Forwarded` or `Fly-Client-IP`
- **THEN** none of them reaches the app: `Forwarded` and `Fly-Client-IP` are dropped, and `X-Forwarded-For`
  / `X-Real-IP` are replaced by the trusted visitor address. In cloud that is `Fly-Client-IP`, trusted only
  when the gateway runs on Fly (`FLY_APP_NAME` set) and the socket peer is Fly's proxy (172.16.0.0/12, which
  WireGuard and the internet cannot source); otherwise, and always on self-host, it is the socket peer
  (behind the owner's own reverse proxy that is the proxy's address: shared, never forgeable). The app's
  socket peer is the gateway, so apps trust exactly ONE proxy hop (Express `trust proxy` 1, Laravel
  `TRUSTED_PROXIES`, X-Real-IP readers as-is)

#### Scenario: A suspended pod is not served (resume required)

- **WHEN** a preview request arrives for a suspended pod
- **THEN** the gateway refuses the request and SHALL NOT wake the pod — the owner must resume it first

### Requirement: Preview access is owner-authed unless made public

A preview SHALL require the pod owner's authenticated session by default; a per-pod public toggle
SHALL allow unauthenticated access when the owner opts in.

#### Scenario: Non-owner is blocked on a private pod

- **WHEN** a logged-out or non-owner client requests a private pod's preview
- **THEN** the request is rejected

#### Scenario: Public toggle allows anonymous access

- **WHEN** the owner marks the pod public
- **THEN** an unauthenticated client can load the preview

### Requirement: A public pod site carries a "Made with Podway" badge unless turned off

For a top-level page load (GET with `sec-fetch-dest: document`, or an Accept including `text/html`
when no fetch metadata is sent) of a PUBLIC preview or a custom domain whose pod's badge is on, the
gateway SHALL ask the pod for an uncompressed body (`accept-encoding: identity`, page loads only) and,
when the response is 200 `text/html` without a `content-encoding` and at most 5 MB, insert
`<script src="<app origin>/badge.js" async></script>` before the last `</body>` (case-insensitive; at
the end when there is none), recompute `content-length`, and add the app origin to the page's CSP
`script-src` (or a `script-src` derived from `default-src`). Every other response — owner-only
previews, assets, API, non-200, HEAD, WebSocket, compressed or oversize HTML — SHALL pass through
unchanged. The badge is ON by default for a free pod (owner has no card on file, or it is the account's
free pod) and OFF for a paid one; the owner's explicit choice wins (`pods.badge`, null = default). The
gateway caches the decision per pod for 60 s and computes it only on such page loads. Self-host never
shows a badge. `badge.js` (served by the web app, cached) renders a closed-shadow-DOM pill in the
browser top layer on `<html>`, re-attaches if the page removes it, moves bottom-left when a site's
fixed corner widget is there, lifts itself above a fixed/sticky bar anchored to the viewport bottom (a
phone tab bar: its height + 8px; checked at start, 1 s after `load`, and on resize/orientationchange)
unless the site sets its own lift with `--podway-badge-offset: <px>` on `:root`, shows only its icon
(a >= 24px target; a tap opens the card) at widths <= 480px, does nothing inside an iframe or twice, opens a card linking to
`/business?ref=badge&site=<hostname>`, and "Hide this badge" removes it for that visitor
(localStorage on the site's origin); it sends nothing anywhere.

#### Scenario: A visitor opens a free pod's public site

- **WHEN** a visitor loads a public free pod's HTML page
- **THEN** the page carries the badge script before `</body>` and a correct `content-length`

#### Scenario: Owner-only preview, assets and paid pods are untouched

- **WHEN** the preview is owner-only, or the request is an asset/API call, or the pod is paid with no explicit choice
- **THEN** the response is proxied byte-for-byte as before

#### Scenario: A phone site with a fixed bottom tab bar

- **WHEN** a visitor opens a badged site at 390x844 whose fixed 60px tab bar spans the bottom
- **THEN** the badge sits above the bar and a tap on the bar's right-hand tab reaches the tab

### Requirement: Agents are told which kind of job to use

The runtime rules and `podway schedule` help SHALL state that `--do` is a prompt typed into the chat and
costs a turn, and SHALL give one decision line: no judgement needed → `--exec`; judgement but not the
conversation → `--prompt-file`; needs the conversation or the owner → `--do`. They SHALL say to batch
related AI work into one agent job with a task file, and where runs are logged.

#### Scenario: An agent sets up an hourly health ping

- **WHEN** an agent reads the rules to schedule an hourly `curl`
- **THEN** the rules lead it to `--exec`, not to `--do` or a hand-written startup loop

### Requirement: `podway hold` keeps automatic updates off a long job

The CLI SHALL provide `podway hold [--reason R] -- <cmd…>`, which runs the command, holds automatic
updates while it runs (recording the CLI's own pid, so a kill releases it), releases the hold when the
command exits — crash included — and exits with the command's exit code; arguments after `--` belong to
the command (a `--help` there is the command's, not podway's). `podway hold --for <90s|30m|2h|1d> "reason"`
SHALL make a timed hold; every hold SHALL be capped at 24 hours. `podway hold --list` SHALL show the active
holds as the pod-agent reports them (falling back to the hold file when it is unreachable), and
`podway hold --release [ID]` SHALL drop one hold, or all without an ID. The runtime rules SHALL tell agents
to wrap long background jobs in `podway hold -- …` so an update never kills them.

#### Scenario: A held command fails
- **WHEN** `podway hold -- ./crawl.sh` runs and `crawl.sh` exits 7
- **THEN** the hold SHALL exist while it runs, be gone afterwards, and `podway hold` SHALL exit 7

#### Scenario: A timed hold over 24 hours
- **WHEN** `podway hold --for 3d "x"` runs
- **THEN** the hold SHALL end 24 hours after it began, and the CLI SHALL say so


### Requirement: The rules name the owner's custom domain

The always-loaded runtime rules SHALL tell the agent that the owner can serve the pod's app on their own
domain from the cockpit's Domain page (which shows the DNS records and issues HTTPS), that there is no
CLI for it, and that the app receives the requested name in `X-Forwarded-Host`.

#### Scenario: An owner asks for their own domain

- **WHEN** the owner asks the agent to serve the app on their own domain
- **THEN** the agent SHALL send the cockpit Domain-page link and SHALL NOT say the feature does not exist

### Requirement: The rules teach serving a production build on the preview port

The always-loaded runtime rules SHALL tell the agent how to make the preview show a production build:
`podway dev disable` (lasting, unlike `podway dev stop`), register its own server on :3000 with
`podway startup add --port 3000`, build into a new folder and switch only after a successful build (keeping
the previous one for rollback), and keep any extra dev server on another port without a public URL.

#### Scenario: An agent wants the preview to show what ships

- **WHEN** the agent replaces the dev server with a production server on :3000
- **THEN** it SHALL use `podway dev disable` and a `podway startup` entry, so the dev server does not return on
  the next boot and fight for the port

#### Scenario: Disabling the dev server never stops the owner's own server

- **WHEN** `podway dev disable` runs while podway's dev server is NOT running (the owner's own server holds :3000)
- **THEN** it SHALL only write the disable flag and SHALL NOT ask the pod-agent to stop anything


### Requirement: Pod-aware kill and undoable delete replace two risky habits

The `podway` CLI SHALL provide `podway kill :PORT|PID|name` and `podway rm PATH…` with `podway undo [ID]`
and `podway trash` (owner, 2026-11-12). `podway kill` SHALL never match its caller, its shells, tmux, the
pod-agent or an agent CLI; SHALL send a process that belongs to a `podway startup` entry or the supervised
dev server (the entry's pid or a descendant of it, by parent chain, stopping at the nearest agent CLI) to that
supervisor instead of killing it; and SHALL escalate TERM → KILL and verify the process
(and a :PORT) is gone. `podway rm` SHALL move targets to a trash on the home volume (kept 7 days, capped at
2 GB or 10% of free space, oldest purged first), refuse `/`, `~`, `~/work`, podway/agent state, mount points
and paths outside `$HOME` without `--force`, and move a symlink itself. The always-loaded rules SHALL name
both replacements near the top; Claude SHALL get a PreToolUse hook that denies recursive `rm` under `$HOME`
and `pkill -f` / `killall` with a one-line reason naming the podway command (failing open when the pod's
`podway` lacks the commands); Codex SHALL get the same as `forbidden` execpolicy rules in
`~/.codex/rules/podway.rules`.

#### Scenario: An agent tries `rm -rf dir/*`
- **WHEN** Claude runs `cd x && rm -rf pw2/*` under `$HOME`
- **THEN** the hook SHALL deny it with "Use `podway rm <paths>`…", and `podway rm pw2/*` SHALL run without a question and be undoable

#### Scenario: Killing a supervised server
- **WHEN** `podway kill :3000` hits the supervised dev server
- **THEN** it SHALL not kill it and SHALL point to `podway dev restart` (or stop it through the supervisor with `--stop`)

#### Scenario: Killing an agent's process when a startup entry launched the agent
- **GIVEN** a startup entry's app launched `claude -p`, and that agent started `uv run pytest`
- **WHEN** the agent runs `podway kill <pytest pid>`
- **THEN** it SHALL stop the pytest: below an agent CLI a process is the agent's own work, not the supervised
  app (2026-12-17: the kill was refused as the app's startup entry and offered `--stop`, which stops the app)

#### Scenario: Killing a process whose startup entry was removed
- **GIVEN** `podway startup remove q01c` left its process running (and its pidfile behind)
- **WHEN** the agent runs `podway kill q01c`
- **THEN** it SHALL stop the process like any unsupervised one, because only a slug still in `startup.json` is
  supervised (crypto sail club, 2026-11-14: the kill was refused and `--stop` failed)
