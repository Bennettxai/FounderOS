#!/usr/bin/env bash
# FounderOS Studio cloud worker boot (spec/modules/M02-studio.md 6.5 and 6.17).
#
# Go writes /workspace/.fos/secrets.env (FOS_API_URL, FOS_WORKER_TOKEN,
# FOS_RELEASE, CLAUDE_CODE_OAUTH_TOKEN, TS_AUTHKEY), unpacks the bundle into
# /workspace/fos and runs this through MIOSA exec, on every boot and wake.
# It is idempotent. Go's exec waits 120 s at most, so this writes worker.json,
# then hands the long setup to a background run of itself and returns:
#
#   step 2 Uploading tools and skills (the bundle Go already unpacked)
#   step 3 Installing tools           ffmpeg, rclone, uv, node 24 (fnm), Claude Code, whisper.cpp
#   step 4 Connecting storage         the adapter and the pipeline's own dependencies
#   step 5 Joining the network        Tailscale userspace, only with TS_AUTHKEY
#   step 6 Test edit                  fos-worker doctor and fos-worker smoke
#   step 7 Ready                      the watcher, under a restart loop
#
# boot.sh --config-only writes worker.json and links the bundle, nothing else.
# The machine token and the Claude token are never printed or logged.
set -euo pipefail

BUNDLE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
FOS_DIR="${FOS_DIR:-/workspace/.fos}"
SECRETS="${FOS_SECRETS:-$FOS_DIR/secrets.env}"
STATE="${FOS_WORKER_STATE:-$FOS_DIR/state}"
LOG="$FOS_DIR/boot.log"
CONFIG="${FOS_WORKER_CONFIG:-$HOME/.config/founderos/worker.json}"
export PATH="$HOME/.local/bin:$HOME/.local/share/fnm:$HOME/.cargo/bin:/usr/local/bin:$PATH"

mkdir -p "$FOS_DIR" "$STATE"
chmod 700 "$FOS_DIR" "$STATE"

say() { printf '%s boot: %s\n' "$(date -u +%H:%M:%S)" "$*"; }
step() { printf '%s %s\n' "$1" "$2" > "$FOS_DIR/setup_step"; say "step $1: $2"; }
have() { command -v "$1" >/dev/null 2>&1; }
as_root() {
  if [ "$(id -u)" = 0 ]; then "$@"; elif have sudo; then sudo -n "$@"; else return 1; fi
}

load_secrets() {
  [ -f "$SECRETS" ] || { say "no $SECRETS; FounderOS writes it before boot"; exit 1; }
  set -a
  # shellcheck disable=SC1090
  . "$SECRETS"
  set +a
  case "${FOS_WORKER_TOKEN:-}" in
    fosw_*) ;;
    *) say "secrets.env has no machine token"; exit 1 ;;
  esac
  case "${FOS_API_URL:-}" in
    http://*|https://*) ;;
    *) say "secrets.env has no FOS_API_URL"; exit 1 ;;
  esac
  if printf '%s' "$FOS_WORKER_TOKEN$FOS_API_URL" | grep -q '["\\[:space:]]'; then
    say "refusing a token or URL with quotes or spaces"
    exit 1
  fi
}

write_config() {
  mkdir -p "$(dirname "$CONFIG")"
  umask 077
  printf '{"api_url": "%s", "token": "%s", "caps": ["edit", "render", "train"]}\n' "$FOS_API_URL" "$FOS_WORKER_TOKEN" > "$CONFIG.tmp"
  chmod 600 "$CONFIG.tmp"
  mv -f "$CONFIG.tmp" "$CONFIG"
  # The bundle Go unpacked is the current release.
  mkdir -p "$STATE/bundle"
  ln -sfn "$BUNDLE" "$STATE/bundle/current"
}

install_tools() {
  local need=()
  for t in ffmpeg ffprobe rclone curl git xz cmake; do
    have "$t" || need+=("$t")
  done
  if [ "${#need[@]}" -gt 0 ] && have apt-get; then
    as_root apt-get update -qq || true
    as_root env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq ffmpeg rclone curl git ca-certificates xz-utils cmake build-essential \
      || say "apt-get couldn't install ${need[*]}"
  fi
  have uv || curl -LsSf https://astral.sh/uv/install.sh | sh
  if ! have node || ! node --version | grep -q '^v24\.'; then
    have fnm || curl -fsSL https://fnm.vercel.app/install | bash -s -- --skip-shell --install-dir "$HOME/.local/share/fnm"
    fnm install 24 && fnm default 24
    eval "$(fnm env --shell bash)"
  fi
  have claude || npm install -g --silent @anthropic-ai/claude-code || say "Claude Code didn't install"
  if ! have whisper-cli && have cmake; then
    local src="$FOS_DIR/whisper.cpp"
    [ -d "$src" ] || git clone -q --depth 1 https://github.com/ggml-org/whisper.cpp "$src"
    if (cd "$src" && cmake -B build -DCMAKE_BUILD_TYPE=Release >/dev/null && cmake --build build -j --target whisper-cli >/dev/null); then
      mkdir -p "$HOME/.local/bin"
      install -m 755 "$src/build/bin/whisper-cli" "$HOME/.local/bin/whisper-cli"
    else
      say "whisper-cli didn't build"
    fi
  fi
  local model="$HOME/.cache/whisper-cpp/ggml-base.bin"
  if [ ! -f "$model" ]; then
    mkdir -p "$(dirname "$model")"
    if curl -fsSL -o "$model.part" https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.bin; then
      mv -f "$model.part" "$model"
    else
      say "the whisper model didn't download"
    fi
  fi
}

install_adapter() {
  uv tool install --force "$BUNDLE/fos-worker"
  FOS_WORKER_STATE="$STATE" FOS_WORKER_CONFIG="$CONFIG" fos-worker setup --bundle "$BUNDLE" || say "pipeline setup is incomplete; the self-check names what is missing"
}

join_tailnet() {
  [ -n "${TS_AUTHKEY:-}" ] || { say "no TS_AUTHKEY: not joining a tailnet"; return 0; }
  have tailscale || curl -fsSL https://tailscale.com/install.sh | sh
  if ! pgrep -x tailscaled >/dev/null 2>&1; then
    nohup tailscaled --tun=userspace-networking --outbound-http-proxy-listen=localhost:1055 \
      --state="$FOS_DIR/tailscaled.state" --socket="$FOS_DIR/tailscaled.sock" >>"$FOS_DIR/tailscaled.log" 2>&1 &
    sleep 2
  fi
  tailscale --socket="$FOS_DIR/tailscaled.sock" up --authkey="$TS_AUTHKEY" --hostname="fos-worker-$(hostname | cut -c1-20)" \
    --advertise-tags=tag:fos-worker --accept-routes >/dev/null
  printf 'HTTP_PROXY=http://localhost:1055\nHTTPS_PROXY=http://localhost:1055\nNO_PROXY=localhost,127.0.0.1\n' > "$FOS_DIR/proxy.env"
}

start_watcher() {
  local arch
  case "$(uname -m)" in
    x86_64|amd64) arch=amd64 ;;
    aarch64|arm64) arch=arm64 ;;
    *) say "no watcher build for $(uname -m)"; return 1 ;;
  esac
  local os
  os="$(uname -s | tr '[:upper:]' '[:lower:]')"
  local bin="$BUNDLE/bin/fos-watcher-$os-$arch"
  [ -x "$bin" ] || { say "the bundle has no $bin"; return 1; }
  local pidfile="$FOS_DIR/watcher.pid"
  if [ -f "$pidfile" ] && kill -0 "$(cat "$pidfile")" 2>/dev/null; then
    say "the watcher is already running"
    return 0
  fi
  # The supervisor: restart on a crash, stop for good when the token is refused (exit 0).
  # shellcheck disable=SC2016 # the inner script reads its own positional arguments
  nohup bash -c '
    set -a; . "$1"; [ -f "$2" ] && . "$2"; set +a
    while :; do
      "$3" --config "$4" --state "$5" && break
      sleep 5
    done' fos-supervisor "$SECRETS" "$FOS_DIR/proxy.env" "$bin" "$CONFIG" "$STATE" >>"$FOS_DIR/watcher.log" 2>&1 &
  echo $! > "$pidfile"
}

setup() {
  load_secrets
  step 3 "Installing tools"
  install_tools
  step 4 "Connecting storage"
  install_adapter
  step 5 "Joining the network"
  join_tailnet
  step 6 "Test edit"
  FOS_WORKER_STATE="$STATE" FOS_WORKER_CONFIG="$CONFIG" fos-worker doctor || true
  FOS_WORKER_STATE="$STATE" FOS_WORKER_CONFIG="$CONFIG" fos-worker smoke || say "smoke failed; the heartbeat's self-check says why"
  step 7 "Ready"
  start_watcher
}

case "${1:-}" in
  --config-only)
    load_secrets
    step 2 "Uploading tools and skills"
    write_config
    ;;
  --setup)
    setup
    ;;
  --foreground)
    load_secrets
    step 2 "Uploading tools and skills"
    write_config
    setup
    ;;
  *)
    load_secrets
    step 2 "Uploading tools and skills"
    write_config
    if [ -f "$FOS_DIR/boot.pid" ] && kill -0 "$(cat "$FOS_DIR/boot.pid")" 2>/dev/null; then
      say "setup is already running"
      exit 0
    fi
    nohup "$0" --setup >>"$LOG" 2>&1 &
    echo $! > "$FOS_DIR/boot.pid"
    say "setup continues in the background (log: $LOG)"
    ;;
esac
