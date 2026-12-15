#!/usr/bin/env bash
# Podway pod-base — shared config-refresh operations (authored by Podway).
#
# These are the idempotent, hash-guarded "refresh" steps that reconcile a pod's on-disk agent config
# (rules → CLAUDE.md, the managed settings.json slice + the relentless Stop hook, codex AGENTS.md,
# skills) with the CURRENT pod-base + env layer. They were inline in init.sh; they now live here as
# functions so BOTH callers share ONE source of truth:
#   · init.sh   — runs them on every boot (the historical trigger).
#   · podway-refresh — runs them on demand against a RUNNING pod, WITHOUT restarting the agent
#     (docs/plans/live-config-refresh.md). settings/hooks/permissions + skills reach the live agent
#     via Claude Code's file watcher / next skill use; CLAUDE.md prose lands at the next compaction.
#
# Every function is idempotent and NEVER clobbers a user's own edits (hash markers). Every path is
# `${VAR:-default}` so base-image.test.ts can extract each sentinel-delimited BODY and run it against
# temp dirs. Keep the sentinels and the ${VAR:-default} indirection.

# Rules → ~/.claude/CLAUDE.md (USER memory). Reloads in a live session only at the next /compact.
# The relentless rule + skill follow the pod's hold switch (codex-first-class). OFF → remove every copy
# (the delivered layer, Claude's and the workspace's .claude, Codex's skills) and export
# PODWAY_RELENTLESS=off so the runtime-rules steps below strip the marked section from CLAUDE.md and
# AGENTS.md. Copy steps elsewhere only ADD files, so without this an OFF switch changed nothing.
# Give dev its home back after root wrote into it: re-own ROOT-owned paths only. A path some OTHER uid
# owns is a container's bind mount (MariaDB 999, www-data 33, RustFS 10001) — skip it and everything under
# it. The old `chown -R dev` of every top-level entry re-owned ~/ops/espo/db to dev on each pod-agent
# restart (night bundle apply, 01:09 on 2026-11-04 and -05) and MariaDB died on EACCES. ~/.docker-data
# (Docker's data-root) is skipped whole; -xdev keeps it off other mounts.
# ponytail: a file a backup restored under a stray uid stays that uid; fix it by hand.
# Grow the root partition + ext4 to the whole root disk, found by MOUNT, never by name. The image's
# incus-growpart.service hard-codes /dev/sda, but on some pods the home volume is sda and root is sdb, so it
# fails every boot and root stays 10 GB inside a bigger disk. Every boot: a no-op unless the disk grew (the
# provider sizes root at 20 GiB on create/update). Not a block device (a self-host container's overlay) → skip.
pb_grow_root() {
  local src disk part sys=${GROW_SYS_BLOCK:-/sys/class/block}
  src=$(findmnt -n -o SOURCE / 2>/dev/null) || return 0
  case "$src" in /dev/*) ;; *) return 0 ;; esac
  disk=$(lsblk -no PKNAME "$src" 2>/dev/null | head -1)
  part=$(cat "$sys/${src##*/}/partition" 2>/dev/null) || true
  [ -n "$disk" ] && [ -n "$part" ] || return 0
  growpart "/dev/$disk" "$part" >/dev/null 2>&1 && echo "podway: grew root partition $src"
  resize2fs "$src" >/dev/null 2>&1 || true
}

pb_chown_home() {
  local home=${CHOWN_HOME:-/home/dev} owner=${CHOWN_OWNER:-dev}
  chown "$owner:$owner" "$home" 2>/dev/null || true
  find "$home" -xdev \( -path "$home/.docker-data" -o \( ! -user "$owner" ! -user root \) \) -prune \
    -o -user root -exec chown -h "$owner:$owner" {} + 2>/dev/null || true
}

pb_relentless_gate() {
# >>> podway:relentless-gate — base-image.test.ts extracts and runs this block against temp dirs.
local spec="${PODWAY_SPEC:-/etc/podway/pod-spec.json}" home="${PB_HOME:-/home/dev}" etc="${PB_ETC_CLAUDE:-/etc/podway/claude}"
if python3 -c 'import json,sys; sys.exit(0 if (json.load(open(sys.argv[1])).get("relentless") or {}).get("hold") is True else 1)' "$spec" 2>/dev/null; then
  export PODWAY_RELENTLESS=on
else
  export PODWAY_RELENTLESS=off
  rm -rf "$etc/rules/relentless.md" "$etc/skills/relentless" \
    "$home/.claude/rules/relentless.md" "$home/.claude/skills/relentless" \
    "$home/.codex/skills/relentless"
  # ~/work/.claude holds podway's copies ONLY on a scaffold pod (no githubRepo). On a BYO pod it is the
  # USER'S repo — the podway repo itself tracks .claude/skills/relentless — so never delete there.
  if ! python3 -c 'import json,sys; sys.exit(0 if json.load(open(sys.argv[1])).get("githubRepo") else 1)' "$spec" 2>/dev/null; then
    rm -rf "$home/work/.claude/rules/relentless.md" "$home/work/.claude/skills/relentless"
  fi
fi
# <<< podway:relentless-gate
}

pb_refresh_runtime_rules() {
# >>> podway:runtime-rules-refresh — base-image.test.ts extracts this block verbatim and
# runs it against temp paths, so the three behaviours below are covered by a real test
# rather than a source grep. Keep the sentinels and the ${VAR:-default} indirection.
RULES_SRC="${RULES_SRC:-/opt/podway/runtime-rules.md}"
CLAUDE_MD="${CLAUDE_MD:-/home/dev/.claude/CLAUDE.md}"
RULES_MARKER="${RULES_MARKER:-$(dirname "$CLAUDE_MD")/.podway-runtime-hash}"
RULES_OWNER="${RULES_OWNER:-dev:dev}"
if [ "${PODWAY_RELENTLESS:-on}" = off ] && [ -f "$RULES_SRC" ]; then
  _rs="$(mktemp)"; sed '/<!-- podway:relentless -->/,/<!-- \/podway:relentless -->/d' "$RULES_SRC" > "$_rs"; RULES_SRC="$_rs"
fi
if [ -f "$RULES_SRC" ]; then
  RULES_DIR="$(dirname "$CLAUDE_MD")"
  mkdir -p "$RULES_DIR"
  NEW_HASH="$(sha256sum "$RULES_SRC" | awk '{print $1}')"
  if [ ! -f "$CLAUDE_MD" ]; then
    cp "$RULES_SRC" "$CLAUDE_MD"
    printf '%s' "$NEW_HASH" > "$RULES_MARKER"
  else
    CUR_HASH="$(sha256sum "$CLAUDE_MD" | awk '{print $1}')"
    PREV_HASH="$(cat "$RULES_MARKER" 2>/dev/null || true)"
    if [ "$CUR_HASH" = "$NEW_HASH" ]; then
      printf '%s' "$NEW_HASH" > "$RULES_MARKER"          # already current — (re)assert marker
    elif [ -n "$PREV_HASH" ] && [ "$CUR_HASH" = "$PREV_HASH" ]; then
      cp "$RULES_SRC" "$CLAUDE_MD"                        # untouched since we wrote it → refresh
      printf '%s' "$NEW_HASH" > "$RULES_MARKER"
    else
      cp "$RULES_SRC" "$RULES_DIR/podway-runtime.md"      # user-edited → never clobber
    fi
  fi
  chown "$RULES_OWNER" "$CLAUDE_MD" "$RULES_MARKER" "$RULES_DIR/podway-runtime.md" 2>/dev/null || true
fi
# <<< podway:runtime-rules-refresh
}

# Permission preset + the relentless Stop hook → ~/.claude/settings.json (podway-managed slice only).
# Claude Code's file watcher applies hooks/permissions to a LIVE session with no restart.
pb_refresh_settings() {
# >>> podway:settings-refresh — base-image.test.ts extracts this block verbatim and runs
# it against temp paths, so the behaviours (create / migrate-stale / preserve-user-edit /
# propagate) are covered by a real test. Keep the sentinels and the ${VAR:-default} form.
SETTINGS_SPEC="${SETTINGS_SPEC:-${SPEC:-/etc/podway/pod-spec.json}}"
SETTINGS_JSON="${SETTINGS_JSON:-/home/dev/.claude/settings.json}"
SETTINGS_MARKER="${SETTINGS_MARKER:-$(dirname "$SETTINGS_JSON")/.podway-settings-hash}"
SETTINGS_OWNER="${SETTINGS_OWNER:-dev:dev}"
if [ -f "$SETTINGS_SPEC" ]; then
  python3 - "$SETTINGS_SPEC" "$SETTINGS_JSON" "$SETTINGS_MARKER" <<'PY' || true
import json, hashlib, os, sys

# Refresh the podway-MANAGED permission fields in ~/.claude/settings.json from the pod's
# preset, every boot — so a preset change (a new deny, a removed prompt) reaches EXISTING
# pods instead of being frozen by a seed-once write. Never clobbers a user's own edits,
# and always preserves keys podway doesn't manage (e.g. app toggles).
SPEC, SETTINGS, MARKER = sys.argv[1], sys.argv[2], sys.argv[3]

try:
    rules = json.load(open(SPEC)).get("permissions", {}).get("rules", {})
except Exception:
    sys.exit(0)

# The MANAGED slice: mode + the three permission lists. Everything else in settings.json
# is left untouched.
MANAGED_ALLOW = list(rules.get("allow", []))
desired = {
    "defaultMode": rules.get("defaultMode", "acceptEdits"),
    "allow": MANAGED_ALLOW,
    "deny": list(rules.get("deny", [])),
    "ask": list(rules.get("ask", [])),
}

def managed_of(d):
    p = d.get("permissions", {})
    return {
        "defaultMode": d.get("defaultMode", "acceptEdits"),
        "allow": list(p.get("allow", [])),
        "deny": list(p.get("deny", [])),
        "ask": list(p.get("ask", [])),
    }

def h(obj):
    return hashlib.sha256(json.dumps(obj, sort_keys=True).encode()).hexdigest()

def apply(cur):
    # Merge the managed slice INTO cur, preserving every other key.
    cur["defaultMode"] = desired["defaultMode"]
    p = cur.setdefault("permissions", {})
    p["allow"], p["deny"], p["ask"] = desired["allow"], desired["deny"], desired["ask"]
    return cur

new_hash = h(desired)
os.makedirs(os.path.dirname(SETTINGS) or ".", exist_ok=True)

if not os.path.exists(SETTINGS):
    json.dump(apply({}), open(SETTINGS, "w"), indent=2)
    open(MARKER, "w").write(new_hash)
    sys.exit(0)

cur = json.load(open(SETTINGS))
cur_managed = managed_of(cur)
cur_hash = h(cur_managed)
prev_hash = ""
try:
    prev_hash = open(MARKER).read().strip()
except Exception:
    pass

# Is the CURRENT settings a podway-managed shape rather than a user's own? The allow list
# is podway's signature (Read/Edit/Bash(*)); if it matches, the managed fields are ours to
# refresh even without a marker (migrates pods seeded before this refresh existed).
looks_podway = cur_managed["allow"] == MANAGED_ALLOW

if cur_hash == new_hash:
    open(MARKER, "w").write(new_hash)                       # already current → assert marker
elif (prev_hash and cur_hash == prev_hash) or (not prev_hash and looks_podway):
    json.dump(apply(cur), open(SETTINGS, "w"), indent=2)    # untouched by user → refresh, keep other keys
    open(MARKER, "w").write(new_hash)
else:
    # User-customized the managed fields → never clobber. Record a baseline so future
    # podway changes can be offered without a re-migration guess.
    open(MARKER, "w").write(cur_hash)

# Auto-compact is NON-NEGOTIABLE on a 24/7 pod. A session that cannot compact dies at the context
# limit and the owner (not on the machine) is left at an unclearable error — makore.app dev, on a
# screenshot-heavy session with auto-compact turned off, 2026-09-10. Force it ON every boot,
# INDEPENDENT of the permission-slice ownership logic above (so even a user who customized
# permissions can't run without it), preserving every other key. Re-read in case the block above
# rewrote the file.
try:
    final = json.load(open(SETTINGS)) if os.path.exists(SETTINGS) else {}
    if not isinstance(final, dict): final = {}
except Exception:
    final = {}
if final.get("autoCompactEnabled") is not True:
    final["autoCompactEnabled"] = True
    json.dump(final, open(SETTINGS, "w"), indent=2)
PY
  chown "$SETTINGS_OWNER" "$SETTINGS_JSON" "$SETTINGS_MARKER" 2>/dev/null || true
fi

# ---- Stop hook: the enforcement half of the `relentless` rule ----------------------------
# >>> podway:stop-hook - base-image.test.ts extracts and runs this python
STOP_HOOK="${STOP_HOOK:-/opt/podway/hooks/relentless-stop.py}"
if [ -f "$STOP_HOOK" ]; then
  python3 - "$SETTINGS_JSON" "$STOP_HOOK" <<'PY' || true
import json, os, sys
SETTINGS, HOOK = sys.argv[1], sys.argv[2]
try:
    cur = json.load(open(SETTINGS)) if os.path.exists(SETTINGS) else {}
except Exception:
    sys.exit(0)                      # unreadable settings: never make it worse
entry = {"hooks": [{"type": "command", "command": HOOK}]}
hooks = cur.setdefault("hooks", {})
stop = hooks.get("Stop") or []
# Drop OUR OWN dead entry first. Pods registered before the podbay->podway rename still carry
# /opt/podbay/hooks/relentless-stop.py, and that directory does not exist any more — so claude
# printed "not found" into the owner's session on EVERY turn. The old check only asked whether the
# NEW path was present, so it appended and left the corpse firing forever (both were registered on
# test:1, 2026-09-05). Matching on /opt/podbay/hooks/ is deliberately narrow: it is a path we wrote
# and that cannot resolve, so this never removes a hook the owner added themselves.
DEAD = "/opt/podbay/hooks/"
pruned = [g for g in stop if DEAD not in json.dumps(g)]
dropped = len(stop) - len(pruned)
if any(HOOK in json.dumps(g) for g in pruned):
    if dropped:                      # nothing to add, but there WAS a corpse to bury
        hooks["Stop"] = pruned
        os.makedirs(os.path.dirname(SETTINGS) or ".", exist_ok=True)
        json.dump(cur, open(SETTINGS, "w"), indent=2)
        print(f"init: removed {dropped} dead relentless Stop hook(s)")
    sys.exit(0)                      # already registered -> nothing further to do
stop = pruned
hooks["Stop"] = stop + [entry]       # append: do not drop the user's own Stop hooks
os.makedirs(os.path.dirname(SETTINGS) or ".", exist_ok=True)
json.dump(cur, open(SETTINGS, "w"), indent=2)
print("init: registered the relentless Stop hook")
PY
  chown "$SETTINGS_OWNER" "$SETTINGS_JSON" 2>/dev/null || true
fi
# <<< podway:stop-hook

# ---- SessionStart hook: keep the relentless posture across compaction/resume -------------------
# >>> podway:sessionstart-hook
# The Stop hook enforces relentless at the moment of stopping. But a long session that COMPACTS or
# RESUMES loses the skill's instructions from live context — the "invoke the skill at start" line
# survives only as summary text — and the agent silently reverts to "answer then stop" (observed
# live 2026-09-07). This hook re-injects the relentless core on every start/resume/compact, gated
# on the same `hold` flag, so the posture cannot be dropped by a compaction again.
SESSIONSTART_HOOK="${SESSIONSTART_HOOK:-/opt/podway/hooks/relentless-sessionstart.py}"
if [ -f "$SESSIONSTART_HOOK" ]; then
  python3 - "$SETTINGS_JSON" "$SESSIONSTART_HOOK" <<'PY2' || true
import json, os, sys
SETTINGS, HOOK = sys.argv[1], sys.argv[2]
try:
    cur = json.load(open(SETTINGS)) if os.path.exists(SETTINGS) else {}
except Exception:
    sys.exit(0)
entry = {"hooks": [{"type": "command", "command": HOOK}]}
hooks = cur.setdefault("hooks", {})
ss = hooks.get("SessionStart") or []
DEAD = "/opt/podbay/hooks/"       # same rename-corpse guard as the Stop hook
pruned = [g for g in ss if DEAD not in json.dumps(g)]
dropped = len(ss) - len(pruned)
if any(HOOK in json.dumps(g) for g in pruned):
    if dropped:
        hooks["SessionStart"] = pruned
        os.makedirs(os.path.dirname(SETTINGS) or ".", exist_ok=True)
        json.dump(cur, open(SETTINGS, "w"), indent=2)
        print(f"init: removed {dropped} dead SessionStart hook(s)")
    sys.exit(0)
hooks["SessionStart"] = pruned + [entry]   # append: never drop the user's own hooks
os.makedirs(os.path.dirname(SETTINGS) or ".", exist_ok=True)
json.dump(cur, open(SETTINGS, "w"), indent=2)
print("init: registered the relentless SessionStart hook")
PY2
  chown "$SETTINGS_OWNER" "$SETTINGS_JSON" 2>/dev/null || true
fi
# <<< podway:sessionstart-hook

# ---- Inbox watch: wake an IDLE Claude without typing (asyncRewake) ---------------------------------
# >>> podway:inbox-watch-hook
# Wake redesign step 2 (2026-11-12): typing wakes into the TUI kept failing. This background hook (Claude
# Code `asyncRewake`) watches the inbox / chat posts and wakes Claude with one line when something new
# arrives, even while idle. Registered on Stop (re-arms after every turn) and SessionStart (after a restart).
WATCH_HOOK="${WATCH_HOOK:-/opt/podway/hooks/inbox-watch.py}"
if [ -f "$WATCH_HOOK" ]; then
  python3 - "$SETTINGS_JSON" "$WATCH_HOOK" <<'PY3' || true
import json, os, sys
SETTINGS, HOOK = sys.argv[1], sys.argv[2]
try:
    cur = json.load(open(SETTINGS)) if os.path.exists(SETTINGS) else {}
except Exception:
    sys.exit(0)
hooks = cur.setdefault("hooks", {})
changed = False
for event in ("Stop", "SessionStart"):
    groups = hooks.get(event) or []
    if any(HOOK in json.dumps(g) for g in groups):
        continue
    groups.append({"hooks": [{"type": "command", "command": HOOK, "asyncRewake": True, "timeout": 3600}]})
    hooks[event] = groups     # append: never drop the user's own hooks
    changed = True
if changed:
    os.makedirs(os.path.dirname(SETTINGS) or ".", exist_ok=True)
    json.dump(cur, open(SETTINGS, "w"), indent=2)
    print("init: registered the inbox watch hook")
PY3
  chown "$SETTINGS_OWNER" "$SETTINGS_JSON" 2>/dev/null || true
fi
# <<< podway:inbox-watch-hook

# ---- Bash guard: steer `rm -r` / `pkill -f` habits to podway rm / kill (PreToolUse) ----------------
# >>> podway:bash-guard-hook
# Owner, 2026-11-12: a rule line alone does not beat a habit. This PreToolUse hook denies only recursive
# `rm` under $HOME and `pkill -f` / `killall`, with a one-line reason naming the podway command; it fails
# open on an older bundle whose `podway` lacks rm/kill.
GUARD_HOOK="${GUARD_HOOK:-/opt/podway/hooks/bash-guard.py}"
if [ -f "$GUARD_HOOK" ]; then
  python3 - "$SETTINGS_JSON" "$GUARD_HOOK" <<'PY4' || true
import json, os, sys
SETTINGS, HOOK = sys.argv[1], sys.argv[2]
try:
    cur = json.load(open(SETTINGS)) if os.path.exists(SETTINGS) else {}
except Exception:
    sys.exit(0)
hooks = cur.setdefault("hooks", {})
groups = hooks.get("PreToolUse") or []
if not any(HOOK in json.dumps(g) for g in groups):
    groups.append({"matcher": "Bash", "hooks": [{"type": "command", "command": HOOK}]})
    hooks["PreToolUse"] = groups     # append: never drop the user's own hooks
    os.makedirs(os.path.dirname(SETTINGS) or ".", exist_ok=True)
    json.dump(cur, open(SETTINGS, "w"), indent=2)
    print("init: registered the bash guard hook")
PY4
  chown "$SETTINGS_OWNER" "$SETTINGS_JSON" 2>/dev/null || true
fi
# <<< podway:bash-guard-hook

# ---- Secret-ask catch: a key asked for in chat becomes a Secrets-tab request (Stop) ---------------
# >>> podway:secret-ask-hook
# Owner, 2026-11-24: agents name a key + the Secrets link without `podway secrets request`, so the tab
# has no input. This Stop hook records the request for them. Codex gets the same script as `notify`.
ASK_HOOK="${ASK_HOOK:-/opt/podway/hooks/secret-ask.py}"
if [ -f "$ASK_HOOK" ]; then
  python3 - "$SETTINGS_JSON" "$ASK_HOOK" <<'PY5' || true
import json, os, sys
SETTINGS, HOOK = sys.argv[1], sys.argv[2]
try:
    cur = json.load(open(SETTINGS)) if os.path.exists(SETTINGS) else {}
except Exception:
    sys.exit(0)
hooks = cur.setdefault("hooks", {})
groups = hooks.get("Stop") or []
if not any(HOOK in json.dumps(g) for g in groups):
    groups.append({"hooks": [{"type": "command", "command": HOOK}]})
    hooks["Stop"] = groups     # append: never drop the user's own hooks
    os.makedirs(os.path.dirname(SETTINGS) or ".", exist_ok=True)
    json.dump(cur, open(SETTINGS, "w"), indent=2)
    print("init: registered the secret-ask hook")
PY5
  chown "$SETTINGS_OWNER" "$SETTINGS_JSON" 2>/dev/null || true
fi
# <<< podway:secret-ask-hook

# ---- Loose-ends check: a DURABLE schedule, registered once per pod ------------------------------
# >>> podway:loose-ends
# The stranded-work check is NOT a scheduled job any more (owner decision, 2026-09-06). It now runs
# from the Stop hook off a cached result, so it costs nothing on a quiet pod.
#
# It used to be `podway schedule add --name loose-ends --at 09:15`. That was wrong twice over:
#   1. It woke the agent — a BILLED turn — every single day whether or not anything was stranded.
#   2. Its instructions said "stay silent" when nothing was found and never mentioned
#      `podway schedule done`, so a CLEAN run never closed and the dead-man alarm fired daily. The
#      makore.app pod reported this and could not even discover what the job was for, because
#      `podway schedule list` does not print a job's instructions.
#
# So: actively REMOVE the job from any pod that still carries it. This must keep running for a good
# while — a pod only refreshes occasionally, and until it does it keeps alarming every morning.
if command -v podway >/dev/null 2>&1; then
  OWNER="${SETTINGS_OWNER%%:*}"
  # `schedule list` prints: <state> <id> <name> <when…>; match the NAME column exactly.
  STALE_IDS="$(su - "$OWNER" -c "podway schedule list 2>/dev/null" | awk '$3=="loose-ends"{print $2}')"
  for jid in $STALE_IDS; do
    su - "$OWNER" -c "podway schedule remove '$jid'" >/dev/null 2>&1 \
      && echo "init: removed the retired loose-ends schedule ($jid)"
  done
fi
# <<< podway:loose-ends
# <<< podway:settings-refresh
}

# Codex rule literacy → ~/.codex/AGENTS.md (codex-pods only; block-replace, non-destructive).
pb_refresh_codex_agents() {
# >>> podway:codex-agents-rules — base-image.test.ts extracts this python and runs it
# against PODWAY_CODEX_* overrides, so the assembly/replacement is covered by a test.
python3 - <<'PY' || true
import os, re, glob, json, tempfile
agent = os.environ.get("PODWAY_AGENT")
if agent is None:
    try:
        spec = os.environ.get("PODWAY_SPEC", "/etc/podway/pod-spec.json")
        a = json.load(open(spec)).get("agents") or []
        # ANY declared agent, not agents[0]. A claude-PRIMARY pod that also declares
        # codex still needs ~/.codex/AGENTS.md — without it codex runs with none of
        # the podway runtime rules, INCLUDING confirm-before-outbound. That is every
        # `agents: [claude-code, codex]` pod we ship (found 2026-07-29).
        agent = "codex" if "codex" in a else (a[0] if a else "")
    except Exception:
        agent = ""
if agent != "codex":
    raise SystemExit(0)                              # claude-only pods: nothing to do
dst = os.environ.get("PODWAY_CODEX_AGENTS", "/home/dev/.codex/AGENTS.md")
runtime = os.environ.get("PODWAY_RUNTIME_RULES", "/opt/podway/runtime-rules.md")
rulesdir = os.environ.get("PODWAY_ENV_RULES_DIR", "/etc/podway/claude/rules")
BEGIN = "<!-- BEGIN:podway-runtime (authored by Podway - do not edit; regenerated each boot) -->"
END = "<!-- END:podway-runtime -->"
# Matched as a regex (not a literal) so the marker text can carry an attribution note without
# the splice missing it. The pre-rename podbay spelling is gone: every codex pod on the fleet
# was verified carrying BEGIN:podway-runtime before this read-both was removed (2026-09-04).
MARK_BEGIN = re.compile(r"<!-- BEGIN:podway-runtime\b[^>]*-->")
MARK_END = re.compile(r"<!-- END:podway-runtime -->")
parts = []
if os.path.exists(runtime):
    txt = open(runtime, encoding="utf-8", errors="replace").read()
    if os.environ.get("PODWAY_RELENTLESS") == "off":   # hold switch OFF → no relentless section
        txt = re.sub(r"<!-- podway:relentless -->.*?<!-- /podway:relentless -->\n?", "", txt, flags=re.S)
    parts.append(txt.rstrip())
for rf in sorted(glob.glob(os.path.join(rulesdir, "*.md"))):
    body = open(rf, encoding="utf-8", errors="replace").read().rstrip()
    parts.append("<!-- source: .claude/rules/%s -->\n%s" % (os.path.basename(rf), body))
if not parts:
    raise SystemExit(0)                              # no rules to publish yet (pre-spec)
block = BEGIN + "\n\n" + "\n\n".join(parts) + "\n\n" + END
existing = ""
if os.path.exists(dst):
    try:
        existing = open(dst, encoding="utf-8", errors="replace").read()
    except Exception:
        raise SystemExit(0)                          # unreadable: leave it alone
mb = MARK_BEGIN.search(existing)
me = MARK_END.search(existing)
if mb and me and me.start() > mb.start():
    new = existing[:mb.start()] + block + existing[me.end():]
else:
    new = (existing.rstrip() + "\n\n" if existing.strip() else "") + block + "\n"
if new == existing:
    raise SystemExit(0)                              # already current
os.makedirs(os.path.dirname(dst), exist_ok=True)
fd, tmp = tempfile.mkstemp(dir=os.path.dirname(dst))
with os.fdopen(fd, "w") as f:
    f.write(new)
os.replace(tmp, dst)
print("init: assembled codex AGENTS.md (%d rule sources)" % len(parts))
PY
chown dev:dev /home/dev/.codex/AGENTS.md 2>/dev/null || true
# <<< podway:codex-agents-rules
# >>> podway:codex-exec-rules
# Codex execpolicy (owner, 2026-11-12): the same two habits as Claude's bash-guard hook, as `forbidden`
# prefix rules with the podway replacement as the justification. Our own file name; only when this pod's
# podway has the commands (an older bundle keeps no rule, i.e. fails open).
if [ -d /home/dev/.codex ] && grep -q 'cmd_rm()' /usr/local/bin/podway 2>/dev/null; then
  mkdir -p /home/dev/.codex/rules
  cat > /home/dev/.codex/rules/podway.rules.tmp <<'RULES'
# Managed by podway (regenerated on refresh). Steers two habits to the pod-aware commands.
prefix_rule(pattern=["rm", ["-r", "-R", "-rf", "-fr", "-Rf", "-rF", "--recursive"]], decision="forbidden", justification="Use `podway rm <paths>` instead: undoable with `podway undo` (kept 7 days). For /tmp scratch: `podway rm --force --permanent <path>`.")
prefix_rule(pattern=["pkill", ["-f", "--full"]], decision="forbidden", justification="Use `podway kill :PORT | PID | name` instead: it never matches your own shell and restarts supervised processes the right way.")
prefix_rule(pattern=["killall"], decision="forbidden", justification="Use `podway kill :PORT | PID | name` instead.")
RULES
  mv /home/dev/.codex/rules/podway.rules.tmp /home/dev/.codex/rules/podway.rules
  chown -R dev:dev /home/dev/.codex/rules 2>/dev/null || true
fi
# <<< podway:codex-exec-rules
}

# Codex skills: translate the env's Claude skills into ~/.codex/skills (codex-pods only).
pb_translate_codex_skills() {
# >>> podway:codex-skills-translate — base-image.test.ts extracts and runs this block
# against temp dirs via the CODEX_SKILLS_* overrides, so the copy is covered by a test.
CODEX_SKILLS_SPEC="${PODWAY_SPEC:-/etc/podway/pod-spec.json}"
CODEX_SKILLS_AGENT="${CODEX_SKILLS_AGENT:-$(python3 -c 'import json,sys; a=json.load(open(sys.argv[1])).get("agents") or []; print("codex" if "codex" in a else (a[0] if a else ""))' "$CODEX_SKILLS_SPEC" 2>/dev/null)}"
CODEX_SKILLS_SRC="${CODEX_SKILLS_SRC:-/etc/podway/claude/skills}"
CODEX_SKILLS_DEST="${CODEX_SKILLS_DEST:-/home/dev/.codex/skills}"
CODEX_SKILLS_OWNER="${CODEX_SKILLS_OWNER:-dev:dev}"
if [ "$CODEX_SKILLS_AGENT" = "codex" ] && [ -d "$CODEX_SKILLS_SRC" ]; then
  mkdir -p "$CODEX_SKILLS_DEST"
  n=0
  for d in "$CODEX_SKILLS_SRC"/*/; do
    [ -d "$d" ] || continue                       # no skills → glob stays literal
    name=$(basename "$d")
    [ "$name" = ".system" ] && continue           # never shadow codex's built-ins
    rm -rf "$CODEX_SKILLS_DEST/$name"
    cp -r "$d" "$CODEX_SKILLS_DEST/$name" && n=$((n+1))
  done
  chown -R "$CODEX_SKILLS_OWNER" "$CODEX_SKILLS_DEST" 2>/dev/null || true
  echo "podway: translated $n env skills -> $CODEX_SKILLS_DEST (codex)"
fi
# <<< podway:codex-skills-translate
}

# Env rules → ~/work/CLAUDE.md (PROJECT-root; the /compact-refreshable layer). Non-BYO only.
pb_refresh_work_rules() {
WORK="${WORK:-/home/dev/work}"
GH_REPO="${GH_REPO:-$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1])).get("githubRepo") or "")' "${SPEC:-/etc/podway/pod-spec.json}" 2>/dev/null || true)}"
# >>> podway:work-rules-refresh — base-image.test.ts extracts this block verbatim and
# exercises fresh-seed / refresh-on-change / never-clobber-user-edits with overridden paths.
if [ -z "$GH_REPO" ] && ls "$WORK/.claude/rules/"*.md >/dev/null 2>&1; then
  WORK_RULES_MARKER="$WORK/.claude/.podway-rules-hash"
  ASSEMBLED="$(mktemp)"
  {
    echo "# Project rules (assembled by podway from .claude/rules — always in effect)"
    echo
    for r in "$WORK/.claude/rules/"*.md; do
      echo "<!-- source: .claude/rules/$(basename "$r") -->"
      cat "$r"
      echo
    done
  } > "$ASSEMBLED"
  NEW_WORK_HASH="$(sha256sum "$ASSEMBLED" | cut -d' ' -f1)"
  if [ ! -f "$WORK/CLAUDE.md" ]; then
    cp "$ASSEMBLED" "$WORK/CLAUDE.md"
    printf '%s' "$NEW_WORK_HASH" > "$WORK_RULES_MARKER"
  else
    CUR_WORK_HASH="$(sha256sum "$WORK/CLAUDE.md" 2>/dev/null | cut -d' ' -f1)"
    PREV_WORK_HASH="$(cat "$WORK_RULES_MARKER" 2>/dev/null || true)"
    if [ "$CUR_WORK_HASH" = "$PREV_WORK_HASH" ] && [ "$CUR_WORK_HASH" != "$NEW_WORK_HASH" ]; then
      cp "$ASSEMBLED" "$WORK/CLAUDE.md"                 # untouched since we wrote it → refresh
      printf '%s' "$NEW_WORK_HASH" > "$WORK_RULES_MARKER"
    elif [ -z "$PREV_WORK_HASH" ]; then
      : # pre-marker pod with an existing CLAUDE.md: can't tell ours from theirs — never clobber
    fi
  fi
  rm -f "$ASSEMBLED"
  chown dev:dev "$WORK/CLAUDE.md" "$WORK_RULES_MARKER" 2>/dev/null || true
fi
# <<< podway:work-rules-refresh
}

# Claude skills: SURGICALLY refresh ~/.claude/skills (or ~/work/.claude/skills for BYO) from the
# freshly-delivered layer — WITHOUT the seed-once full-.claude copy (which would clobber user edits
# to other ~/.claude files). Skills are read on-demand by the Skill tool, so a running session picks
# up an added/edited skill live. This is the every-refresh analog of the seed-time .claude copy.
pb_refresh_claude_skills() {
  local src="${CLAUDE_SKILLS_SRC:-/etc/podway/claude/skills}"
  [ -d "$src" ] || return 0
  local gh dest
  gh="${GH_REPO:-$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1])).get("githubRepo") or "")' "${SPEC:-/etc/podway/pod-spec.json}" 2>/dev/null || true)}"
  if [ -n "$gh" ]; then dest="/home/dev/.claude/skills"; else dest="${WORK:-/home/dev/work}/.claude/skills"; fi
  dest="${CLAUDE_SKILLS_DEST:-$dest}"
  mkdir -p "$dest"
  # Mirror the delivered skills into place. Per-skill replace so a renamed/removed file inside a
  # skill is reflected, without touching non-skill files in the parent .claude dir.
  local n=0 d name
  for d in "$src"/*/; do
    [ -d "$d" ] || continue
    name="$(basename "$d")"
    rm -rf "${dest:?}/$name"
    cp -r "$d" "$dest/$name" && n=$((n + 1))
  done
  chown -R dev:dev "$dest" 2>/dev/null || true
  echo "podway: refreshed $n claude skills -> $dest"
}

# Weekly app upkeep as an EXEC job on every APP pod (~/work/app.manifest + bin/app-admin.sh). The pod-agent
# runs exec jobs itself, so it runs whether or not an agent is signed in, and alerts only on failure. It
# used to be the first step of the "Weekly app report" CHAT job, which only fires with a signed-in agent:
# app pods without one never pruned images, trimmed snapshots or vacuumed Postgres (2026-11-30). New pods
# get both jobs from app-admin.sh at deploy; this brings pods launched before that (their app-admin.sh is a
# copy from launch) to the same state on the next boot / bundle switch. Idempotent: adds "App upkeep" only
# when no job has its id or name, and drops the upkeep step from an untouched old report job only.
# Runs at boot BEFORE the scheduler starts (init.sh), so nothing else is writing the jobs file.
pb_ensure_app_upkeep() {
  local work="${UPKEEP_WORK:-/home/dev/work}" jobs="${UPKEEP_JOBS:-/home/dev/.podway/ops-jobs.json}"
  [ -f "$work/app.manifest" ] && [ -f "$work/bin/app-admin.sh" ] || return 0
  command -v jq >/dev/null 2>&1 || return 0
  # A pre-migration pod still keeps its jobs in ~/work/.podway: creating the new file here would stop the
  # pod-agent's migration from moving them (it moves only when the new file is absent). Next boot, then.
  [ -f "$jobs" ] || [ ! -f "$work/.podway/ops-jobs.json" ] || return 0
  mkdir -p "$(dirname "$jobs")"
  [ -s "$jobs" ] || echo '{"jobs":[]}' > "$jobs"
  local tmp; tmp="$(mktemp)" || return 0
  if jq --arg old 'Run: APP_ADMIN_DIR=~/work ~/work/bin/app-admin.sh upkeep, then ~/work/bin/app-admin.sh report.' \
        --arg new 'Run: APP_ADMIN_DIR=~/work ~/work/bin/app-admin.sh report.' '
      .jobs |= map(if .name == "Weekly app report" and ((.instructions // "") | contains($old))
                   then .instructions |= (split($old) | join($new)) else . end)
      | if (.jobs | any(.id == "app-upkeep" or .name == "App upkeep")) then . else
          .jobs += [{id: "app-upkeep", name: "App upkeep", mode: "routine", kind: "exec",
                     schedule: {times: ["04:00"], days: [1]}, enabled: true,
                     exec: "APP_ADMIN_DIR=~/work ~/work/bin/app-admin.sh upkeep"}] end' "$jobs" > "$tmp" 2>/dev/null \
     && ! cmp -s "$tmp" "$jobs"; then
    cat "$tmp" > "$jobs" && echo "podway: app upkeep is a weekly script job (runs without the agent)"
  fi
  rm -f "$tmp"
  chown "${UPKEEP_OWNER:-dev}:${UPKEEP_OWNER:-dev}" "$(dirname "$jobs")" "$jobs" 2>/dev/null || true
}

# Drop the image's prebuilt node_modules of every env template this pod does NOT use (boot, init.sh).
# The image carries all four Next templates' node_modules (~2.3 GB of a 9.6 GB root disk), but a pod
# only ever bind-mounts its OWN: envName is fixed at create and survives recreates, and nothing else
# reads another template's node_modules. Keeps the pod's own; a byo-project/app pod keeps none.
# Template SOURCE trees stay. Runs every boot because an image update restores the root disk; a second
# run frees 0. An empty or malformed envName deletes nothing. Only touches $TPL_ROOT, never /home.
pb_trim_env_templates() {
  local root="${TPL_ROOT:-/opt/env-templates}" keep="${1-}" d n freed=0
  if ! [[ "$keep" =~ ^[a-z0-9][a-z0-9-]*$ ]]; then
    echo "podway: env-template trim skipped (envName '$keep' unknown)"; return 0
  fi
  for d in "$root"/*/node_modules; do
    [ -d "$d" ] && [ ! -L "$d" ] && [ "$d" != "$root/$keep/node_modules" ] || continue
    n=$(du -sxB1 "$d" 2>/dev/null | cut -f1)
    rm -rf --one-file-system "$d" && freed=$((freed + ${n:-0}))
  done
  echo "podway: env-template trim kept '$keep', freed $freed bytes"
}
