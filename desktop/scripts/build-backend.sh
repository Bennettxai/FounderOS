#!/usr/bin/env bash
# Build the Go backend (backend-go/cmd/server) as the desktop app's local
# server binary, resources/bin/<platform>-<arch>/founderos-server, which
# forge.config.ts ships as an extraResource and src/main/backend/manager.ts
# starts when FOUNDEROS_ENABLE_LOCAL_BACKEND=1.
#
# Usage: scripts/build-backend.sh [target ...]
#   target: darwin-arm64 | darwin-x64 | win32-x64 | linux-x64 | all
#   default: the host (what `npm run make` packages)
#
# CGO is off, so every target cross-compiles from one machine. The Go linker
# ad-hoc signs darwin binaries, which is what an unsigned arm64 app needs.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DESKTOP_DIR="$(dirname "$SCRIPT_DIR")"
BACKEND_DIR="$DESKTOP_DIR/backend-go"
OUTPUT_DIR="$DESKTOP_DIR/resources/bin"
BINARY_NAME="founderos-server"

host_target() {
  local os arch
  case "$(uname -s)" in
    Darwin) os="darwin" ;;
    Linux) os="linux" ;;
    MINGW* | MSYS* | CYGWIN*) os="win32" ;;
    *) echo "unknown OS $(uname -s)" >&2; exit 1 ;;
  esac
  case "$(uname -m)" in
    arm64 | aarch64) arch="arm64" ;;
    x86_64) arch="x64" ;;
    *) echo "unknown arch $(uname -m)" >&2; exit 1 ;;
  esac
  echo "$os-$arch"
}

targets=("$@")
if [ ${#targets[@]} -eq 0 ]; then
  targets=("$(host_target)")
elif [ "${targets[0]}" = "all" ]; then
  targets=(darwin-arm64 darwin-x64 win32-x64 linux-x64)
fi

cd "$BACKEND_DIR"
for target in "${targets[@]}"; do
  case "$target" in
    darwin-arm64) goos=darwin goarch=arm64 ext="" ;;
    darwin-x64) goos=darwin goarch=amd64 ext="" ;;
    win32-x64) goos=windows goarch=amd64 ext=".exe" ;;
    linux-x64) goos=linux goarch=amd64 ext="" ;;
    *) echo "unknown target $target" >&2; exit 1 ;;
  esac
  out="$OUTPUT_DIR/$target/$BINARY_NAME$ext"
  mkdir -p "$(dirname "$out")"
  echo "Building $BINARY_NAME for $target..."
  CGO_ENABLED=0 GOOS="$goos" GOARCH="$goarch" \
    go build -trimpath -ldflags="-s -w" -o "$out" ./cmd/server
  chmod +x "$out"
  echo "  $out ($(du -h "$out" | awk '{print $1}'))"
done
