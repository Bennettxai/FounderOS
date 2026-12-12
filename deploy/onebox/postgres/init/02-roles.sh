#!/bin/sh
# FounderOS one box (W15-12): the login roles of W01-SEC-03a, created once on
# an empty volume (the image runs /docker-entrypoint-initdb.d/* only then).
# This is the bootstrap step, the only one that runs as the superuser
# (postgres, over the peer socket); the server never logs in as it.
#
#   fos_migrator  the migrator (MIGRATE_DATABASE_URL): not a superuser, no
#                 CREATEROLE, CREATEDB or REPLICATION, a member of no role
#                 (fos_app included: W01, 2026-11-25, migration 166 grants it
#                 only to a migrator that may). It owns the founderos database
#                 (so the public schema), creates and owns every table, and
#                 runs the migrations at boot. It has BYPASSRLS, the one
#                 attribute it keeps from the superuser it replaces: the
#                 SECURITY DEFINER functions run as the owner and read across
#                 workspaces by design (an invite by its token, a session by
#                 its hash), and data migrations update every workspace's rows;
#                 under forced RLS a plain owner would see none of them. An
#                 owner may lift RLS on its own tables anyway, so this gives it
#                 nothing it doesn't already hold; what it loses is the
#                 superuser's reach (COPY ... PROGRAM, other databases, roles)
#   bos_app       upstream BusinessOS (DATABASE_URL): LOGIN, NOINHERIT, no
#                 superuser, no BYPASSRLS
#   fos_app       FounderOS (FOS_DATABASE_URL): the same, a member of no role
#
# Each password is read from its DSN in the env file, so the file is the one
# place it lives. Migration 220 applies the grants and policies when the
# server first boots, exactly as scripts/fos/db-roles leaves a dev cluster;
# the role defaults it needs are set here, because only a superuser (or a
# CREATEROLE role with ADMIN on fos_app) may set them.
#
# With CINTEL_INTERNAL_DB_URL set (the contentlab profile, W15-15) it also
# creates the fos_cintel database and Content Lab's own NOBYPASSRLS login
# (research 06 §1.7).
#
# The socket is peer-authenticated for the postgres user only, and every
# network login is SCRAM (compose.yml, POSTGRES_INITDB_ARGS). Never prints a
# password. Also run by TestOneBoxLoopback against a scratch cluster, with
# PSQL pointing at it.
set -eu

PSQL="${PSQL:-psql -v ON_ERROR_STOP=1 --username postgres --no-password}"
DB="${POSTGRES_DB:-founderos}"

die() { echo "02-roles: $*" >&2; exit 1; }

# url_user / url_pass print a postgres URL's user and password.
url_user() { s="${1#*://}"; s="${s%%@*}"; printf '%s' "${s%%:*}"; }
url_pass() { s="${1#*://}"; s="${s%%@*}"; case "$s" in *:*) printf '%s' "${s#*:}" ;; esac; }
url_db() { s="${1#*://}"; s="${s#*/}"; printf '%s' "${s%%\?*}"; }

check_login() { # name dsn role
    [ -n "$2" ] || die "$1 is not set"
    [ "$(url_user "$2")" = "$3" ] || die "$1 must log in as $3"
    pw=$(url_pass "$2")
    [ ${#pw} -ge 24 ] || die "$1's password is shorter than 24 characters"
    case "$pw" in *[!A-Za-z0-9_-]*) die "$1's password must be letters, digits, _ or - (no URL escaping)" ;; esac
}

check_login MIGRATE_DATABASE_URL "${MIGRATE_DATABASE_URL:-}" fos_migrator
check_login DATABASE_URL "${DATABASE_URL:-}" bos_app
check_login FOS_DATABASE_URL "${FOS_DATABASE_URL:-}" fos_app
mig_pw=$(url_pass "$MIGRATE_DATABASE_URL")
bos_pw=$(url_pass "$DATABASE_URL")
fos_pw=$(url_pass "$FOS_DATABASE_URL")

$PSQL --dbname "$DB" -q -v db="$DB" -v mig_pw="$mig_pw" -v fos_pw="$fos_pw" -v bos_pw="$bos_pw" >/dev/null <<'SQL'
SET password_encryption = 'scram-sha-256';
SELECT 'CREATE ROLE fos_migrator LOGIN NOSUPERUSER BYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION'
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fos_migrator') \gexec
SELECT 'CREATE ROLE fos_app LOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION'
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fos_app') \gexec
SELECT 'CREATE ROLE bos_app LOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION'
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'bos_app') \gexec
ALTER ROLE fos_migrator LOGIN NOSUPERUSER BYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD :'mig_pw';
ALTER ROLE fos_app LOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD :'fos_pw';
ALTER ROLE bos_app LOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD :'bos_pw';
ALTER ROLE fos_app SET app.workspace_id = '';
ALTER ROLE fos_app SET app.user_id = '';
ALTER ROLE fos_app SET app.machine_id = '';
-- The migrator owns the database, and so the public schema
-- (pg_database_owner), where it creates every table.
ALTER DATABASE :"db" OWNER TO fos_migrator;
REVOKE ALL ON DATABASE postgres FROM PUBLIC;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
SQL
echo "02-roles: fos_migrator (the owner), fos_app and bos_app are logins on $DB (SCRAM)"

if [ -n "${CINTEL_INTERNAL_DB_URL:-}" ]; then
    check_login CINTEL_INTERNAL_DB_URL "$CINTEL_INTERNAL_DB_URL" fos_internal
    [ "$(url_db "$CINTEL_INTERNAL_DB_URL")" = fos_cintel ] || die "CINTEL_INTERNAL_DB_URL must name the fos_cintel database"
    int_pw=$(url_pass "$CINTEL_INTERNAL_DB_URL")
    $PSQL --dbname "$DB" -q -v int_pw="$int_pw" >/dev/null <<'SQL'
SET password_encryption = 'scram-sha-256';
SELECT 'CREATE DATABASE fos_cintel' WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = 'fos_cintel') \gexec
SELECT 'CREATE ROLE fos_internal LOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION'
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fos_internal') \gexec
ALTER ROLE fos_internal LOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD :'int_pw';
REVOKE ALL ON DATABASE fos_cintel FROM PUBLIC;
GRANT CONNECT ON DATABASE fos_cintel TO fos_internal;
SQL
    $PSQL --dbname fos_cintel -q -c 'CREATE EXTENSION IF NOT EXISTS pgcrypto' >/dev/null
    echo "02-roles: fos_cintel and its fos_internal login (NOBYPASSRLS) are ready"
fi
