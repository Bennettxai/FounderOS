#!/usr/bin/env bash
# canopy-db.sh (W13-25): Canopy's own database and login on the existing
# Postgres, kept apart from FounderOS's.
#
#   role canopy_app   LOGIN, NOSUPERUSER, NOBYPASSRLS, NOCREATEROLE, NOCREATEDB,
#                     NOREPLICATION, member of no role (never fos_app, bos_app
#                     or the migrator)
#   database canopy   owned by canopy_app, with vector, citext and pg_trgm
#                     (created here as the superuser: vector isn't a trusted
#                     extension, so the owner can't create it itself)
#
# Isolation both ways, with CONNECT:
#   - canopy_app can't connect to FounderOS's database. CONNECT there is
#     usually granted to PUBLIC, and revoking it from canopy_app alone would
#     change nothing. So every login role that exists today (other than
#     canopy_app) and the database owner get CONNECT by name first, then
#     PUBLIC loses it, then canopy_app does. Nobody who connects today loses
#     access; a role created later needs its own GRANT CONNECT.
#   - Only canopy_app (and superusers) can connect to canopy: PUBLIC loses
#     CONNECT there too.
#
# It is a script, not a FounderOS migration, because CREATE DATABASE can't run
# inside a migration's transaction. Idempotent: a rerun changes nothing.
#
# Usage: scripts/fos/canopy-db.sh            create or fix
#        scripts/fos/canopy-db.sh --reset    drop and recreate canopy (all of
#                                            Canopy's sessions go; the role stays)
#        scripts/fos/canopy-db.sh --check    report only, change nothing
#
# Environment (defaults are the dev stack's Postgres):
#   CANOPY_PG_HOST       127.0.0.1
#   CANOPY_PG_PORT       25432
#   CANOPY_PG_SUPERUSER  postgres
#   CANOPY_DB_NAME       canopy
#   CANOPY_DB_ROLE       canopy_app
#   CANOPY_DB_PASSWORD   unset: no password is set (the dev cluster trusts
#                        loopback logins, scripts/dev-local.sh); set it to give
#                        canopy_app one. Never printed.
#   FOS_DB_NAME          businessos_dev (FounderOS's database)
#   BUSINESSOS_PG_BIN    /opt/homebrew/opt/postgresql@18/bin
set -euo pipefail

MODE=apply
case "${1:-}" in
    --reset) MODE=reset ;;
    --check) MODE=check ;;
    "") ;;
    -h|--help) sed -n '2,40p' "$0"; exit 0 ;;
    *) echo "canopy-db: unknown option $1 (use --reset or --check)" >&2; exit 2 ;;
esac

PG_HOST="${CANOPY_PG_HOST:-127.0.0.1}"
PG_PORT="${CANOPY_PG_PORT:-25432}"
PG_SUPER="${CANOPY_PG_SUPERUSER:-postgres}"
DB="${CANOPY_DB_NAME:-canopy}"
ROLE="${CANOPY_DB_ROLE:-canopy_app}"
FOS_DB="${FOS_DB_NAME:-businessos_dev}"
PG_BIN="${BUSINESSOS_PG_BIN:-/opt/homebrew/opt/postgresql@18/bin}"
PSQL="$PG_BIN/psql"
[ -x "$PSQL" ] || PSQL="$(command -v psql || true)"

die() { echo "canopy-db: $*" >&2; exit 1; }
[ -n "$PSQL" ] || die "psql not found (set BUSINESSOS_PG_BIN)"

# The password step uses \getenv, new in psql 15. Checked before anything
# changes, so an old psql can't leave the role half done.
MIN_PSQL_FOR_PASSWORD=15
# "psql (PostgreSQL) 18.1 (Homebrew)" -> 18; nothing when it doesn't parse.
psql_major() { [[ "$1" =~ \(PostgreSQL\)\ ([0-9]+) ]] && echo "${BASH_REMATCH[1]}"; }
if [ -n "${CANOPY_DB_PASSWORD:-}" ]; then
    psql_version=$("$PSQL" --version 2>/dev/null || true)
    psql_major_version=$(psql_major "$psql_version" || true)
    [ "${psql_major_version:-0}" -ge "$MIN_PSQL_FOR_PASSWORD" ] ||
        die "psql $MIN_PSQL_FOR_PASSWORD or newer is needed to set CANOPY_DB_PASSWORD (found ${psql_version:-no version}); set BUSINESSOS_PG_BIN"
fi

ident_ok() { [[ "$1" =~ ^[a-z_][a-z0-9_]{0,62}$ ]]; }
ident_ok "$DB" || die "CANOPY_DB_NAME must be a plain lower-case name"
ident_ok "$ROLE" || die "CANOPY_DB_ROLE must be a plain lower-case name"
ident_ok "$FOS_DB" || die "FOS_DB_NAME must be a plain lower-case name"
[ "$DB" != "$FOS_DB" ] || die "Canopy's database can't be FounderOS's ($FOS_DB)"
case "$ROLE" in fos_app|bos_app|postgres) die "CANOPY_DB_ROLE can't be $ROLE" ;; esac

# psql as the superuser; ON_ERROR_STOP so a failure stops the script.
sql() {
    local db="$1"; shift
    PGCONNECT_TIMEOUT=5 "$PSQL" -X -q -v ON_ERROR_STOP=1 -h "$PG_HOST" -p "$PG_PORT" -U "$PG_SUPER" -d "$db" "$@"
}
val() { sql "$1" -At -c "$2"; }

val postgres "SELECT 1" >/dev/null 2>&1 || die "can't reach Postgres at $PG_HOST:$PG_PORT as $PG_SUPER"

role_exists() { [ "$(val postgres "SELECT count(*) FROM pg_roles WHERE rolname = '$ROLE'")" = 1 ]; }
db_exists() { [ "$(val postgres "SELECT count(*) FROM pg_database WHERE datname = '$1'")" = 1 ]; }

report() {
    if ! role_exists; then echo "canopy-db: role $ROLE: missing"; return 1; fi
    local attrs members
    attrs=$(val postgres "SELECT concat_ws(' ', CASE WHEN rolcanlogin THEN 'login' END, CASE WHEN rolsuper THEN 'SUPERUSER' END, CASE WHEN rolbypassrls THEN 'BYPASSRLS' END, CASE WHEN rolcreaterole THEN 'CREATEROLE' END, CASE WHEN rolcreatedb THEN 'CREATEDB' END, CASE WHEN rolreplication THEN 'REPLICATION' END) FROM pg_roles WHERE rolname = '$ROLE'")
    members=$(val postgres "SELECT coalesce(string_agg(g.rolname, ','), 'none') FROM pg_auth_members m JOIN pg_roles r ON r.oid = m.member JOIN pg_roles g ON g.oid = m.roleid WHERE r.rolname = '$ROLE'")
    echo "canopy-db: role $ROLE: $attrs; member of: $members"
    if db_exists "$DB"; then
        echo "canopy-db: database $DB: owner $(val postgres "SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname = '$DB'"), extensions $(val "$DB" "SELECT string_agg(extname, ',' ORDER BY extname) FROM pg_extension WHERE extname IN ('vector','citext','pg_trgm')")"
    else
        echo "canopy-db: database $DB: missing"
    fi
    if db_exists "$FOS_DB"; then
        echo "canopy-db: $ROLE may connect to $FOS_DB: $(val postgres "SELECT has_database_privilege('$ROLE', '$FOS_DB', 'CONNECT')")"
    else
        echo "canopy-db: FounderOS database $FOS_DB: not on this server (nothing to revoke)"
    fi
}

if [ "$MODE" = check ]; then
    report
    exit $?
fi

# 1. The role. ALTER ROLE every time, so a hand-made role is fixed too.
if ! role_exists; then
    sql postgres -c "CREATE ROLE $ROLE LOGIN"
    echo "canopy-db: created role $ROLE"
fi
sql postgres -c "ALTER ROLE $ROLE LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB NOREPLICATION NOINHERIT"
# Never a member of any role (fos_app, bos_app, the migrator or anything else).
for g in $(val postgres "SELECT g.rolname FROM pg_auth_members m JOIN pg_roles r ON r.oid = m.member JOIN pg_roles g ON g.oid = m.roleid WHERE r.rolname = '$ROLE'"); do
    sql postgres -c "REVOKE \"$g\" FROM $ROLE"
    echo "canopy-db: removed $ROLE from role $g"
done
if [ -n "${CANOPY_DB_PASSWORD:-}" ]; then
    # psql reads it from its environment (\getenv) and the SQL comes on stdin,
    # so the password is in no argv (ps). The SETs first turn off the server's
    # statement logging for this session (log_min_error_statement would
    # otherwise log a failed ALTER in full) and hide it from pg_stat_activity.
    printf '%s\n' \
        "SET log_statement = 'none';" \
        'SET log_min_error_statement = panic;' \
        'SET log_min_duration_statement = -1;' \
        'SET track_activities = off;' \
        '\getenv pw CANOPY_DB_PASSWORD' \
        "ALTER ROLE $ROLE PASSWORD :'pw';" |
        CANOPY_DB_PASSWORD="$CANOPY_DB_PASSWORD" sql postgres >/dev/null
fi

# 2. The database (dropped first with --reset).
if [ "$MODE" = reset ] && db_exists "$DB"; then
    sql postgres -c "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '$DB' AND pid <> pg_backend_pid()" >/dev/null
    sql postgres -c "DROP DATABASE $DB"
    echo "canopy-db: dropped database $DB (--reset)"
fi
if ! db_exists "$DB"; then
    sql postgres -c "CREATE DATABASE $DB OWNER $ROLE ENCODING 'UTF8' TEMPLATE template0"
    echo "canopy-db: created database $DB"
fi
sql postgres -c "ALTER DATABASE $DB OWNER TO $ROLE"
sql "$DB" -c "CREATE EXTENSION IF NOT EXISTS vector" -c "CREATE EXTENSION IF NOT EXISTS citext" -c "CREATE EXTENSION IF NOT EXISTS pg_trgm"
sql "$DB" -c "ALTER SCHEMA public OWNER TO $ROLE"
# Only canopy_app (and superusers) may connect to Canopy's database.
sql postgres -c "REVOKE CONNECT, TEMPORARY ON DATABASE $DB FROM PUBLIC" -c "GRANT CONNECT, TEMPORARY ON DATABASE $DB TO $ROLE"

# 3. No CONNECT on FounderOS's database. Keep today's access for everyone
# else by granting it by name before PUBLIC loses it.
if db_exists "$FOS_DB"; then
    owner=$(val postgres "SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname = '$FOS_DB'")
    public_connect=$(val postgres "SELECT EXISTS (SELECT 1 FROM pg_database d, aclexplode(coalesce(d.datacl, acldefault('d', d.datdba))) a WHERE d.datname = '$FOS_DB' AND a.grantee = 0 AND a.privilege_type = 'CONNECT')")
    if [ "$public_connect" = t ]; then
        kept=0
        for r in "$owner" $(val postgres "SELECT rolname FROM pg_roles WHERE rolcanlogin AND rolname <> '$ROLE' AND rolname !~ '^pg_' ORDER BY rolname"); do
            sql postgres -c "GRANT CONNECT ON DATABASE $FOS_DB TO \"$r\""
            kept=$((kept + 1))
        done
        sql postgres -c "REVOKE CONNECT ON DATABASE $FOS_DB FROM PUBLIC"
        echo "canopy-db: $FOS_DB: CONNECT moved from PUBLIC to its $kept existing login roles by name"
    fi
    sql postgres -c "REVOKE ALL ON DATABASE $FOS_DB FROM $ROLE"
    [ "$(val postgres "SELECT has_database_privilege('$ROLE', '$FOS_DB', 'CONNECT')")" = f ] ||
        die "$ROLE can still connect to $FOS_DB"
fi

report
