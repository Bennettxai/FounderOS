#!/usr/bin/env bash
# Build the Studio worker bundle (spec/modules/M02-studio.md 6.17, item M02-W08).
#
# The bundle is one .tgz a worker machine unpacks and runs from:
#   RELEASE          <pipeline sha7>-<adapter version>, what the heartbeat reports
#   manifest.json    release, pipeline repo and full SHA, adapter version, build time
#   glassjaw/        the render pipeline at the pinned SHA, unchanged
#   fos-worker/      the FounderOS adapter (uv tool install <this folder>)
#   boot.sh          the idempotent cloud-box boot
#   bin/             fos-watcher for linux and darwin, amd64 and arm64
# It lands at $FOS_STUDIO_BUNDLE_DIR/<release>.tgz, where Go serves it from
# GET /api/v1/fos-worker/studio/bundle.
#
# Usage: scripts/build-bundle.sh [--from-repo <local git checkout>] [--no-watcher]
#   --from-repo   take the pipeline from a local git repo instead of GitHub (tests, offline builds)
#   --no-watcher  skip cross-compiling the watcher (no Go toolchain needed)
# Env:
#   GLASSJAW_PIPELINE_REPO  default brodyautomates/glassjaw-pipeline (read with gh api; never cloned into this repo)
#   GLASSJAW_PIPELINE_SHA   default 974cc95987ff8533642b01f9bc22a92f0285b297
#   FOS_STUDIO_BUNDLE_DIR   default $FOS_STORAGE_DIR/_bundles
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REPO="${GLASSJAW_PIPELINE_REPO:-brodyautomates/glassjaw-pipeline}"
SHA="${GLASSJAW_PIPELINE_SHA:-974cc95987ff8533642b01f9bc22a92f0285b297}"
OUT="${FOS_STUDIO_BUNDLE_DIR:-}"
if [ -z "$OUT" ] && [ -n "${FOS_STORAGE_DIR:-}" ]; then
  OUT="$FOS_STORAGE_DIR/_bundles"
fi
FROM_REPO=""
WATCHER=1

die() { echo "build-bundle: $*" >&2; exit 1; }

while [ $# -gt 0 ]; do
  case "$1" in
    --from-repo) FROM_REPO="${2:-}"; shift 2 ;;
    --no-watcher) WATCHER=0; shift ;;
    -h|--help) sed -n '2,24p' "$0"; exit 0 ;;
    *) die "unknown argument $1" ;;
  esac
done

[ -n "$OUT" ] || die "set FOS_STUDIO_BUNDLE_DIR (or FOS_STORAGE_DIR) to where bundles live"
case "$SHA" in
  *[!0-9a-f]*|"") die "GLASSJAW_PIPELINE_SHA must be a hex commit id, got '$SHA'" ;;
esac
[ "${#SHA}" -ge 7 ] || die "GLASSJAW_PIPELINE_SHA needs at least 7 characters"
case "$REPO" in
  */*) ;;
  *) die "GLASSJAW_PIPELINE_REPO must be owner/name, got '$REPO'" ;;
esac

VERSION="$(sed -n 's/^version = "\([^"]*\)"/\1/p' "$HERE/pyproject.toml" | head -n 1)"
[ -n "$VERSION" ] || die "no version in $HERE/pyproject.toml"

STAGE="$(mktemp -d "${TMPDIR:-/tmp}/fos-bundle.XXXXXX")"
trap 'rm -rf "$STAGE"' EXIT
mkdir -p "$STAGE/glassjaw" "$STAGE/fos-worker"

# 1. The pipeline at the pinned commit.
if [ -n "$FROM_REPO" ]; then
  FULL="$(git -C "$FROM_REPO" rev-parse --verify --quiet "$SHA^{commit}")" || die "$SHA isn't a commit in $FROM_REPO"
  SOURCE="$FROM_REPO"
  git -C "$FROM_REPO" archive --format=tar "$FULL" | tar -x -C "$STAGE/glassjaw"
else
  command -v gh >/dev/null 2>&1 || die "gh isn't installed (or pass --from-repo)"
  FULL="$(gh api "repos/$REPO/commits/$SHA" --jq .sha)" || die "can't read $SHA in $REPO with gh (is gh signed in with access?)"
  SOURCE="github.com/$REPO"
  gh api "repos/$REPO/tarball/$FULL" > "$STAGE/pipeline.tgz" || die "can't fetch the $REPO tarball at $FULL"
  tar -xzf "$STAGE/pipeline.tgz" -C "$STAGE/glassjaw" --strip-components=1
  rm -f "$STAGE/pipeline.tgz"
fi
[ -f "$STAGE/glassjaw/glassjaw/live.py" ] || die "the pipeline at $FULL has no glassjaw/live.py"
SHA7="$(printf '%s' "$FULL" | cut -c1-7)"
RELEASE="$SHA7-$VERSION"

# 2. The adapter, without caches or the test fixtures.
cp "$HERE/pyproject.toml" "$STAGE/fos-worker/"
[ -f "$HERE/uv.lock" ] && cp "$HERE/uv.lock" "$STAGE/fos-worker/"
mkdir -p "$STAGE/fos-worker/fos_worker"
find "$HERE/fos_worker" -maxdepth 1 -type f -name '*.py' -exec cp {} "$STAGE/fos-worker/fos_worker/" \;

# 3. The boot script.
cp "$HERE/scripts/boot.sh" "$STAGE/boot.sh"
chmod 755 "$STAGE/boot.sh"

# 4. The watcher, for every box it may run on.
if [ "$WATCHER" = 1 ]; then
  command -v go >/dev/null 2>&1 || die "go isn't installed (or pass --no-watcher)"
  mkdir -p "$STAGE/bin"
  for target in linux/amd64 linux/arm64 darwin/arm64 darwin/amd64; do
    goos="${target%/*}"
    goarch="${target#*/}"
    (cd "$HERE" && CGO_ENABLED=0 GOOS="$goos" GOARCH="$goarch" go build -trimpath -ldflags="-s -w" \
      -o "$STAGE/bin/fos-watcher-$goos-$goarch" ./cmd/fos-watcher)
  done
fi

# 5. What this is.
printf '%s\n' "$RELEASE" > "$STAGE/RELEASE"
BUILT="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
cat > "$STAGE/manifest.json" <<JSON
{
  "release": "$RELEASE",
  "pipeline_repo": "$REPO",
  "pipeline_sha": "$FULL",
  "pipeline_source": "$SOURCE",
  "adapter_version": "$VERSION",
  "watcher": $([ "$WATCHER" = 1 ] && echo true || echo false),
  "built_at": "$BUILT"
}
JSON

mkdir -p "$OUT"
ENTRIES=(RELEASE manifest.json boot.sh glassjaw fos-worker)
[ "$WATCHER" = 1 ] && ENTRIES+=(bin)
tar -czf "$OUT/$RELEASE.tgz.tmp" -C "$STAGE" "${ENTRIES[@]}"
mv -f "$OUT/$RELEASE.tgz.tmp" "$OUT/$RELEASE.tgz"
echo "$OUT/$RELEASE.tgz"
