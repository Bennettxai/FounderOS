#!/usr/bin/env bash
# FounderOS one box: the container smoke (W15-21). The same recipe as
# production, run on this machine only: compose.yml plus compose.loopback.yml
# (the proxy on 127.0.0.1 with Caddy's local CA) plus a throwaway S3Mock as the
# bucket, a generated env file and a generated age key, then the probes of
# TestOneBoxLoopback over HTTPS. It is also the only run on Postgres 16 (the
# process-mode smoke runs on this Mac's Postgres 18).
#
# Run it on the box before the first user (docs/founderos/HOSTING.md, step 7),
# and after every image update. It needs Docker with compose v2.24 or later
# (for !override), curl, openssl, age and node. It leaves nothing behind
# unless FOS_SMOKE_KEEP=1: `docker compose down -v` removes its volumes.
#
# Usage: deploy/onebox/smoke.sh   (exit 0 when every probe passes)
# Ports: 127.0.0.1:${FOS_SMOKE_HTTPS_PORT:-9443} only.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
PORT="${FOS_SMOKE_HTTPS_PORT:-9443}"
ORIGIN="https://127.0.0.1:$PORT"
PROJECT="founderos-smoke"
# The smoke's bucket (any S3 API; Adobe's S3Mock takes any key pair).
BUCKET_IMAGE="adobe/s3mock:4.10.0@sha256:b3f846f27e029a14490bf1f3f480db6fae75563cf1d847c05290282c49a85221"

for t in docker curl openssl age age-keygen node; do
    command -v "$t" >/dev/null || { echo "smoke: $t is not installed" >&2; exit 2; }
done
docker compose version >/dev/null 2>&1 || { echo "smoke: docker compose v2 is not installed" >&2; exit 2; }

work=$(mktemp -d "${TMPDIR:-/tmp}/fos-smoke.XXXXXX")
chmod 700 "$work"
ENV_FILE="$work/onebox.env"
OVERRIDE="$work/compose.smoke.yml"
COMPOSE=(docker compose -p "$PROJECT" --env-file "$ENV_FILE" -f "$HERE/compose.yml" -f "$HERE/compose.loopback.yml" -f "$OVERRIDE")
cleanup() {
    if [ "${FOS_SMOKE_KEEP:-}" != "1" ]; then
        "${COMPOSE[@]}" down -v --remove-orphans >/dev/null 2>&1 || true
        rm -rf "$work"
    else
        echo "smoke: kept the stack and $work (the env file and age key are in it; delete them)"
    fi
}
trap cleanup EXIT

fail=0
pass() { echo "ok    $1"; }
bad() { echo "FAIL  $1: $2" >&2; fail=$((fail + 1)); }
hex() { openssl rand -hex "$1"; }

# ---- The env file (mode 600), the age key, the bucket ------------------------
pg=$(hex 24); mig=$(hex 24); bos=$(hex 24); fos=$(hex 24); s3key="smoke$(hex 6)"; s3secret=$(hex 20)
age-keygen -o "$work/age-identity.txt" 2>/dev/null
recipient=$(age-keygen -y "$work/age-identity.txt")
umask 077
cat >"$ENV_FILE" <<EOF
FOS_DOMAIN=127.0.0.1
FOS_TLS=internal
BASE_URL=$ORIGIN
APP_URL=$ORIGIN
FOUNDEROS_API_URL=$ORIGIN
FOS_WORKER_PUBLIC_URL=$ORIGIN
ALLOWED_ORIGINS=$ORIGIN
SECRET_KEY=$(hex 32)
TOKEN_ENCRYPTION_KEY=$(openssl rand -base64 32)
REDIS_KEY_HMAC_SECRET=$(hex 32)
INTERNAL_API_SECRET=$(hex 32)
WEBHOOK_SIGNING_SECRET=$(hex 16)
POSTGRES_PASSWORD=$pg
MIGRATE_DATABASE_URL=postgres://fos_migrator:$mig@postgres:5432/founderos?sslmode=disable
DATABASE_URL=postgres://bos_app:$bos@postgres:5432/founderos?sslmode=disable
FOS_DATABASE_URL=postgres://fos_app:$fos@postgres:5432/founderos?sslmode=disable
OPTIMAL_BOOTSTRAP_KEY=oe_$(hex 12)_$(hex 24)
OE_CONNECTOR_KEY=$(hex 32)
FOS_STORAGE=s3
FOS_S3_ENDPOINT=http://bucket:9090
FOS_S3_BUCKET=fos-media
FOS_S3_KEY=$s3key
FOS_S3_SECRET=$s3secret
FOS_S3_REGION=us-east-1
FOS_SIGNUP=invite
FOS_SIGN_IN=1
CONTAINER_MANAGER_ENABLED=false
ENABLE_LOCAL_MODELS=false
FOS_BACKUP_AGE_RECIPIENT=$recipient
EOF
umask 022
# The bucket for the smoke only: S3Mock on the app network, never published.
cat >"$OVERRIDE" <<EOF
services:
  api:
    env_file:
      - path: $ENV_FILE
        required: true
    depends_on:
      bucket:
        condition: service_started
  bucket:
    image: $BUCKET_IMAGE
    environment:
      COM_ADOBE_TESTING_S3MOCK_STORE_INITIAL_BUCKETS: fos-media
    networks: [app]
EOF

# The preflight, in its loopback mode (the bucket is plain http inside the
# compose network, which the loopback mode allows only for 127.0.0.1; so
# check a copy with the endpoint the box itself would use).
sed 's#^FOS_S3_ENDPOINT=.*#FOS_S3_ENDPOINT=https://bucket.example.test#' "$ENV_FILE" >"$work/preflight.env"
chmod 600 "$work/preflight.env"
if node "$ROOT/scripts/fos/onebox-preflight" --loopback "$work/preflight.env" >/dev/null; then pass preflight; else bad preflight "onebox-preflight refused the smoke's env file"; fi

# ---- Up -----------------------------------------------------------------------
echo "smoke: building and starting the stack (the first build takes several minutes)"
FOS_ENV_FILE="$ENV_FILE" FOS_SMOKE_HTTPS_PORT="$PORT" "${COMPOSE[@]}" up -d --build --wait --wait-timeout 900
"${COMPOSE[@]}" exec -T proxy cat /data/caddy/pki/authorities/local/root.crt >"$work/ca.crt"
C=(curl -sS --cacert "$work/ca.crt" --max-time 20 -H "Origin: $ORIGIN")

# ---- Probes (TestOneBoxLoopback's, over HTTPS through the proxy) ---------------
code() { "${C[@]}" -o /dev/null -w '%{http_code}' "$@"; }
[ "$(code "$ORIGIN/health")" = 200 ] && pass health_through_proxy || bad health_through_proxy "GET /health"

hdrs=$("${C[@]}" -D - -o "$work/index.html" -H 'Accept: text/html' "$ORIGIN/")
csp=$(printf '%s' "$hdrs" | tr -d '\r' | sed -n 's/^[Cc]ontent-[Ss]ecurity-[Pp]olicy: //p')
case "$csp" in *"script-src 'self' 'sha256-"*"frame-ancestors 'none'"*) pass web_index_has_csp ;; *) bad web_index_has_csp "CSP: $csp" ;; esac
hsts=$(printf '%s' "$hdrs" | tr -d '\r' | grep -ci '^strict-transport-security:' || true)
[ "$hsts" = 1 ] && pass single_hsts_header || bad single_hsts_header "$hsts HSTS headers"

pg_q() { "${COMPOSE[@]}" exec -T -u postgres postgres psql -XAtq -d founderos -c "$1"; }
ext=$(pg_q "SELECT string_agg(extname, ',' ORDER BY extname) FROM pg_extension WHERE extname IN ('vector','pg_trgm','pgcrypto')")
[ "$ext" = "pg_trgm,pgcrypto,vector" ] && pass extensions_present || bad extensions_present "$ext"
ver=$(pg_q "SHOW server_version_num")
[ "${ver:0:2}" = 16 ] && pass postgres_16 || bad postgres_16 "server_version_num $ver"

jar="$work/owner.jar"
csrf() { "${C[@]}" -c "$1" -b "$1" "$ORIGIN/api/v1/auth/csrf" | sed -n 's/.*"csrf_token":"\([^"]*\)".*/\1/p'; }
tok=$(csrf "$jar")
pw="Smoke-$(hex 12)"
signup=$("${C[@]}" -c "$jar" -b "$jar" -D "$work/signup.h" -o /dev/null -w '%{http_code}' -H 'Content-Type: application/json' -H "X-CSRF-Token: $tok" \
    -d "{\"email\":\"smoke-owner@example.test\",\"password\":\"$pw\",\"name\":\"Smoke Owner\"}" "$ORIGIN/api/v1/auth/sign-up/email")
case "$signup" in 200|201) ;; *) bad cookies_secure "first sign-up answered $signup" ;; esac
if grep -i '^set-cookie:' "$work/signup.h" | grep -vqi '; secure'; then bad cookies_secure "a cookie without Secure"; else pass cookies_secure; fi
sleep 1
jar2="$work/second.jar"; tok2=$(csrf "$jar2")
second=$("${C[@]}" -c "$jar2" -b "$jar2" -o /dev/null -w '%{http_code}' -H 'Content-Type: application/json' -H "X-CSRF-Token: $tok2" \
    -d "{\"email\":\"smoke-second@example.test\",\"password\":\"$pw-2\",\"name\":\"Smoke Second\"}" "$ORIGIN/api/v1/auth/sign-up/email")
[ "$second" = 403 ] && pass second_signup_needs_invite || bad second_signup_needs_invite "a second sign-up without an invite answered $second"
sleep 1

limited=0
for i in $(seq 1 30); do
    s=$("${C[@]}" -b "$jar" -o /dev/null -w '%{http_code}' -H 'Content-Type: application/json' -H "X-CSRF-Token: $tok" -H "X-Forwarded-For: 203.0.113.$i" \
        -d '{"email":"smoke-owner@example.test","password":"wrong-password"}' "$ORIGIN/api/v1/auth/sign-in/email")
    [ "$s" = 429 ] && limited=$((limited + 1))
done
[ "$limited" -gt 0 ] && pass spoofed_xff_ignored || bad spoofed_xff_ignored "30 sign-ins with spoofed X-Forwarded-For never hit the limit"
sleep 2

ws=$("${C[@]}" -b "$jar" -o /dev/null -w '%{http_code}' -H 'Origin: https://evil.example' -H 'Connection: Upgrade' -H 'Upgrade: websocket' \
    -H 'Sec-WebSocket-Version: 13' -H "Sec-WebSocket-Key: $(openssl rand -base64 16)" "$ORIGIN/api/v1/fos/compute/computers/6a0f7c2e-1b7d-4d8e-9a51-3c2f0e8b9d41/exec/stream")
[ "$ws" = 403 ] && pass exec_stream_foreign_origin_refused || bad exec_stream_foreign_origin_refused "answered $ws"

bad404=0
for p in /api/v1/sync/pull /api/v1/filesystem/list /api/filesystem/read /api/v1/terminal/ws /api/terminal/sessions /api/v1/optimal/x /api/v1/computer /uploads/x /health/detailed \
    /api/mobile/v1/dashboard /api/v1/mobile/v1/chat/history/9c8b7a6f-5e4d-4c3b-8a2f-1e0d9c8b7a6f; do
    s=$(code -b "$jar" "$ORIGIN$p"); [ "$s" = 404 ] || { bad firewall_probe_404 "$p answered $s"; bad404=1; }
    sleep 0.1
done
[ "$bad404" = 0 ] && pass firewall_probe_404_and_mobile_routes_404

sse=$("${C[@]}" -b "$jar" -N --max-time 3 -H 'Accept: text/event-stream' "$ORIGIN/api/v1/notifications/stream" 2>/dev/null || true)
case "$sse" in *"event:connected"*) pass sse_through_proxy ;; *) bad sse_through_proxy "no connected frame within 3 s" ;; esac

anon=$("${COMPOSE[@]}" exec -T oe sh -c 'wget -S -qO /dev/null http://127.0.0.1:4200/api/health 2>&1 | sed -n "s/^ *HTTP\/[0-9.]* \([0-9]*\).*/\1/p" | head -1' || true)
[ "$anon" = 401 ] && pass oe_refuses_anonymous || bad oe_refuses_anonymous "OptimalEngine without a key answered ${anon:-nothing}"

# ---- A dump on Postgres 16 ------------------------------------------------------
# The full round trip (age, the bucket, restore.sh) is TestOneBoxBackupRestore
# and HOSTING.md's restore test; here, that pg_dump of the 16 database works.
if "${COMPOSE[@]}" exec -T -u postgres postgres pg_dump -Fc -d founderos | head -c 5 | grep -q PGDMP; then pass pg_dump_on_16; else bad pg_dump_on_16 "pg_dump failed"; fi

# ---- Log scan -----------------------------------------------------------------
logs=$("${COMPOSE[@]}" logs --no-color api proxy 2>&1)
leak=0
for v in "$pw" "$pg" "$mig" "$bos" "$fos" "$s3secret"; do
    case "$logs" in *"$v"*) leak=1 ;; esac
done
sess=$(awk '$6 ~ /session/ {print $7}' "$jar" | head -1)
[ -n "$sess" ] && case "$logs" in *"$sess"*) leak=1 ;; esac
[ "$leak" = 0 ] && pass log_scan || bad log_scan "a password, key or session token reached the api or proxy log"

echo
if [ "$fail" -gt 0 ]; then echo "smoke: $fail probe(s) failed" >&2; exit 1; fi
echo "smoke: every probe passed"
