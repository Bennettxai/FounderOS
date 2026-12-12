#!/bin/bash
# Build the FounderOS web app (web/) for the desktop package.
#
# This only builds. `npm run package` / `npm run make` then copy web/dist into
# the app as-is (forge.config.ts, packageAfterCopy), where the app:// handler
# serves it at app://localhost/. No path rewriting: the handler serves the
# build from the origin root, so web/'s absolute /assets/... URLs resolve.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
WEB_DIR="$(cd "$SCRIPT_DIR/../.." && pwd)/web"

if [ ! -f "$WEB_DIR/package.json" ]; then
  echo "No web app at $WEB_DIR" >&2
  exit 1
fi

cd "$WEB_DIR"
if [ ! -d node_modules ]; then
  echo "Installing web dependencies..."
  npm ci
fi

# FOS_WEB_DIST (which forge.config.ts also reads) builds elsewhere than
# web/dist, so packaging never rewrites the build a running `make fos-app`
# serves (W02-22).
OUT="${FOS_WEB_DIST:-}"
if [ -n "$OUT" ]; then
  case "$OUT" in /*) ;; *) OUT="$(cd "$SCRIPT_DIR/.." && pwd)/$OUT" ;; esac
  echo "Building the web app into $OUT..."
  npx tsc --noEmit
  npx vite build --outDir "$OUT" --emptyOutDir
else
  OUT="$WEB_DIR/dist"
  echo "Building the web app in $WEB_DIR..."
  npm run build
fi

if [ ! -f "$OUT/index.html" ]; then
  echo "web build finished without index.html in $OUT" >&2
  exit 1
fi
echo "Web build ready: $OUT"
