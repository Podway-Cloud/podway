#!/usr/bin/env bash
# Post-deploy smoke check for the web app — exercises the critical prod paths
# that unit/e2e can't (real host/DNS canonicalization, cookie-domain + origin
# config on the live better-auth endpoint). Fails loudly so a bad deploy is
# caught immediately.
#
#   ./scripts/smoke-web.sh                       # against https://podway.io
#   ./scripts/smoke-web.sh https://podway.io  # explicit base
#
# These are the regressions this guards, in order of how they've actually bitten:
#  1. www.<apex> must 308→apex with NO leaked internal port  (INVALID_ORIGIN bug)
#  2. /signin must render
#  3. the social sign-in endpoint must pass the origin check, never INVALID_ORIGIN (and write no OAuth state)
#  4. gated pages must redirect anonymous users to /signin
set -uo pipefail

BASE="${1:-https://podway.io}"
APEX_HOST="${BASE#https://}"
APEX_HOST="${APEX_HOST#http://}"
APEX_HOST="${APEX_HOST%%/*}"
WWW="https://www.${APEX_HOST}"

fail=0
pass() { printf '  ✓ %s\n' "$1"; }
bad()  { printf '  ✗ %s\n' "$1"; fail=1; }

echo "smoke: $BASE"

# 1. www → apex canonicalization, exact Location (guards the port-leak too).
loc=$(curl -sI "$WWW/signin" | tr -d '\r' | awk 'tolower($1)=="location:"{print $2}')
if [ "$loc" = "$BASE/signin" ]; then pass "www/signin → $loc"
else bad "www/signin should 308 → $BASE/signin, got '${loc:-<none>}'"; fi

# 2. /signin renders on the canonical host.
code=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/signin")
[ "$code" = 200 ] && pass "/signin = 200" || bad "/signin = $code (want 200)"

# 3. The social sign-in endpoint passes better-auth's origin check (never INVALID_ORIGIN) and accepts our
#    canonical callback — WITHOUT starting a real OAuth flow. A real start writes a `verification` (OAuth
#    state) row that the smoke never finishes, so every deploy used to log a fake "abandoned login"
#    (2026-11-05: 6 rows = 6 releases). An untrusted errorCallbackURL makes the origin-check middleware
#    refuse AFTER the origin + callbackURL pass and BEFORE any state is stored. better-auth checks Origin only
#    when the request carries cookies (as a browser's does), so a dummy cookie makes the origin check run:
#    verified on prod 2026-11-07 — Origin evil.example → INVALID_ORIGIN, podway.io → this code, 0 rows written.
#    ponytail: this no longer proves the GitHub client id is set; a missing one fails the first real sign-in.
body=$(curl -s -X POST "$BASE/api/auth/sign-in/social" \
  -H 'Content-Type: application/json' -H "Origin: $BASE" -H 'Cookie: smoke=1' \
  -d '{"provider":"github","callbackURL":"/dashboard","errorCallbackURL":"https://smoke.invalid/"}')
if printf '%s' "$body" | grep -qi 'INVALID_ORIGIN'; then
  bad "social sign-in returned INVALID_ORIGIN"
elif printf '%s' "$body" | grep -q 'INVALID_ERROR_CALLBACK_URL'; then
  pass "social sign-in passes the origin + callback check (no OAuth state written)"
elif printf '%s' "$body" | grep -q 'MISSING_RESPONSE'; then
  # Turnstile is on (TURNSTILE_* set, 2026-12-20): the captcha check runs first and refuses a tokenless call,
  # so the origin check can't be reached from here. That refusal is the expected, healthy answer.
  pass "social sign-in refuses a call with no Turnstile token (bot check active; no OAuth state written)"
else
  bad "social sign-in gave an unexpected answer: $(printf '%s' "$body" | head -c 120)"
fi

# 4. Gated page redirects anonymous → /signin.
code=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/dashboard")
[ "$code" = 307 ] || [ "$code" = 302 ] && pass "/dashboard gates anon ($code)" \
  || bad "/dashboard = $code (want 302/307 to /signin)"

# 5. The gateway the app hands to BROWSERS actually answers.
#
# This is the check that was missing when the web terminal broke in prod on 2026-09-06: the app was
# still handing out `wss://gw.podbay.cloud`, whose TLS stopped working with the rename, so every
# terminal sat flipping "connecting"/"disconnected". e2e could never catch it — global-setup injects
# its OWN gateway URL, so the terminal passes there by construction no matter what prod is set to.
# The only place this class of bug is visible is against the REAL deployment, which is here.
gw=$(curl -s "$BASE/api/smoke/gateway-url" | sed -n 's/.*"gatewayUrl":"\([^"]*\)".*/\1/p')
if [ -z "$gw" ] || [ "$gw" = "auto" ]; then
  pass "gateway url is same-origin or unset (nothing to reach)"
else
  # ws(s):// → http(s):// for a plain reachability probe; a WS endpoint answers /healthz over HTTP.
  probe=$(printf '%s' "$gw" | sed 's|^wss://|https://|; s|^ws://|http://|')
  code=$(curl -s -o /dev/null -w '%{http_code}' -m 15 "$probe/healthz" || echo 000)
  [ "$code" = 200 ] && pass "gateway $gw answers (/healthz 200)" \
    || bad "gateway $gw is UNREACHABLE (/healthz = $code) — the web terminal will not connect"
fi

if [ "$fail" = 0 ]; then echo "smoke: PASS"; else echo "smoke: FAIL"; fi
exit "$fail"
