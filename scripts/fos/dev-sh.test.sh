#!/usr/bin/env bash
# Tests for scripts/fos/dev.sh's web modes (W02-09). Sources dev.sh for its
# functions only (FOS_DEV_SH_SOURCED=1) with a temporary run directory and
# stubbed process control, so nothing real starts, stops or builds.
# Run: bash scripts/fos/dev-sh.test.sh
set -uo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
TMP="$(mktemp -d "${TMPDIR:-/tmp}/fos-dev-sh-test.XXXXXX")"
trap 'rm -rf "$TMP"' EXIT

export BUSINESSOS_RUN_DIR="$TMP/run"
export FOS_DEV_SH_SOURCED=1
# shellcheck source=dev.sh
. "$ROOT/scripts/fos/dev.sh"
set +e

fails=0
check() { # name, expected, actual
    if [ "$2" = "$3" ]; then echo "ok   $1"; else echo "FAIL $1: expected [$2], got [$3]"; fails=$((fails + 1)); fi
}

# ---- web_needs_build -------------------------------------------------------
web="$TMP/web"
mkdir -p "$web/src" "$web/public" "$web/dist"
echo src > "$web/src/main.tsx"
echo html > "$web/index.html"
echo lock > "$web/package-lock.json"
touch -t 202611230900 "$web/src/main.tsx" "$web/index.html" "$web/package-lock.json"
web_needs_build "$web" && r=true || r=false
check "no dist/index.html: build" true "$r"
echo built > "$web/dist/index.html"
touch -t 202611231000 "$web/dist/index.html"
web_needs_build "$web" && r=true || r=false
check "dist newest: no build" false "$r"
echo edit > "$web/src/main.tsx"
touch -t 202611231100 "$web/src/main.tsx"
web_needs_build "$web" && r=true || r=false
check "a newer source under src/: build" true "$r"
touch -t 202611231200 "$web/dist/index.html"
echo icon > "$web/public/favicon.ico"
touch -t 202611231300 "$web/public/favicon.ico"
web_needs_build "$web" && r=true || r=false
check "a newer file under public/: build" true "$r"
touch -t 202611231400 "$web/dist/index.html"
touch -t 202611231500 "$web/package-lock.json"
web_needs_build "$web" && r=true || r=false
check "a newer package-lock.json: build" true "$r"

# ---- start_web: restart on a mode change, keep on a match -------------------
calls="$TMP/calls"
: > "$calls"
alive=1
pid_alive() { [ "$alive" = 1 ]; }
stop_one() { echo "stop $1" >> "$calls"; alive=0; }
spawn_detached() { # pidfile logfile workdir env... -- cmd...
    while [ "$1" != "--" ]; do shift; done
    shift
    echo "spawn $*" >> "$calls"
    alive=1
}
CURL=true
# Never build in the test: dist is current (stale=1 says otherwise).
stale=0
web_needs_build() { [ "$stale" = 1 ]; }
npm() { echo "npm $*" >> "$calls"; }
echo 4242 > "$WEB_PID"

echo dev > "$WEB_MODE_FILE"
FOS_WEB_MODE=build start_web > /dev/null
check "dev running, build asked: the Vite process is stopped" "stop web" "$(paste -sd '|' "$calls")"
check "build mode starts no Vite process (W02-21)" "" "$(grep '^spawn' "$calls")"
check "the mode is recorded" build "$(cat "$WEB_MODE_FILE")"

: > "$calls"
alive=0
FOS_WEB_MODE=build start_web > /dev/null
check "build mode with nothing running: nothing started" "" "$(cat "$calls")"

: > "$calls"
alive=0
FOS_WEB_MODE=dev start_web > /dev/null
check "build recorded, dev asked: the dev server starts" "spawn ./node_modules/.bin/vite --port $FOS_WEB_PORT --strictPort --host 127.0.0.1" "$(paste -sd '|' "$calls")"
check "the mode is recorded" dev "$(cat "$WEB_MODE_FILE")"

: > "$calls"
FOS_WEB_MODE=dev start_web > /dev/null
check "dev running, dev asked: kept (as today)" "" "$(cat "$calls")"

: > "$calls"
FOS_WEB_MODE=nonsense start_web > /dev/null 2>&1 && r=ok || r=refused
check "an unknown mode is refused" refused "$r"

# ---- W02-21: the backend serves web/dist in build mode ----------------------
: > "$calls"
stale=1
unset FOS_WEB_DIR
backend_up=0
pid_alive() { case "$1" in *backend.pid) [ "$backend_up" = 1 ] ;; *) [ "$alive" = 1 ] ;; esac; }
serves=0
backend_serves_web() { [ "$serves" = 1 ]; }
FOS_WEB_MODE=build prepare_backend_web > /dev/null
check "build mode: a stale dist is rebuilt before the backend starts" "npm run build" "$(paste -sd '|' "$calls")"
check "build mode: the backend env has FOS_WEB_DIR" "$ROOT/web/dist" "${FOS_WEB_DIR:-}"
check "build mode, no backend running: nothing to restart" 0 "$WEB_RESTART"
: > "$calls"
stale=0
backend_up=1
FOS_WEB_MODE=build prepare_backend_web > /dev/null
check "build mode: a current dist isn't rebuilt" "" "$(cat "$calls")"
check "build mode: a running backend that serves no web build is restarted" 1 "$WEB_RESTART"
serves=1
FOS_WEB_MODE=build prepare_backend_web > /dev/null
check "build mode: a backend already serving it is kept" 0 "$WEB_RESTART"
unset FOS_WEB_DIR
FOS_WEB_MODE=dev prepare_backend_web > /dev/null
check "dev mode: no FOS_WEB_DIR, no restart" ":0" "${FOS_WEB_DIR:-}:$WEB_RESTART"
stale=0
alive=1

check "build mode: Electron loads the Go server" "FOS_WEB_URL=http://127.0.0.1:$BACKEND_PORT/" "$(FOS_WEB_MODE=build electron_web_env)"
check "dev mode: Electron loads the dev server" "FOS_WEB_PORT=$FOS_WEB_PORT" "$(FOS_WEB_MODE=dev electron_web_env)"

# start_electron_fos restarts an Electron that loads the other mode's URL.
: > "$calls"
echo "FOS_WEB_PORT=$FOS_WEB_PORT" > "$RUN_DIR/electron.web"
ELECTRON_LOG="$TMP/electron.log"
echo "Loading web app from x" > "$ELECTRON_LOG"
echo 4343 > "$RUN_DIR/electron.pid"
FOS_WEB_MODE=build start_electron_fos > /dev/null
check "mode change: Electron restarted on the Go server" "stop electron|spawn ./node_modules/.bin/electron ." "$(paste -sd '|' "$calls")"
check "its web URL is recorded" "FOS_WEB_URL=http://127.0.0.1:$BACKEND_PORT/" "$(cat "$RUN_DIR/electron.web")"
: > "$calls"
FOS_WEB_MODE=build start_electron_fos > /dev/null
check "same mode: Electron kept" "" "$(cat "$calls")"

# ---- make -n fos-app ---------------------------------------------------------
dry="$(cd "$ROOT" && make -n fos-app 2>/dev/null)"
case "$dry" in
    *"FOS_WEB_MODE=build bash scripts/fos/dev.sh start"*) r=yes ;;
    *) r=no ;;
esac
check "make -n fos-app runs dev.sh start with FOS_WEB_MODE=build" yes "$r"
dry="$(cd "$ROOT" && make -n fos-dev 2>/dev/null)"
case "$dry" in
    *"FOS_WEB_MODE"*) r=changed ;;
    *"bash scripts/fos/dev.sh start"*) r=unchanged ;;
    *) r=missing ;;
esac
check "make fos-dev is unchanged" unchanged "$r"
dry="$(cd "$ROOT" && make -n fos-app-packaged 2>/dev/null)"
case "$dry" in
    *"FOUNDEROS_API_URL=http://127.0.0.1:"*"desktop/out/FounderOS-darwin-arm64/FounderOS.app/Contents/MacOS/FounderOS"*) r=yes ;;
    *) r=no ;;
esac
check "make -n fos-app-packaged runs the packaged app on FOUNDEROS_API_URL" yes "$r"

# ---- W06-50: the engine's fakes and its embedder ------------------------------
case ",$DEFAULT_FAKES," in *,oe,*) r=yes ;; *) r=no ;; esac
check "the default FOS_FAKES leave oe out (the real engine runs)" no "$r"
# sync_fos_backend_env writes that default into a backend env that has none.
BE_ENV="$TMP/backend.env"
: > "$BE_ENV"
ENGINE_PORT=4200 OPTIMAL_BOOTSTRAP_KEY=oe_x_y FOS_WEB_PORT=5300 sync_fos_backend_env
check "a new backend env gets the default fakes, without oe" "FOS_FAKES=$DEFAULT_FAKES" "$(grep '^FOS_FAKES=' "$BE_ENV")"

# detect_ollama_embedder, against a stubbed curl.
fake_tags="$TMP/tags.json"
stub_curl="$TMP/curl"
printf '#!/bin/sh\ncat "%s" 2>/dev/null\n' "$fake_tags" > "$stub_curl"
chmod +x "$stub_curl"
CURL="$stub_curl"
probe() { # [model]
    (
        unset OPTIMAL_OLLAMA_URL OPTIMAL_EMBED_MODEL
        if [ -n "${1:-}" ]; then OPTIMAL_EMBED_MODEL="$1"; fi
        detect_ollama_embedder > /dev/null 2>&1
        echo "${OPTIMAL_OLLAMA_URL:-unset}"
    )
}
echo '{"models":[{"name":"nomic-embed-text:latest","model":"nomic-embed-text:latest"}]}' > "$fake_tags"
check "Ollama has nomic-embed-text: OPTIMAL_OLLAMA_URL is set" "$OLLAMA_PROBE_URL" "$(probe)"
echo '{"models":[{"name":"nomic-embed-text","model":"nomic-embed-text"}]}' > "$fake_tags"
check "the model without a tag counts too" "$OLLAMA_PROBE_URL" "$(probe)"
echo '{"models":[{"name":"qwen3:1.7b","model":"qwen3:1.7b"}]}' > "$fake_tags"
check "Ollama without the embedding model: left unset (keyword search)" unset "$(probe)"
echo '{"models":[{"name":"mxbai-embed-large:latest"}]}' > "$fake_tags"
check "OPTIMAL_EMBED_MODEL names the model it looks for" "$OLLAMA_PROBE_URL" "$(probe mxbai-embed-large)"
rm -f "$fake_tags"
check "nothing answers: left unset (keyword search)" unset "$(probe)"
check "an OPTIMAL_OLLAMA_URL you set is kept" "http://10.0.0.5:11434" "$(OPTIMAL_OLLAMA_URL=http://10.0.0.5:11434; detect_ollama_embedder > /dev/null; echo "$OPTIMAL_OLLAMA_URL")"

# ---- S-H-19: the dev cluster's passwords -----------------------------------
BE_ENV="$TMP/backend.env"
printf 'MIGRATE_DATABASE_URL=postgres://postgres@127.0.0.1:25432/businessos_dev?sslmode=disable\n' > "$BE_ENV"
check "no password in MIGRATE_DATABASE_URL yet: none" "" "$(migrator_password)"
printf 'MIGRATE_DATABASE_URL=postgres://postgres:abc123@127.0.0.1:25432/businessos_dev?sslmode=disable\n' > "$BE_ENV"
check "the migrator's password from MIGRATE_DATABASE_URL" "abc123" "$(migrator_password)"
FOS_ENV="$TMP/fos.env"
: > "$FOS_ENV"
ensure_canopy_db_password
first="$CANOPY_DB_PASSWORD"
check "canopy_app gets a password, once" "1:48" "$CANOPY_DB_PW_NEW:${#first}"
CANOPY_DB_PW_NEW=0
ensure_canopy_db_password
check "a rerun keeps it" "0:$first" "$CANOPY_DB_PW_NEW:$CANOPY_DB_PASSWORD"
check ".env.fos stays 0600" "600" "$(stat -f %Lp "$FOS_ENV" 2>/dev/null || stat -c %a "$FOS_ENV")"
check "fos_start runs pg-scram right after db-roles" "1" "$(declare -f fos_start | tr -d ' ;' | grep -A1 '^ensure_db_roles$' | grep -c '^ensure_pg_scram$')"

echo
if [ "$fails" -eq 0 ]; then echo "dev-sh.test.sh: all passed"; else echo "dev-sh.test.sh: $fails failed"; exit 1; fi
