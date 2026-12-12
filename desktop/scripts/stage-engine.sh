#!/usr/bin/env bash
# Stage the bundled OptimalEngine release into resources/engine/<platform>-<arch>/
# so electron-forge picks it up via extraResource. The packaged app starts it
# with the local server (src/main/engine/manager.ts), always with
# OPTIMAL_AUTH_REQUIRED=true.
#
# Usage: scripts/stage-engine.sh [arm64|x64]   (defaults to the host arch)
#        FOS_BUILD_ENGINE=1 scripts/stage-engine.sh   builds the release first
# The Elixir release with ERTS is architecture-locked, so build it on (or for)
# the target arch before staging. This script assumes the release already exists
# at ../optimal-engine/_build/prod/rel/optimal (run `MIX_ENV=prod mix release
# optimal --overwrite` in optimal-engine first).
set -euo pipefail

DESKTOP_DIR="$(cd "$(dirname "$0")/.." && pwd)"
REPO_DIR="$(cd "$DESKTOP_DIR/.." && pwd)"
ENGINE_REL="$REPO_DIR/optimal-engine/_build/prod/rel/optimal"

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
  MINGW* | MSYS* | CYGWIN*) PLATFORM="win32" ;;
  *) echo "unknown OS $(uname -s)"; exit 1 ;;
esac
DEST="$DESKTOP_DIR/resources/engine/${PLATFORM}-${ARCH}"

if [ "${FOS_BUILD_ENGINE:-}" = "1" ]; then
  echo "Building the engine release (MIX_ENV=prod mix release optimal)"
  (cd "$REPO_DIR/optimal-engine" && MIX_ENV=prod mix release optimal --overwrite)
fi

if [ ! -d "$ENGINE_REL" ]; then
  echo "ERROR: engine release not found at $ENGINE_REL"
  echo "Build it first: (cd $REPO_DIR/optimal-engine && MIX_ENV=prod mix release optimal --overwrite)"
  exit 1
fi

echo "Staging engine release -> $DEST"
rm -rf "$DEST"
mkdir -p "$DEST"
# Copy the full release (bin/, lib/, releases/, erts-*) but EXCLUDE runtime
# cruft: tmp/ can hold Erlang FIFO pipes + logs from a prior run, and forge
# cannot copy a FIFO ("Cannot copy a FIFO pipe"). rsync skips them cleanly.
rsync -a \
  --exclude='tmp/' --exclude='log/' --exclude='*.pipe.*' \
  --exclude='*.dSYM/' \
  --exclude='erl_crash.dump' --exclude='.optimal/' \
  "$ENGINE_REL"/ "$DEST"/
# Belt-and-suspenders: drop any FIFO/socket that slipped through.
find "$DEST" \( -type p -o -type s \) -delete 2>/dev/null || true

# Native NIFs built by Homebrew retain absolute references to Homebrew dylibs.
# A hardened app cannot load those external files because they are signed by a
# different team. Copy each dependency beside its consumer and rewrite the load
# command so the release is self-contained.
if [ "$(uname -s)" = "Darwin" ]; then
  resign=()
  while IFS= read -r binary; do
    while IFS= read -r dependency; do
      [ -n "$dependency" ] || continue
      dependency_name="$(basename "$dependency")"
      bundled_dependency="$(dirname "$binary")/$dependency_name"
      if [ ! -f "$bundled_dependency" ]; then
        cp "$dependency" "$bundled_dependency"
        chmod u+w "$bundled_dependency"
        install_name_tool -id "@loader_path/$dependency_name" "$bundled_dependency" 2>/dev/null || true
      fi
      install_name_tool -change "$dependency" "@loader_path/$dependency_name" "$binary"
      resign+=("$binary" "$bundled_dependency")
    done < <(
      otool -L "$binary" 2>/dev/null \
        | tail -n +2 \
        | awk '{print $1}' \
        | grep -E '^(/opt/homebrew|/usr/local)/' || true
    )
  done < <(find "$DEST" -type f \( -name '*.so' -o -name '*.dylib' \))
  # install_name_tool invalidates the code signature, and arm64 macOS refuses
  # to load a dylib with a broken one (the engine dies loading :crypto). Sign
  # each rewritten file again, ad hoc; a Developer ID build signs the whole app
  # over it later (forge.config.ts osxSign).
  if [ ${#resign[@]} -gt 0 ]; then
    printf '%s\n' "${resign[@]}" | sort -u | while IFS= read -r file; do
      codesign --force --sign - "$file" 2>/dev/null
      codesign --verify "$file"
    done
    echo "Re-signed $(printf '%s\n' "${resign[@]}" | sort -u | wc -l | tr -d ' ') rewritten libraries (ad hoc)"
  fi
fi
echo "Staged $(du -sh "$DEST" | awk '{print $1}') to resources/engine/${PLATFORM}-${ARCH}"
