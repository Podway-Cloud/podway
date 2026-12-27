/**
 * Keys the owner adds in the Secrets tab reach the app's CONTAINER (2026-12-27: a Postiz owner added an
 * OpenAI key there and Postiz never saw it, because every app's compose.yaml passes a fixed list).
 *
 * One shared step for every app, run by "Restart app": copy the pod's secrets to a file only the pod user
 * can read, and point a generated `compose.override.yaml` at it. Compose loads that file by itself, so every
 * later `docker compose` (app-admin upgrades, app watch, the agent) keeps the keys. `env_file` loses against
 * `environment:`, so a key can never replace a value the app's own compose.yaml sets (DATABASE_URL, …).
 *
 * - PODWAY_* never goes in: those are the platform's own (agent logins, clone token).
 * - ADMIN_PASSWORD stays out: setup already gave it to the app, and it need not sit in its environment.
 * - Services on the app's own image get the keys too (Dify's and Twenty's workers).
 * - An override file the owner wrote is never touched.
 * ponytail: a value with a line break is skipped; compose env files are one line per key.
 *
 * Runs in ~/work as `dev`, after app.manifest is sourced and COMPOSE_PROJECT_NAME is set. Sets
 * keys_changed=1 when containers must be recreated (a plain `restart` keeps the old environment).
 */
export const SYNC_APP_KEYS = String.raw`
keys_changed=; svcs=; sec="${"$"}{PODWAY_SECRETS_ENV:-/etc/podway/secrets.env}"; keyfile="$HOME/.podway/app-keys.env"; ov=compose.override.yaml
if [ -r "$sec" ] && { [ ! -e "$ov" ] || grep -q '^# podway: generated' "$ov"; }; then
  umask 077; mkdir -p "$HOME/.podway"
  sed -nE "s/^([A-Z][A-Z0-9_]*)='(.*)'${"$"}/\1=\2/p" "$sec" | sed "s/'\\\\''/'/g" | grep -vE '^(PODWAY_|ADMIN_PASSWORD=)' > "$keyfile.new"
  if [ -s "$keyfile.new" ] || [ -e "$ov" ]; then
    svcs="$(docker compose config --format json 2>/dev/null | jq -r --arg s "$APP_SERVICE" '.services as $a | $a | to_entries[] | select(.key == $s or (.value.image != null and .value.image == $a[$s].image)) | .key')"
    if [ -n "$svcs" ]; then
      { echo '# podway: generated from the Secrets tab. Do not edit: the next Restart app writes it again.'; echo 'services:'
        for s in $svcs; do printf '  %s:\n    env_file:\n      - { path: "%s", required: false, format: raw }\n' "$s" "$keyfile"; done; } > "$ov.new"
      cmp -s "$keyfile.new" "$keyfile" && cmp -s "$ov.new" "$ov" || keys_changed=1
      mv "$ov.new" "$ov"; mv "$keyfile.new" "$keyfile"
    fi
  fi
  rm -f "$keyfile.new"
fi
`;
