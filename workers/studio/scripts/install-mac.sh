#!/usr/bin/env bash
# Install the FounderOS Studio watcher on this Mac from a FounderOS checkout
# (spec/modules/M06-compute.md 6.4, spec/modules/M02-studio.md 6.17 Mac setup).
#
# M06's install script (GET /api/v1/fos-worker/install.sh) asks for the machine
# token and writes worker.json and the LaunchAgent; it needs the watcher
# program on the Mac. This builds that program from workers/studio, puts it
# where the LaunchAgent and the desktop app look for it, then runs M06's
# script. On its first start the watcher fetches the Studio bundle
# (GET /api/v1/fos-worker/studio/bundle), runs `uv tool install` on it, and
# its next self-check reports the Studio caps.
#
# Usage: scripts/install-mac.sh [--api <FounderOS API URL>] [--build-only]
# The token is asked for by M06's script with echo off; never pass it here.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
API="${FOS_API_URL:-${FOUNDEROS_API_URL:-http://127.0.0.1:8801}}"
BUILD_ONLY=0
DIR="$HOME/Library/Application Support/FounderOS"

while [ $# -gt 0 ]; do
  case "$1" in
    --api) API="${2:-}"; shift 2 ;;
    --build-only) BUILD_ONLY=1; shift ;;
    -h|--help) sed -n '2,16p' "$0"; exit 0 ;;
    *) echo "unknown argument $1" >&2; exit 2 ;;
  esac
done

[ "$(uname -s)" = Darwin ] || { echo "This installs the FounderOS watcher on a Mac."; exit 1; }
case "$API" in
  http://*|https://*) ;;
  *) echo "--api must be an http(s) URL" >&2; exit 2 ;;
esac
command -v go >/dev/null 2>&1 || { echo "Go isn't installed. Install it (brew install go), then run this again."; exit 1; }
command -v uv >/dev/null 2>&1 || echo "Note: uv isn't installed. The watcher needs it for the Studio bundle: curl -LsSf https://astral.sh/uv/install.sh | sh"

mkdir -p "$DIR/bin"
chmod 700 "$DIR"
(cd "$HERE" && CGO_ENABLED=0 go build -trimpath -o "$DIR/bin/fos-watcher.tmp" ./cmd/fos-watcher)
mv -f "$DIR/bin/fos-watcher.tmp" "$DIR/bin/fos-watcher"
echo "Built the watcher: $DIR/bin/fos-watcher"
[ "$BUILD_ONLY" = 1 ] && exit 0

curl -fsSL "${API%/}/api/v1/fos-worker/install.sh" -o "${TMPDIR:-/tmp}/fos-install.sh"
FOS_API_URL="$API" sh "${TMPDIR:-/tmp}/fos-install.sh"
rm -f "${TMPDIR:-/tmp}/fos-install.sh"
