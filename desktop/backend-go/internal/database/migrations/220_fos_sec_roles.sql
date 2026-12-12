-- FounderOS 2.1 W01 (SEC-02b, SEC-03a to SEC-03d): separate login roles, the
-- install operator and the sign-up gate.
--
-- Before this, the server logged in as the table owner (a superuser in dev)
-- and ran `SET LOCAL ROLE fos_app` per transaction. Migration 166 granted
-- fos_app to the login role, so any SQL could `RESET ROLE` back to the owner
-- and read past RLS (research 06 F-06). Now there are three logins:
--
--   the migrator  owns every table and runs migrations (MIGRATE_DATABASE_URL);
--   bos_app       upstream BusinessOS (DATABASE_URL): table grants on every
--                 non-fos_ table, no fos_ table, no RLS bypass;
--   fos_app       FounderOS (FOS_DATABASE_URL): LOGIN, NOINHERIT, a member of
--                 no role, so RESET ROLE lands on fos_app itself.
--
-- scripts/fos/db-roles sets the passwords and writes the three DSNs. This
-- migration only sets what every database on the cluster needs; role
-- attributes are changed only when they differ, so a migrator without
-- CREATEROLE works once db-roles has run.

DO $$
DECLARE
    r record;
BEGIN
    -- bos_app: upstream's login.
    SELECT rolsuper, rolbypassrls, rolcreaterole, rolcreatedb, rolreplication, rolinherit, rolcanlogin
      INTO r FROM pg_roles WHERE rolname = 'bos_app';
    IF NOT FOUND THEN
        CREATE ROLE bos_app LOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION;
    ELSIF r.rolsuper OR r.rolbypassrls OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication OR r.rolinherit OR NOT r.rolcanlogin THEN
        ALTER ROLE bos_app LOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION;
    END IF;

    -- fos_app: FounderOS's login (it was NOLOGIN, reached by SET ROLE).
    SELECT rolsuper, rolbypassrls, rolcreaterole, rolcreatedb, rolreplication, rolinherit, rolcanlogin
      INTO r FROM pg_roles WHERE rolname = 'fos_app';
    IF r.rolsuper OR r.rolbypassrls OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication OR r.rolinherit OR NOT r.rolcanlogin THEN
        ALTER ROLE fos_app LOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION;
    END IF;

    -- A missing scope reads as '' (fail closed: the policies cast
    -- nullif(...,'') and match no row). Set per role, so only fos_app logins
    -- get them.
    IF NOT EXISTS (
        SELECT 1 FROM pg_db_role_setting s
        WHERE s.setrole = 'fos_app'::regrole AND s.setdatabase = 0
          AND s.setconfig @> ARRAY['app.workspace_id=', 'app.user_id=', 'app.machine_id=']
    ) THEN
        ALTER ROLE fos_app SET app.workspace_id = '';
        ALTER ROLE fos_app SET app.user_id = '';
        ALTER ROLE fos_app SET app.machine_id = '';
    END IF;

    -- fos_app and bos_app are members of nothing.
    FOR r IN
        SELECT g.rolname AS grp, u.rolname AS member
        FROM pg_auth_members m
        JOIN pg_roles g ON g.oid = m.roleid
        JOIN pg_roles u ON u.oid = m.member
        WHERE u.rolname IN ('fos_app', 'bos_app')
    LOOP
        EXECUTE format('REVOKE %I FROM %I', r.grp, r.member);
    END LOOP;

    -- The migrator no longer reaches fos_app (migration 166 granted it).
    IF EXISTS (
        SELECT 1 FROM pg_auth_members m
        WHERE m.roleid = 'fos_app'::regrole
          AND m.member = (SELECT oid FROM pg_roles WHERE rolname = current_user)
    ) THEN
        EXECUTE format('REVOKE fos_app FROM %I', current_user);
    END IF;
END $$;

-- ---- bos_app: every upstream table, no fos_ table ----

GRANT USAGE ON SCHEMA public TO bos_app;
DO $$
DECLARE
    t record;
BEGIN
    FOR t IN
        SELECT c.oid::regclass AS tbl, c.relname, c.relkind
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S')
    LOOP
        IF t.relname LIKE 'fos\_%' THEN
            EXECUTE format('REVOKE ALL ON %s FROM bos_app', t.tbl);
        ELSIF t.relkind = 'S' THEN
            EXECUTE format('GRANT USAGE, SELECT, UPDATE ON SEQUENCE %s TO bos_app', t.tbl);
        ELSIF t.relname = 'schema_migrations' THEN
            EXECUTE format('GRANT SELECT ON %s TO bos_app', t.tbl);
        ELSE
            EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %s TO bos_app', t.tbl);
        END IF;
    END LOOP;
END $$;
-- Tables the migrator creates later (upstream migrations) reach bos_app too.
-- A later fos_ table is taken back by fos_apply_tenancy below, and
-- TestRoleCatalog fails any fos_ table bos_app can read.
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO bos_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT, UPDATE ON SEQUENCES TO bos_app;

-- fos_apply_tenancy (migration 166) now also keeps bos_app off the table.
CREATE OR REPLACE FUNCTION fos_apply_tenancy(tbl regclass, append_only boolean DEFAULT false)
RETURNS void
LANGUAGE plpgsql
AS $fn$
DECLARE
    seq regclass;
BEGIN
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', tbl);
    IF NOT EXISTS (
        SELECT 1 FROM pg_policy WHERE polrelid = tbl AND polname = 'fos_workspace_isolation'
    ) THEN
        EXECUTE format(
            'CREATE POLICY fos_workspace_isolation ON %s
                USING (workspace_id = nullif(current_setting(''app.workspace_id'', true), '''')::uuid)
                WITH CHECK (workspace_id = nullif(current_setting(''app.workspace_id'', true), '''')::uuid)',
            tbl);
    END IF;
    IF append_only THEN
        EXECUTE format('GRANT SELECT, INSERT ON %s TO fos_app', tbl);
    ELSE
        EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %s TO fos_app', tbl);
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'bos_app') THEN
        EXECUTE format('REVOKE ALL ON %s FROM bos_app', tbl);
    END IF;
    FOR seq IN
        SELECT d.objid::regclass
        FROM pg_depend d
        JOIN pg_class c ON c.oid = d.objid AND c.relkind = 'S'
        WHERE d.refobjid = tbl AND d.deptype IN ('a', 'i')
    LOOP
        EXECUTE format('GRANT USAGE, SELECT ON SEQUENCE %s TO fos_app', seq);
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'bos_app') THEN
            EXECUTE format('REVOKE ALL ON SEQUENCE %s FROM bos_app', seq);
        END IF;
    END LOOP;
END
$fn$;
REVOKE ALL ON FUNCTION fos_apply_tenancy(regclass, boolean) FROM PUBLIC;

-- ---- fos_app sees only its workspace's members and users (SEC-03d) ----
--
-- RLS is enabled, not forced, on two upstream tables, so the owner (the
-- migrator and the SECURITY DEFINER functions it owns) is unaffected. fos_app
-- sees the current workspace's member rows, and the users who are members or
-- owner of it, plus itself. bos_app keeps every row. Any other role sees none.

ALTER TABLE workspace_members ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS fos_app_workspace_members ON workspace_members;
CREATE POLICY fos_app_workspace_members ON workspace_members FOR SELECT TO fos_app
    USING (workspace_id = nullif(current_setting('app.workspace_id', true), '')::uuid);
DROP POLICY IF EXISTS bos_app_all ON workspace_members;
CREATE POLICY bos_app_all ON workspace_members TO bos_app USING (true) WITH CHECK (true);

ALTER TABLE "user" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS fos_app_workspace_users ON "user";
CREATE POLICY fos_app_workspace_users ON "user" FOR SELECT TO fos_app
    USING (
        id = nullif(current_setting('app.user_id', true), '')
        OR id IN (SELECT wm.user_id FROM workspace_members wm
                  WHERE wm.workspace_id = nullif(current_setting('app.workspace_id', true), '')::uuid)
        OR id IN (SELECT w.owner_id FROM workspaces w
                  WHERE w.id = nullif(current_setting('app.workspace_id', true), '')::uuid)
    );
DROP POLICY IF EXISTS bos_app_all ON "user";
CREATE POLICY bos_app_all ON "user" TO bos_app USING (true) WITH CHECK (true);

-- RequireWorkspace's membership lookup runs before any workspace scope
-- exists, so it can't read workspace_members as fos_app. This answers for one
-- (workspace, user) pair: whether the workspace exists, owner, member row,
-- role, role_name and status. Nothing about anyone else.
CREATE OR REPLACE FUNCTION fos_member_role(ws uuid, uid text)
RETURNS TABLE (workspace_exists boolean, is_owner boolean, is_member boolean, role text, role_name text, status text)
LANGUAGE sql SECURITY DEFINER STABLE SET search_path = public, pg_temp AS $fn$
    SELECT true, w.owner_id = uid, wm.id IS NOT NULL, wm.role::text, wm.role_name::text, wm.status::text
    FROM workspaces w
    LEFT JOIN workspace_members wm ON wm.workspace_id = w.id AND wm.user_id = uid
    WHERE w.id = ws
$fn$;
REVOKE ALL ON FUNCTION fos_member_role(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fos_member_role(uuid, text) TO fos_app;

-- ---- the install operator (SEC-02b, SEC-07a) ----
--
-- One row: the account that set this install up. It is the only account that
-- may use local operator mode (a host shell from Electron on loopback) and
-- the MIOSA import (SEC-12c). The first sign-up on an empty install claims it
-- (fos_signup_allowed); the trigger below binds the account once it exists.
-- No app role has any privilege on it; only the definer functions read it.
CREATE TABLE IF NOT EXISTS fos_install_operator (
    singleton    boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    user_id      varchar(255) UNIQUE REFERENCES "user"(id) ON DELETE CASCADE,
    claim_email  text CHECK (claim_email IS NULL OR claim_email = lower(claim_email)),
    set_at       timestamptz NOT NULL DEFAULT now(),
    CHECK (user_id IS NOT NULL OR claim_email IS NOT NULL)
);
ALTER TABLE fos_install_operator ENABLE ROW LEVEL SECURITY;
ALTER TABLE fos_install_operator FORCE ROW LEVEL SECURITY;
REVOKE ALL ON fos_install_operator FROM PUBLIC;
REVOKE ALL ON fos_install_operator FROM fos_app;
REVOKE ALL ON fos_install_operator FROM bos_app;
-- Forced RLS binds the owner too; this policy lets the owner (and so its
-- definer functions) use the table when the migrator isn't a superuser.
DO $$
BEGIN
    EXECUTE 'DROP POLICY IF EXISTS fos_install_operator_owner ON fos_install_operator';
    EXECUTE format('CREATE POLICY fos_install_operator_owner ON fos_install_operator TO %I USING (true) WITH CHECK (true)', current_user);
END $$;

-- An install that already has accounts: the earliest one is the operator.
DO $$
DECLARE
    who record;
BEGIN
    IF NOT EXISTS (SELECT 1 FROM fos_install_operator) THEN
        SELECT id, email INTO who FROM "user" ORDER BY "createdAt" NULLS LAST, id LIMIT 1;
        IF FOUND THEN
            INSERT INTO fos_install_operator (user_id, claim_email) VALUES (who.id, lower(who.email));
            RAISE NOTICE 'FounderOS: install operator set to the earliest account, %. Check this is the owner (W01-SEC-02b).', who.email;
        END IF;
    END IF;
END $$;

-- Binds the operator when its account is created: the claimed email, or,
-- when nothing was claimed (an account made outside email sign-up, such as
-- Google sign-in), the install's only account. A later account never becomes
-- the operator, even if the operator's account is deleted.
CREATE OR REPLACE FUNCTION fos_bind_install_operator() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
BEGIN
    UPDATE fos_install_operator SET user_id = NEW.id, set_at = now()
    WHERE user_id IS NULL AND claim_email = lower(NEW.email);
    IF NOT FOUND AND NOT EXISTS (SELECT 1 FROM "user" WHERE id <> NEW.id) THEN
        INSERT INTO fos_install_operator (user_id, claim_email) VALUES (NEW.id, lower(NEW.email))
        ON CONFLICT DO NOTHING;
    END IF;
    RETURN NEW;
END
$fn$;
REVOKE ALL ON FUNCTION fos_bind_install_operator() FROM PUBLIC;
DROP TRIGGER IF EXISTS fos_bind_install_operator ON "user";
CREATE TRIGGER fos_bind_install_operator AFTER INSERT ON "user"
    FOR EACH ROW EXECUTE FUNCTION fos_bind_install_operator();

CREATE OR REPLACE FUNCTION fos_is_operator(uid text) RETURNS boolean
LANGUAGE sql SECURITY DEFINER STABLE SET search_path = public, pg_temp AS $fn$
    SELECT uid IS NOT NULL AND uid <> '' AND EXISTS (SELECT 1 FROM fos_install_operator WHERE user_id = uid)
$fn$;
REVOKE ALL ON FUNCTION fos_is_operator(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fos_is_operator(text) TO fos_app;

-- fos_signup_allowed is the invite-only sign-up gate (FOS_SIGNUP=invite).
-- It returns 'first' for the first account on an empty install (and claims
-- the operator row for that email, so one of two racing sign-ups wins),
-- 'invite' for a live fos_invites token whose email (when bound) matches, and
-- '' otherwise. It only validates; /fos/invites/redeem still consumes the
-- invite. The token is the link's <workspace_id>.<base64url secret>; only
-- sha256(secret) is stored (migration 171).
CREATE OR REPLACE FUNCTION fos_signup_allowed(token text, email text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE
    addr   text := lower(trim(coalesce(email, '')));
    op     record;
    ws     uuid;
    sec    text;
    secret bytea;
BEGIN
    IF addr = '' THEN
        RETURN '';
    END IF;
    SELECT user_id, claim_email INTO op FROM fos_install_operator;
    IF NOT FOUND AND NOT EXISTS (SELECT 1 FROM "user") THEN
        INSERT INTO fos_install_operator (claim_email) VALUES (addr) ON CONFLICT DO NOTHING;
        IF FOUND THEN
            RETURN 'first';
        END IF;
        SELECT user_id, claim_email INTO op FROM fos_install_operator;
    END IF;
    -- The claimed first sign-up may retry until its account exists.
    IF op.user_id IS NULL AND op.claim_email = addr THEN
        RETURN 'first';
    END IF;

    token := trim(coalesce(token, ''));
    IF token = '' OR length(token) > 200 OR position('.' IN token) = 0 THEN
        RETURN '';
    END IF;
    BEGIN
        ws := split_part(token, '.', 1)::uuid;
        sec := translate(split_part(token, '.', 2), '-_', '+/');
        secret := decode(rpad(sec, ((length(sec) + 3) / 4) * 4, '='), 'base64');
    EXCEPTION WHEN others THEN
        RETURN '';
    END;
    IF ws IS NULL OR ws::text <> split_part(token, '.', 1) OR octet_length(secret) <> 32 THEN
        RETURN '';
    END IF;
    IF EXISTS (
        SELECT 1 FROM fos_invites i
        WHERE i.workspace_id = ws AND i.token_sha256 = sha256(secret)
          AND i.used_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > now()
          AND (i.email IS NULL OR i.email = addr)
    ) THEN
        RETURN 'invite';
    END IF;
    RETURN '';
END
$fn$;
REVOKE ALL ON FUNCTION fos_signup_allowed(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fos_signup_allowed(text, text) TO fos_app;
