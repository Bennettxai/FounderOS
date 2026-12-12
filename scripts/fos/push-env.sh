#!/usr/bin/env bash
# W14-23: copy FounderOS's Web Push keys (master §8: FOS_PWA_PUSH_* in
# .env.fos, written by make fos-push-keys) into the backend's .env under the
# names upstream reads (VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_CONTACT,
# config_load.go). Upstream's push routes then mount and the notifier sends.
# Keys unset in .env.fos means push stays off: nothing is written.
#
#   . scripts/fos/push-env.sh; fos_sync_push_env <.env.fos> <backend .env>
#   bash scripts/fos/push-env.sh <.env.fos> <backend .env>
#
# It never prints a key, and leaves the backend .env at mode 600.

# fos_push_value FILE NAME prints NAME's value from FILE (empty when unset).
fos_push_value() {
    [ -f "$1" ] || return 0
    sed -nE "s/^(export[[:space:]]+)?$2=[\"']?([^\"']*)[\"']?[[:space:]]*$/\2/p" "$1" | tail -1
}

# fos_push_set FILE NAME VALUE replaces or appends NAME=VALUE.
fos_push_set() {
    local file="$1" name="$2" value="$3" tmp
    tmp="$(mktemp "${file}.push.XXXXXX")"
    chmod 600 "$tmp"
    if [ -f "$file" ]; then
        awk -v n="$name" -v v="$value" 'BEGIN { done = 0 }
            $0 ~ "^(export[ \t]+)?" n "=" { if (!done) { print n "=" v; done = 1 }; next }
            { print }
            END { if (!done) print n "=" v }' "$file" > "$tmp"
    else
        printf '%s=%s\n' "$name" "$value" > "$tmp"
    fi
    mv "$tmp" "$file"
    chmod 600 "$file"
}

fos_sync_push_env() {
    local fos_env="$1" be_env="$2" pub priv contact
    pub="$(fos_push_value "$fos_env" FOS_PWA_PUSH_VAPID_PUBLIC_KEY)"
    priv="$(fos_push_value "$fos_env" FOS_PWA_PUSH_VAPID_PRIVATE_KEY)"
    contact="$(fos_push_value "$fos_env" FOS_PWA_PUSH_CONTACT)"
    if [ -z "$pub" ] || [ -z "$priv" ]; then
        return 0
    fi
    [ "$(fos_push_value "$be_env" VAPID_PUBLIC_KEY)" = "$pub" ] || fos_push_set "$be_env" VAPID_PUBLIC_KEY "$pub"
    [ "$(fos_push_value "$be_env" VAPID_PRIVATE_KEY)" = "$priv" ] || fos_push_set "$be_env" VAPID_PRIVATE_KEY "$priv"
    [ "$(fos_push_value "$be_env" VAPID_CONTACT)" = "$contact" ] || fos_push_set "$be_env" VAPID_CONTACT "$contact"
}

if [ "${BASH_SOURCE[0]}" = "$0" ]; then
    set -euo pipefail
    [ $# -eq 2 ] || { echo "usage: $0 <.env.fos> <backend .env>" >&2; exit 2; }
    fos_sync_push_env "$1" "$2"
fi
