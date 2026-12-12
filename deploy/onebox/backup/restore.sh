#!/usr/bin/env bash
# FounderOS one box: restore a backup from the bucket (W15-17), the reverse
# of backup.sh. It restores into a NEW database and never touches the live
# one; HOSTING.md, "Restore", says how to swap it in once it checks out.
#
# Usage: restore.sh --identity AGE_KEY_FILE --into NEW_DB [--db founderos]
#                   [--object backups/<db>/<file>.dump.age] [ENV_FILE]
#   --identity  the age private key file (from the password manager; copy it
#               to the box for the restore and delete it afterwards)
#   --into      the database to create and restore into (must not exist)
#   --db        which backup set (founderos or fos_cintel), default founderos
#   --object    one backup; default the newest under backups/<db>/
# Commands (prefixes): FOS_BACKUP_PG_RESTORE, FOS_BACKUP_PSQL; by default the
# postgres container's own, as backup.sh does.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
identity="" into="" db=founderos object="" ENV_FILE="${FOS_ENV_FILE:-/etc/founderos/onebox.env}"
while [ $# -gt 0 ]; do
    case "$1" in
        --identity) identity="$2"; shift 2 ;;
        --into) into="$2"; shift 2 ;;
        --db) db="$2"; shift 2 ;;
        --object) object="$2"; shift 2 ;;
        -*) echo "restore: unknown option $1" >&2; exit 2 ;;
        *) ENV_FILE="$1"; shift ;;
    esac
done
COMPOSE=(docker compose --env-file "$ENV_FILE" -f "$HERE/../compose.yml")

die() { echo "restore: $*" >&2; exit 1; }
[ -r "$ENV_FILE" ] || die "can't read $ENV_FILE"
[ -r "$identity" ] || die "--identity: can't read the age key file"
[[ "$into" =~ ^[a-z_][a-z0-9_]{0,62}$ ]] || die "--into must be a new database name (lowercase letters, digits, _)"
[[ "$db" =~ ^(founderos|fos_cintel)$ ]] || die "--db is founderos or fos_cintel"

read_env() {
    local v
    v=$(grep -E "^$1=" "$ENV_FILE" 2>/dev/null | tail -1 | cut -d= -f2- | tr -d '\r') || true
    case "$v" in \"*\") v=${v#\"}; v=${v%\"} ;; \'*\') v=${v#\'}; v=${v%\'} ;; esac
    printf '%s' "$v"
}
endpoint=$(read_env FOS_S3_ENDPOINT); endpoint=${endpoint%/}
bucket=$(read_env FOS_S3_BUCKET)
region=$(read_env FOS_S3_REGION); [ -n "$region" ] || region=auto
s3() {
    local method="$1" key="$2"; shift 2
    curl -fsS --retry 3 -X "$method" --aws-sigv4 "aws:amz:$region:s3" \
        -K <(printf 'user = "%s:%s"\n' "$(read_env FOS_S3_KEY)" "$(read_env FOS_S3_SECRET)") \
        "$@" "$endpoint/$bucket/$key"
}

if [ -n "${FOS_BACKUP_PG_RESTORE:-}" ]; then read -r -a pg_restore <<<"$FOS_BACKUP_PG_RESTORE"; else pg_restore=("${COMPOSE[@]}" exec -T -u postgres postgres pg_restore); fi
if [ -n "${FOS_BACKUP_PSQL:-}" ]; then read -r -a psql <<<"$FOS_BACKUP_PSQL"; else psql=("${COMPOSE[@]}" exec -T -u postgres postgres psql); fi

if [ -z "$object" ]; then
    # The newest key under backups/<db>/ (the names sort by their UTC stamp).
    object=$(s3 GET "?list-type=2&prefix=backups/$db/" | tr '<' '\n' | sed -n 's/^Key>//p' | grep '\.dump\.age$' | sort | tail -1)
    [ -n "$object" ] || die "no backup under backups/$db/ in the bucket"
fi
[[ "$object" =~ ^backups/$db/[A-Za-z0-9_.-]+\.dump\.age$ ]] || die "--object must be a backups/$db/... .dump.age key"

work=$(mktemp -d "${TMPDIR:-/tmp}/fos-restore.XXXXXX")
trap 'rm -rf "$work"' EXIT
s3 GET "$object" -o "$work/backup.age"
echo "restore: fetched $object"

exists=$("${psql[@]}" -XAtq -v ON_ERROR_STOP=1 --dbname=postgres -c "SELECT 1 FROM pg_database WHERE datname = '$into'")
[ -z "$exists" ] || die "$into already exists; pick a new name"
"${psql[@]}" -Xq -v ON_ERROR_STOP=1 --dbname=postgres -c "CREATE DATABASE \"$into\""
if [ "$db" = founderos ]; then
    # The live database belongs to the migrator (02-roles.sh), and a dump
    # doesn't carry database ownership, so the new one gets the same owner:
    # once swapped in, migrations still run as the ordinary owner. A box made
    # before fos_migrator existed keeps postgres.
    "${psql[@]}" -Xq -v ON_ERROR_STOP=1 --dbname=postgres -v into="$into" <<'SQL'
SELECT format('ALTER DATABASE %I OWNER TO fos_migrator', :'into')
WHERE EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fos_migrator') \gexec
SQL
fi
age --decrypt --identity "$identity" "$work/backup.age" |
    "${pg_restore[@]}" --exit-on-error --single-transaction --no-password --dbname="$into"
echo "restore: $object restored into $into"
"${psql[@]}" -XAtq --dbname="$into" -c "SELECT 'restore: ' || count(*) || ' migrations, newest ' || max(version) FROM schema_migrations" 2>/dev/null || true
