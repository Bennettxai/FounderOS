#!/usr/bin/env bash
# Stage Canopy's backend release into resources/canopy/<platform>-<arch>/ so
# electron-forge packages it (forge.config.ts adds resources/canopy when it
# exists). The packaged app starts it beside its own local server
# (src/main/canopy/manager.ts, W13-33).
#
# Usage: scripts/stage-canopy.sh [arm64|x64]   (defaults to the host arch)
#        FOS_BUILD_CANOPY=1 scripts/stage-canopy.sh   builds the release first
# The release carries ERTS, so it is locked to the arch it was built on. It
# is read from services/canopy/backend/_build/prod/rel/canopy (build it with
# `MIX_ENV=prod mix release canopy --overwrite` in services/canopy/backend).
# Without a release this exits 1 with the reason; the app then reports Canopy
# as not available, and nothing else in the package changes.
set -euo pipefail

DESKTOP_DIR="$(cd "$(dirname "$0")/.." && pwd)"
REPO_DIR="$(cd "$DESKTOP_DIR/.." && pwd)"
BACKEND_DIR="$REPO_DIR/services/canopy/backend"
REL="$BACKEND_DIR/_build/prod/rel/canopy"

ARCH="${1:-}"
if [ -z "$ARCH" ]; then
  case "$(uname -m)" in
    arm64 | aarch64) ARCH="arm64" ;;
    x86_64) ARCH="x64" ;;
    *) echo "unknown arch $(uname -m)"; exit 1 ;;
  esac
fi
case "$(uname -s)" in
  Darwin) PLATFORM="darwin" ;;
  Linux) PLATFORM="linux" ;;
  *) echo "Canopy is staged for macOS and Linux only"; exit 1 ;;
esac
DEST="$DESKTOP_DIR/resources/canopy/${PLATFORM}-${ARCH}"

if [ "${FOS_BUILD_CANOPY:-}" = "1" ]; then
  if [ ! -d "$BACKEND_DIR" ]; then
    echo "ERROR: Canopy isn't vendored at $BACKEND_DIR"
    exit 1
  fi
  echo "Building the Canopy release (MIX_ENV=prod mix release canopy)"
  (cd "$BACKEND_DIR" && MIX_ENV=prod mix deps.get --only prod && MIX_ENV=prod mix release canopy --overwrite)
fi

if [ ! -x "$REL/bin/canopy" ]; then
  echo "ERROR: Canopy release not found at $REL"
  echo "Build it first: (cd $BACKEND_DIR && MIX_ENV=prod mix release canopy --overwrite), or rerun with FOS_BUILD_CANOPY=1"
  exit 1
fi

echo "Staging Canopy release -> $DEST"
rm -rf "$DEST"
mkdir -p "$DEST"
rsync -a \
  --exclude='tmp/' --exclude='log/' --exclude='*.pipe.*' \
  --exclude='erl_crash.dump' \
  "$REL"/ "$DEST"/
find "$DEST" \( -type p -o -type s \) -delete 2>/dev/null || true
SIZE="$(du -sh "$DEST" | cut -f1)"
echo "Staged Canopy (${PLATFORM}-${ARCH}): $SIZE"
