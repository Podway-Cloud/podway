#!/bin/bash
# Caps for this pod's Headscale. Setup schedules it every 5 minutes (podway schedule "Headscale caps");
# run it by hand too. Exit 1 = it had to act (the scheduler then tells the agent).
#  - at most MAX_NODES devices and MAX_USERS users (~/work/.env): the newest beyond the cap are removed;
#  - no exit node: an approved 0.0.0.0/0 or ::/0 route is withdrawn (the policy already lets no
#    traffic reach the internet; this keeps the approval list honest too).
set -euo pipefail
cd "$(dirname "$0")"
MAX_NODES="$(sed -n 's/^MAX_NODES=//p' .env)"; MAX_USERS="$(sed -n 's/^MAX_USERS=//p' .env)"
# </dev/null: exec would otherwise eat the rest of the action list below from stdin.
hs() { docker compose -p headscale exec -T headscale headscale "$@" </dev/null; }
# Headscale not running (stopped, being set up, restored): nothing to enforce, and its output is not JSON.
if [ -z "$(docker compose -p headscale ps --status running -q headscale 2>/dev/null </dev/null)" ]; then
  echo "headscale is not running; nothing to check"; exit 0
fi
# One action per line: "node <id>" | "user <id>" | "routes <id> <comma-list or empty>"
actions="$(python3 -c '
import json, sys
def load(s):
    try: return json.loads(s or "null") or []
    except ValueError: sys.exit("headscale answered with something that is not JSON: " + (s or "")[:200])
nodes = load(sys.argv[1]); users = load(sys.argv[2])
max_n, max_u = int(sys.argv[3] or 20), int(sys.argv[4] or 5)
users.sort(key=lambda u: int(u["id"])); nodes.sort(key=lambda n: int(n["id"]))
drop_users = {u["id"] for u in users[max_u:]}
keep = [n for n in nodes if n["user"]["id"] not in drop_users]
for n in [n for n in nodes if n["user"]["id"] in drop_users] + keep[max_n:]:
    print("node", n["id"])
for n in keep[:max_n]:
    ok = [r for r in (n.get("approved_routes") or []) if r not in ("0.0.0.0/0", "::/0")]
    if ok != (n.get("approved_routes") or []):
        print("routes", n["id"], ",".join(ok))
for u in drop_users:
    print("user", u)
' "$(hs nodes list -o json)" "$(hs users list -o json)" "$MAX_NODES" "$MAX_USERS")"
[ -z "$actions" ] && exit 0
while read -r what id arg; do
  case "$what" in
    node) hs nodes delete -i "$id" --force >/dev/null && echo "headscale caps: removed device $id (over MAX_NODES=$MAX_NODES or its user is over MAX_USERS=$MAX_USERS)" ;;
    user) hs users destroy -i "$id" --force >/dev/null && echo "headscale caps: removed user $id (over MAX_USERS=$MAX_USERS)" ;;
    routes) hs nodes approve-routes -i "$id" -r "$arg" >/dev/null && echo "headscale caps: withdrew the exit-node route of device $id (exit nodes are off on Podway)" ;;
  esac
done <<< "$actions"
exit 1
