#!/usr/bin/env bash
# M02-W08: the bundle builds from a local fixture repo, its release is
# <sha7>-<version>, it carries the pipeline, the adapter, boot.sh and the
# watchers, and scripts/*.sh are shellcheck clean.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TMP="$(mktemp -d "${TMPDIR:-/tmp}/fos-test-bundle.XXXXXX")"
trap 'rm -rf "$TMP"' EXIT
fail() { echo "FAIL: $*" >&2; exit 1; }

# A fixture pipeline repo with two commits (the bundle takes the pinned one, not HEAD).
R="$TMP/repo"
mkdir -p "$R/glassjaw" "$R/skills/brody-dialogue-cut" "$R/motion"
printf '[project]\nname = "glassjaw"\nversion = "0.1.0"\n' > "$R/pyproject.toml"
printf '# live wrapper\n' > "$R/glassjaw/live.py"
printf -- '---\nname: brody-dialogue-cut\n---\nCut on the breath.\n' > "$R/skills/brody-dialogue-cut/SKILL.md"
git -C "$R" init -q
git -C "$R" -c user.email=t@t -c user.name=t add -A
git -C "$R" -c user.email=t@t -c user.name=t commit -qm pinned
PINNED="$(git -C "$R" rev-parse HEAD)"
printf 'later\n' > "$R/LATER"
git -C "$R" -c user.email=t@t -c user.name=t add -A
git -C "$R" -c user.email=t@t -c user.name=t commit -qm later

VERSION="$(sed -n 's/^version = "\([^"]*\)"/\1/p' "$HERE/pyproject.toml" | head -n 1)"
WANT="$(printf '%s' "$PINNED" | cut -c1-7)-$VERSION"

OUT="$(FOS_STUDIO_BUNDLE_DIR="$TMP/out" GLASSJAW_PIPELINE_SHA="$(printf '%s' "$PINNED" | cut -c1-12)" \
  "$HERE/scripts/build-bundle.sh" --from-repo "$R" --no-watcher)"
[ "$OUT" = "$TMP/out/$WANT.tgz" ] || fail "bundle path $OUT, want $TMP/out/$WANT.tgz"
LIST="$(tar -tzf "$OUT")"
for f in RELEASE manifest.json boot.sh glassjaw/glassjaw/live.py glassjaw/skills/brody-dialogue-cut/SKILL.md \
         fos-worker/pyproject.toml fos-worker/fos_worker/protocol.py fos-worker/fos_worker/cli.py; do
  printf '%s\n' "$LIST" | grep -qx "$f" || printf '%s\n' "$LIST" | grep -qx "./$f" || fail "$f missing from the bundle"
done
printf '%s\n' "$LIST" | grep -q 'LATER' && fail "the bundle took HEAD, not the pinned commit"
printf '%s\n' "$LIST" | grep -qE '__pycache__|fixtures/|\.git/|tests/' && fail "the bundle carries caches, fixtures or tests"
mkdir -p "$TMP/x"
tar -xzf "$OUT" -C "$TMP/x"
[ "$(cat "$TMP/x/RELEASE")" = "$WANT" ] || fail "RELEASE is $(cat "$TMP/x/RELEASE"), want $WANT"
grep -q "\"pipeline_sha\": \"$PINNED\"" "$TMP/x/manifest.json" || fail "manifest.json lacks the full pinned SHA"
[ -x "$TMP/x/boot.sh" ] || fail "boot.sh isn't executable in the bundle"

# boot.sh writes worker.json (0600) from secrets.env and links the unpacked bundle; it never prints the token.
B="$TMP/box"
mkdir -p "$B/home" "$B/fos"
TOKEN="fosw_0123456789abcdef0123456789abcdef_c2VjcmV0LXNlY3JldC1zZWNyZXQtc2VjcmV0"
printf 'FOS_API_URL=https://fos.example.ts.net\nFOS_WORKER_TOKEN=%s\nFOS_RELEASE=%s\n' "$TOKEN" "$WANT" > "$B/fos/secrets.env"
BOOT_OUT="$(env -u FOS_WORKER_CONFIG -u FOS_WORKER_STATE HOME="$B/home" FOS_DIR="$B/fos" bash "$TMP/x/boot.sh" --config-only 2>&1)"
CFG="$B/home/.config/founderos/worker.json"
[ -f "$CFG" ] || fail "boot.sh wrote no worker.json"
[ "$(stat -f %Lp "$CFG" 2>/dev/null || stat -c %a "$CFG")" = 600 ] || fail "worker.json isn't 0600"
grep -q '"api_url": "https://fos.example.ts.net"' "$CFG" || fail "worker.json lacks the API URL"
printf '%s' "$BOOT_OUT" | grep -q "$TOKEN" && fail "boot.sh printed the machine token"
[ "$(cat "$B/fos/state/bundle/current/RELEASE")" = "$WANT" ] || fail "the bundle isn't linked as current"
[ "$(cut -d' ' -f1 "$B/fos/setup_step")" = 2 ] || fail "setup_step isn't 2"
printf 'FOS_API_URL=https://x\nFOS_WORKER_TOKEN=notatoken\n' > "$B/fos/secrets.env"
if env -u FOS_WORKER_CONFIG -u FOS_WORKER_STATE HOME="$B/home" FOS_DIR="$B/fos" bash "$TMP/x/boot.sh" --config-only >/dev/null 2>&1; then
  fail "boot.sh took a secrets.env without a machine token"
fi

# A bad SHA or no output folder is refused.
if FOS_STUDIO_BUNDLE_DIR="$TMP/out" GLASSJAW_PIPELINE_SHA="nothex" "$HERE/scripts/build-bundle.sh" --from-repo "$R" --no-watcher 2>/dev/null; then
  fail "a non-hex SHA was accepted"
fi
if env -u FOS_STUDIO_BUNDLE_DIR -u FOS_STORAGE_DIR GLASSJAW_PIPELINE_SHA="$PINNED" "$HERE/scripts/build-bundle.sh" --from-repo "$R" --no-watcher 2>/dev/null; then
  fail "no bundle folder was accepted"
fi

# With the watchers (needs Go).
if command -v go >/dev/null 2>&1; then
  OUT="$(FOS_STUDIO_BUNDLE_DIR="$TMP/out2" GLASSJAW_PIPELINE_SHA="$PINNED" "$HERE/scripts/build-bundle.sh" --from-repo "$R")"
  LIST="$(tar -tzf "$OUT")"
  for t in linux-amd64 linux-arm64 darwin-arm64 darwin-amd64; do
    printf '%s\n' "$LIST" | grep -q "bin/fos-watcher-$t\$" || fail "no fos-watcher-$t in the bundle"
  done
fi

# Lint every script.
if command -v shellcheck >/dev/null 2>&1; then
  SC=(shellcheck)
elif command -v uvx >/dev/null 2>&1; then
  SC=(uvx --from shellcheck-py shellcheck)
else
  fail "shellcheck isn't installed (brew install shellcheck, or uv for uvx)"
fi
"${SC[@]}" "$HERE"/scripts/*.sh "$HERE"/tests/test_bundle.sh || fail "shellcheck"
echo "test_bundle.sh: ok ($WANT)"
