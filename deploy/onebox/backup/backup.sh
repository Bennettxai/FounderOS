#!/usr/bin/env bash
# FounderOS one box: the nightly backup (W15-17). Run by the host's timer
# (fos-backup.timer beside this file), never inside a container.
#
# For each database (founderos, and fos_cintel when the contentlab profile is
# on) it writes a pg_dump custom-format dump, encrypts it with age to
# FOS_BACKUP_AGE_RECIPIENT (a public key: the private key stays off the box),
# and uploads it to the media bucket under backups/<db>/. The bucket's
# lifecycle rule on backups/ expires old ones (HOSTING.md, "Backups"). The
# OptimalEngine volume is covered by the provider's nightly volume snapshot
# (Q-W15-3); point-in-time restore is Gate B (W01-SEC-20).
#
# Nothing unencrypted leaves the pipe: pg_dump's output goes straight into
# age, and only the .age file touches the disk. The bucket key never reaches
# a command line (curl reads it from a pipe).
#
# Usage: backup.sh [ENV_FILE]   (default $FOS_ENV_FILE, then
#        /etc/founderos/onebox.env)
# Settings read from the env file: FOS_BACKUP_AGE_RECIPIENT, FOS_S3_ENDPOINT,
# FOS_S3_BUCKET, FOS_S3_KEY, FOS_S3_SECRET, FOS_S3_REGION,
# CINTEL_INTERNAL_DB_URL.
# How it reaches Postgres (FOS_BACKUP_PG_DUMP, a command prefix): by default
# pg_dump inside the postgres container as the postgres user (peer auth on
# its socket). TestOneBoxBackupRestore points it at a scratch cluster.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ENV_FILE="${1:-${FOS_ENV_FILE:-/etc/founderos/onebox.env}}"
COMPOSE=(docker compose --env-file "$ENV_FILE" -f "$HERE/../compose.yml")

die() { echo "backup: $*" >&2; exit 1; }
[ -r "$ENV_FILE" ] || die "can't read $ENV_FILE"
command -v age >/dev/null || die "age is not installed (apt install age)"
command -v curl >/dev/null || die "curl is not installed"

# read_env KEY: the value of KEY in the env file (last one wins), unquoted.
read_env() {
    local v
    v=$(grep -E "^$1=" "$ENV_FILE" 2>/dev/null | tail -1 | cut -d= -f2- | tr -d '\r') || true
    case "$v" in \"*\") v=${v#\"}; v=${v%\"} ;; \'*\') v=${v#\'}; v=${v%\'} ;; esac
    printf '%s' "$v"
}

recipient=$(read_env FOS_BACKUP_AGE_RECIPIENT)
endpoint=$(read_env FOS_S3_ENDPOINT); endpoint=${endpoint%/}
bucket=$(read_env FOS_S3_BUCKET)
region=$(read_env FOS_S3_REGION)
[[ "$recipient" == age1* ]] || die "FOS_BACKUP_AGE_RECIPIENT is not an age public key (age1...)"
[ -n "$endpoint" ] && [ -n "$bucket" ] || die "FOS_S3_ENDPOINT and FOS_S3_BUCKET must be set"
[ -n "$region" ] || region=auto

# s3 METHOD KEY [curl args...]: one signed request to the bucket. The key
# pair goes to curl on its config pipe, never on the command line.
s3() {
    local method="$1" key="$2"; shift 2
    curl -fsS --retry 3 -X "$method" --aws-sigv4 "aws:amz:$region:s3" \
        -K <(printf 'user = "%s:%s"\n' "$(read_env FOS_S3_KEY)" "$(read_env FOS_S3_SECRET)") \
        "$@" "$endpoint/$bucket/$key"
}

if [ -n "${FOS_BACKUP_PG_DUMP:-}" ]; then
    read -r -a pg_dump <<<"$FOS_BACKUP_PG_DUMP"
else
    pg_dump=("${COMPOSE[@]}" exec -T -u postgres postgres pg_dump)
fi

dbs=(founderos)
[ -n "$(read_env CINTEL_INTERNAL_DB_URL)" ] && dbs+=(fos_cintel)

work=$(mktemp -d "${TMPDIR:-/tmp}/fos-backup.XXXXXX")
trap 'rm -rf "$work"' EXIT
stamp=$(date -u +%Y%m%dT%H%M%SZ)

for db in "${dbs[@]}"; do
    out="$work/$db-$stamp.dump.age"
    "${pg_dump[@]}" --format=custom --compress=6 --dbname="$db" | age --encrypt --recipient "$recipient" --output "$out"
    size=$(wc -c <"$out" | tr -d ' ')
    [ "$size" -gt 200 ] || die "$db: the encrypted dump is only $size bytes"
    head -c 21 "$out" | grep -q '^age-encryption.org/v1' || die "$db: the file isn't age output"
    object="backups/$db/$db-$stamp.dump.age"
    s3 PUT "$object" -H "Content-Type: application/octet-stream" -T "$out" -o /dev/null
    echo "backup: $db -> $object ($size bytes, encrypted)"
done
