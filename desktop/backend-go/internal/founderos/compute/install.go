package compute

import "strings"

// installScript is GET /api/v1/fos-worker/install.sh (§6.4 step 3). It holds
// no secret: it asks for the machine token with echo off (stty -echo, the
// POSIX form of read -s) from the terminal, so the token never lands in
// shell history or in the piped script. It writes worker.json (mode 0600)
// and the LaunchAgent, then bootstraps it.
const installScript = `#!/bin/sh
# FounderOS watcher install (spec/modules/M06-compute.md 6.4).
# This file holds no secret. It asks for the machine token FounderOS showed
# you once, with echo off, so the token never lands in your shell history.
set -eu

API_URL="${FOS_API_URL:-__API_URL__}"
LABEL="com.founderos.watcher"
DIR="$HOME/Library/Application Support/FounderOS"
CONFIG="$DIR/worker.json"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"

if [ "$(uname -s)" != "Darwin" ]; then
  echo "This installs the FounderOS watcher on a Mac."
  exit 1
fi

printf "Paste the machine token from FounderOS (it won't show): " > /dev/tty
stty -echo < /dev/tty
IFS= read -r TOKEN < /dev/tty || true
stty echo < /dev/tty
printf "\n" > /dev/tty

case "$TOKEN" in
  fosw_*) ;;
  *) echo "That isn't a FounderOS machine token (they start with fosw_)."; exit 1 ;;
esac

umask 077
mkdir -p "$DIR/bin"
printf '{"api_url":"%s","token":"%s"}\n' "$API_URL" "$TOKEN" > "$CONFIG"
chmod 600 "$CONFIG"
TOKEN=""

BIN="$DIR/bin/fos-watcher"
if [ ! -x "$BIN" ]; then
  if command -v fos-watcher >/dev/null 2>&1; then
    BIN="$(command -v fos-watcher)"
  else
    echo "Saved the token to $CONFIG."
    echo "The watcher program isn't on this Mac yet. Build it from the FounderOS repo:"
    echo "  cd workers/studio && go build -o \"$DIR/bin/fos-watcher\" ./cmd/fos-watcher"
    echo "then run this script again."
    exit 0
  fi
fi

mkdir -p "$HOME/Library/LaunchAgents"
cat > "$PLIST" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array><string>$BIN</string><string>--config</string><string>$CONFIG</string></array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>StandardOutPath</key><string>$DIR/watcher.log</string>
  <key>StandardErrorPath</key><string>$DIR/watcher.log</string>
</dict>
</plist>
PLIST

launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$PLIST"
echo "The FounderOS watcher is running. Its first heartbeat reaches FounderOS within 15 seconds."
`

// InstallScript renders the script with the API's address (not a secret).
func InstallScript(apiURL string) string {
	apiURL = strings.Map(func(r rune) rune {
		if r == '"' || r == '\\' || r == '$' || r == '`' || r < 0x20 {
			return -1
		}
		return r
	}, apiURL)
	return strings.Replace(installScript, "__API_URL__", apiURL, 1)
}
