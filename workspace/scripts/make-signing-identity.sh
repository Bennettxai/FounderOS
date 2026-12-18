#!/bin/bash
# One time per Mac: a local signing identity for the FounderOS desktop app.
#
# Why: an ad hoc signature is different on every build, so macOS treats each
# rebuild as a new app and asks again for Desktop, Documents and the rest, and
# a Full Disk Access switch silently stops working. Signed with this identity,
# every build is the same app to macOS and keeps its permissions.
# forge.config.ts uses the identity whenever the keychain below exists.
#
# It is a self-signed certificate for this Mac only. It does not make the app
# installable on other Macs (that still needs a Developer ID).
set -euo pipefail

NAME="FounderOS Local Signing"                      # scripts/package-native.ts: SIGNING_IDENTITY
DIR="$HOME/.founderos-workspace/signing"
KC="$DIR/desktop-signing.keychain-db"               # scripts/package-native.ts: signingKeychain

umask 077
mkdir -p "$DIR"

if [ ! -e "$KC" ]; then
  TMP="$(mktemp -d)"
  trap 'rm -rf "$TMP"' EXIT
  cat > "$TMP/cert.cnf" <<EOF
[req]
distinguished_name = dn
x509_extensions = ext
prompt = no
[dn]
CN = $NAME
[ext]
basicConstraints = critical, CA:false
keyUsage = critical, digitalSignature
extendedKeyUsage = critical, codeSigning
EOF
  # The system LibreSSL on purpose: a keychain imports its PKCS#12 files as they
  # are, while OpenSSL 3 needs -legacy for that.
  /usr/bin/openssl req -x509 -newkey rsa:2048 -nodes -days 7300 -config "$TMP/cert.cnf" \
    -keyout "$TMP/key.pem" -out "$DIR/cert.pem" 2>/dev/null
  /usr/bin/openssl pkcs12 -export -inkey "$TMP/key.pem" -in "$DIR/cert.pem" -name "$NAME" \
    -passout pass:x -out "$TMP/id.p12"
  # Its own keychain file with an empty password, so the login keychain is not
  # touched and the build can open it without asking. Anything running as this
  # user could sign with it, which is also true of a key that codesign may use
  # without asking in the login keychain.
  security create-keychain -p "" "$KC"
  security set-keychain-settings "$KC"
  security unlock-keychain -p "" "$KC"
  security import "$TMP/id.p12" -k "$KC" -P x -T /usr/bin/codesign >/dev/null
  security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "" "$KC" >/dev/null
fi

# codesign only finds an identity in a keychain on the search list, even with
# --keychain. Add ours and keep every entry that is already there.
LIST=()
while IFS= read -r line; do
  line="${line#"${line%%[![:space:]]*}"}"; line="${line#\"}"; line="${line%\"}"
  [ -n "$line" ] && LIST+=("$line")
done < <(security list-keychains -d user)
# An empty list means "the login keychain"; writing only ours would drop it.
[ ${#LIST[@]} -eq 0 ] && LIST=("$HOME/Library/Keychains/login.keychain-db")
case "$(printf '%s\n' "${LIST[@]}")" in
  *"$KC"*) ;;
  *) security list-keychains -d user -s "${LIST[@]}" "$KC" ;;
esac

security unlock-keychain -p "" "$KC"
if ! security find-identity -v -p codesigning "$KC" | grep -q "$NAME"; then
  # codesign refuses a certificate macOS does not trust for code signing.
  echo "macOS now asks for Touch ID or your Mac password, to trust \"$NAME\" for code signing."
  security add-trusted-cert -r trustRoot -p codeSign -k "$KC" "$DIR/cert.pem"
fi

if security find-identity -v -p codesigning "$KC" | grep -q "$NAME"; then
  echo "Ready: builds are signed as \"$NAME\"."
else
  echo "Not ready: \"$NAME\" is not trusted for code signing. Run this script again." >&2
  exit 1
fi
