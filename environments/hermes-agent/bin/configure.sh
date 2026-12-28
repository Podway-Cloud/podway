#!/usr/bin/env bash
# configure.sh — writes the few Hermes settings Podway owns into data/config.yaml, and leaves the rest of the
# file (the owner's choices, made in Hermes itself) alone. Setup runs it before the first start; "Restart app"
# runs it when the Secrets tab changed; the agent runs it after a new custom domain.
#
#   - webapp.public_url = the address the browser opens. Hermes accepts exactly ONE address: with a wrong one
#     the page hangs at "Connecting to the machine". A custom domain goes in .env as HERMES_PUBLIC_URL.
#   - the client IP is trusted only from the preview path (sign-in rate limit and audit log).
#   - a stranger who writes to the Telegram bot gets no answer (the default would send a pairing code).
#   - a first model (OpenRouter's automatic choice) when that key is set and no model was chosen yet.
set -euo pipefail

DIR="${APP_ADMIN_DIR:-$(cd "$(dirname "$0")/.." && pwd)}"
cd "$DIR"
export COMPOSE_PROJECT_NAME=hermes-agent
[ -f .env ] || { echo "configure: no .env in $DIR (the env setup writes it)" >&2; exit 1; }
mkdir -p data && chmod 700 data

URL="$(sed -n 's/^HERMES_PUBLIC_URL=//p' .env | tail -1 | tr -d "\"'")"
[ -n "$URL" ] || URL="$(podway preview 2>/dev/null | grep -Eo -m1 '^https://[^ ]+' || true)"
URL="${URL:-http://localhost:3000}"; URL="${URL%/}"

telegram=off
if [ -n "${TELEGRAM_BOT_TOKEN:-}" ]; then
  if printf '%s' "${TELEGRAM_OWNER_ID:-}" | grep -Eq '^[0-9]{3,20}$'; then telegram=owner-only
  else echo "configure: TELEGRAM_OWNER_ID must be your numeric Telegram user ID. Until then the bot answers nobody." >&2; telegram=nobody; fi
fi

# One writer at a time: stop a running Hermes, and start it again (with the current keys) on every exit.
if [ -n "$(docker compose ps -q --status running hermes 2>/dev/null)" ]; then
  trap 'docker compose up -d hermes >/dev/null 2>&1 || echo "configure: could not start Hermes" >&2' EXIT
  docker compose stop hermes >/dev/null 2>&1
fi

# Hermes' own Python edits the YAML, as the pod user, so nothing extra is installed on the pod.
# ponytail: 10.77.0.0/24 is the range the pod preview arrives from, the same constant as openclaw/bin/configure.sh.
docker compose run --rm --no-deps -T --user 1000:1000 -e PUBLIC_URL="$URL" \
  --entrypoint /opt/hermes/.venv/bin/python hermes - <<'PY'
import os
from ruamel.yaml import YAML
path, y = "/opt/data/config.yaml", YAML()
cfg = (y.load(open(path)) if os.path.exists(path) else None) or {}
def section(name):
    if not isinstance(cfg.get(name), dict): cfg[name] = {}
    return cfg[name]
section("webapp").update(enabled=True, host="0.0.0.0", port=9120, public_url=os.environ["PUBLIC_URL"])
section("dashboard")["trusted_proxies"] = ["10.77.0.0/24"]
cfg["unauthorized_dm_behavior"] = "ignore"
if os.environ.get("OPENROUTER_API_KEY") and not cfg.get("model"):
    cfg["model"] = {"provider": "openrouter", "default": "openrouter/auto"}
with open(path + ".new", "w") as f: y.dump(cfg, f)
os.chmod(path + ".new", 0o600)
os.replace(path + ".new", path)
PY
echo "CONFIGURED: address=$URL telegram=$telegram openrouter=$([ -n "${OPENROUTER_API_KEY:-}" ] && echo yes || echo no)"
