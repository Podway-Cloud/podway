#!/usr/bin/env bash
# configure.sh — writes OpenClaw's config with the SAFE DEFAULTS the owner approved (2026-11-16).
# Idempotent: setup runs it at first boot, and the agent re-runs it after a secret changes
# (`source <(podway secrets env)` first). It never loosens a setting; it puts each one back.
#
#   - gateway: token auth (the OPENCLAW_GATEWAY_TOKEN pod secret), failed-auth rate limit, browser
#     origins = the owner-only preview address, X-Forwarded-For trusted only from the preview path.
#   - Telegram: owner only (dmPolicy allowlist + allowFrom = TELEGRAM_OWNER_ID), groups blocked.
#   - every agent tool runs in the Docker sandbox: mode "all", network none, read-only root, no caps.
#   - elevated tools off, exec denied, ClawHub skill/plugin installs blocked (installPolicy, no command).
#   - no phone/node pairing by SSH auto-approval; models only by API key (never a Claude subscription).
#   - web: web_fetch (and web_search via Gemini when GEMINI_API_KEY is set) run in the GATEWAY, not the sandbox, with
#     OpenClaw's private-network block on (no loopback, RFC1918, link-local/metadata, IPv6 equivalents).
#   - a short "where you run" note in the agent's AGENTS.md, written ONCE (owner edits/deletes stick).
#   - no first-run BOOTSTRAP.md ritual: it needs workspace access the sandbox (workspaceAccess none) never
#     gives, so every new owner's first reply was "setup isn't finished". Skipped, and the first hello is
#     a normal greeting that says what the bot can do (a second write-once AGENTS.md section).
set -euo pipefail

DIR="${APP_ADMIN_DIR:-$(cd "$(dirname "$0")/.." && pwd)}"
cd "$DIR"
export COMPOSE_PROJECT_NAME=openclaw
DC="docker compose"
SANDBOX_IMAGE="openclaw-sandbox:bookworm-slim"

progress() { echo "podway-progress: $1"; printf '%s' "$1" > "${HOME:-/home/dev}/.podway-progress" 2>/dev/null || true; }
die() { echo "configure: $*" >&2; exit 1; }

[ -f .env ] || die "no .env in $DIR (the env setup writes it)"
mkdir -p data/state data/auth
# One run at a time: two OpenClaw CLI containers on the same state fight over its state lease ("cannot
# verify Gateway ownership"), both fail, and openclaw.json is left without gateway.mode (2026-12-01).
exec 9>data/.configure.lock
flock -w 600 9 || die "another configure.sh run is still going after 10 minutes"
chmod 700 data/state data/auth

# The owner's Telegram user ID must be a number (not a @username or a phone number).
OWNER_ID="${TELEGRAM_OWNER_ID:-}"
OWNER_ID="${OWNER_ID#telegram:}"; OWNER_ID="${OWNER_ID#tg:}"
if [ -n "$OWNER_ID" ] && ! printf '%s' "$OWNER_ID" | grep -Eq '^[0-9]{3,20}$'; then
  # Warn and go on WITHOUT Telegram: aborting here left no gateway config and a crash-looping gateway (2026-12-15).
  echo "configure: TELEGRAM_OWNER_ID must be your numeric Telegram user ID (got a non-number). Telegram stays off." >&2
  OWNER_ID=""
fi

# The sandbox image every tool call runs in. Built once; `--rebuild-sandbox` forces a rebuild.
if [ "${1:-}" = "--rebuild-sandbox" ] || ! docker image inspect "$SANDBOX_IMAGE" >/dev/null 2>&1; then
  progress "Building the OpenClaw sandbox image…"
  docker build -q -t "$SANDBOX_IMAGE" -f sandbox.Dockerfile . >/dev/null
fi

# Run the OpenClaw CLI in a one-off container with the CURRENT environment (a just-added secret is
# visible) and the gateway stopped, so there is one writer for the state. A running gateway is stopped
# here and started again (recreated with the new env) when the script exits, even on an error.
oc() { $DC run -T --rm --no-deps --entrypoint node openclaw-gateway dist/index.js "$@"; }
if [ -n "$($DC ps -q --status running openclaw-gateway 2>/dev/null)" ]; then
  trap '$DC up -d openclaw-gateway >/dev/null 2>&1 || echo "configure: could not start the gateway" >&2' EXIT
  progress "Stopping OpenClaw to apply settings…"
  $DC stop openclaw-gateway >/dev/null 2>&1
fi

# Model: an API key only. OpenRouter first (openrouter/auto), then a direct Anthropic or OpenAI key.
auth_choice=skip
if [ -n "${OPENROUTER_API_KEY:-}" ]; then auth_choice=openrouter-api-key
elif [ -n "${OPENCLAW_ANTHROPIC_API_KEY:-}" ]; then auth_choice=apiKey
elif [ -n "${OPENAI_API_KEY:-}" ]; then auth_choice=openai-api-key
fi
MARK="data/state/.podway-auth-choice"
if [ ! -f data/state/openclaw.json ] || { [ "$auth_choice" != skip ] && [ "$(cat "$MARK" 2>/dev/null)" != "$auth_choice" ]; }; then
  progress "Setting up OpenClaw…"
  # --secret-input-mode ref: the config points at the env var; no key is copied into OpenClaw's files.
  oc onboard --non-interactive --accept-risk --skip-health --mode local \
    --auth-choice "$auth_choice" --secret-input-mode ref \
    --gateway-auth token --gateway-token-ref-env OPENCLAW_GATEWAY_TOKEN \
    --skip-channels --no-install-daemon
  printf '%s' "$auth_choice" > "$MARK"
fi

# The owner-only preview is the only browser origin. A custom domain: the agent adds it to
# OPENCLAW_EXTRA_ORIGINS in .env (space-separated https origins) and re-runs this script.
PREVIEW="$(podway preview 2>/dev/null | head -1 | grep -Eo '^https://[^ ]+' || true)"
EXTRA="$(grep -E '^OPENCLAW_EXTRA_ORIGINS=' .env 2>/dev/null | cut -d= -f2- | tr -d "\"'" || true)"
ORIGINS="$(printf '%s\n' $PREVIEW $EXTRA | jq -Rcs 'split("\n") | map(select(startswith("https://")))')"

# ponytail: 10.77.0.0/24 is the box's WireGuard range the cockpit preview arrives from (2026-11-16).
# Only the XFF header is trusted from it (for the real client IP); it grants no access by itself.
SAFE='[
 {"path":"gateway.mode","value":"local"},
 {"path":"gateway.bind","value":"lan"},
 {"path":"gateway.auth.mode","value":"token"},
 {"path":"gateway.auth.rateLimit","value":{"maxAttempts":10,"windowMs":60000,"lockoutMs":300000}},
 {"path":"gateway.trustedProxies","value":["10.77.0.0/24"]},
 {"path":"gateway.controlUi.allowedOrigins","value":'"$ORIGINS"'},
 {"path":"gateway.nodes.pairing.sshVerify","value":false},
 {"path":"agents.defaults.sandbox.mode","value":"all"},
 {"path":"agents.defaults.sandbox.backend","value":"docker"},
 {"path":"agents.defaults.sandbox.scope","value":"session"},
 {"path":"agents.defaults.sandbox.workspaceAccess","value":"none"},
 {"path":"agents.defaults.sandbox.docker.image","value":"'"$SANDBOX_IMAGE"'"},
 {"path":"agents.defaults.sandbox.docker.network","value":"none"},
 {"path":"agents.defaults.sandbox.docker.readOnlyRoot","value":true},
 {"path":"agents.defaults.sandbox.docker.capDrop","value":["ALL"]},
 {"path":"tools.elevated.enabled","value":false},
 {"path":"tools.exec.security","value":"deny"},
 {"path":"tools.exec.ask","value":"always"},
 {"path":"security.installPolicy.enabled","value":true},
 {"path":"tools.web.fetch.enabled","value":true},
 {"path":"tools.web.fetch.useTrustedEnvProxy","value":false},
 {"path":"tools.web.fetch.ssrfPolicy","value":{"dangerouslyAllowPrivateNetwork":false}},
 {"path":"tools.sandbox.tools.alsoAllow","value":["web_fetch","web_search","automations"]},
 {"path":"agents.defaults.skipBootstrap","value":true}
]'
progress "Applying OpenClaw's safe defaults…"
oc config set --batch-json "$SAFE" >/dev/null

# web_search: Gemini (Google Search grounding) only when the owner set GEMINI_API_KEY. The key stays in
# the environment (a SecretRef by name). Without it search is OFF, never auto-detected from another key.
if [ -n "${GEMINI_API_KEY:-}" ]; then
  oc config set --batch-json '[
   {"path":"tools.web.search.enabled","value":true},
   {"path":"tools.web.search.provider","value":"gemini"},
   {"path":"plugins.entries.google.config.webSearch.apiKey","value":{"source":"env","provider":"default","id":"GEMINI_API_KEY"}}
  ]' >/dev/null
else
  oc config set --batch-json '[{"path":"tools.web.search.enabled","value":false}]' >/dev/null
fi

# What the agent should know about where it runs: appended to its workspace AGENTS.md (an OpenClaw
# bootstrap file, injected every session) ONCE. The flag file, not the text, records it, so an owner
# who edits or deletes the note keeps their version.
NOTE_MARK="data/state/.podway-agents-note"
if [ ! -f "$NOTE_MARK" ]; then
  mkdir -p data/state/workspace
  cat >> data/state/workspace/AGENTS.md <<'NOTE'

## Where you run (Podway)

You run on Podway (podway.io), inside your owner's pod: a private cloud machine. You are OpenClaw, and your owner reaches you through Telegram. The pod also runs Claude Code as its admin agent; Claude manages the pod, its apps, updates and settings. You cannot change the pod: for anything about the pod, apps, settings, updates or secrets, tell the owner to ask Claude in the Podway dashboard or the Claude app. Your tools run in a locked sandbox with no network; web_fetch can read public web pages, and web_search works when your owner has set a search key. Do not claim abilities you do not have.
NOTE
  : > "$NOTE_MARK"
fi

# OpenClaw's first-run ritual (BOOTSTRAP.md: name yourself, pick an avatar, install plugins) needs a session
# that can write the workspace; ours are sandboxed with workspaceAccess none, so it answered the first
# message with "setup is still pending". skipBootstrap (above) stops new copies; this removes the ones
# onboard already seeded (the workspace's, and each session sandbox's copy). Deleting it is OpenClaw's own
# "ritual complete" signal, and it is never recreated.
rm -f data/state/workspace/BOOTSTRAP.md data/state/sandboxes/*/BOOTSTRAP.md
HELLO_MARK="data/state/.podway-agents-hello"
if [ ! -f "$HELLO_MARK" ]; then
  mkdir -p data/state/workspace
  cat >> data/state/workspace/AGENTS.md <<'NOTE'

## First hello (Podway)

Setup is complete; never tell the owner it is unfinished or pending. When the owner says hello or sends /start, greet them in two or three friendly lines, in their language, and say what you can do here: chat and answer questions, read public web pages (and search the web when a search key is set), remember things they tell you, and send them reminders or scheduled messages.
NOTE
  : > "$HELLO_MARK"
fi

# Telegram, owner only. Both the bot token and the owner's ID are needed; with either missing it stays off.
if [ -n "${TELEGRAM_BOT_TOKEN:-}" ] && [ -n "$OWNER_ID" ]; then
  if ! oc config get channels.telegram.enabled >/dev/null 2>&1; then
    # --use-env: the token stays in the environment, never copied into openclaw.json.
    oc channels add --channel telegram --use-env >/dev/null
  fi
  oc config set --batch-json '[
   {"path":"channels.telegram.enabled","value":true},
   {"path":"channels.telegram.dmPolicy","value":"allowlist"},
   {"path":"channels.telegram.allowFrom","value":["'"$OWNER_ID"'"]},
   {"path":"channels.telegram.groupPolicy","value":"allowlist"},
   {"path":"commands.ownerAllowFrom","value":["telegram:'"$OWNER_ID"'"]}
  ]' >/dev/null
fi

echo "CONFIGURED: model=$auth_choice search=$([ -n "${GEMINI_API_KEY:-}" ] && echo gemini || echo off) telegram=$([ -n "${TELEGRAM_BOT_TOKEN:-}" ] && [ -n "$OWNER_ID" ] && echo owner-only || echo off) origins=$ORIGINS"
