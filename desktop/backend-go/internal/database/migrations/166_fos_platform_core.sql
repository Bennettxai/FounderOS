-- FounderOS X07 (1 of 4): the tenancy role, the tenancy helper and the
-- workspace core tables (SPEC §6.2, §7.1).
--
-- RLS must really apply. The app usually connects as the table owner (often a
-- superuser in local dev), and owners and superusers bypass RLS. So every
-- FounderOS transaction runs `SET LOCAL ROLE fos_app` (platform.WithWorkspaceTx):
-- fos_app is NOLOGIN, not a superuser, has no BYPASSRLS and owns nothing, so
-- the policies below always bind it.

DO $$
DECLARE
    r record;
BEGIN
    SELECT rolsuper, rolbypassrls, rolcanlogin INTO r FROM pg_roles WHERE rolname = 'fos_app';
    IF NOT FOUND THEN
        CREATE ROLE fos_app NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
    ELSIF r.rolsuper OR r.rolbypassrls THEN
        RAISE EXCEPTION 'role fos_app exists with SUPERUSER or BYPASSRLS; FounderOS tenancy refuses to run on it';
    END IF;
    -- The connecting user must be able to SET ROLE fos_app (the 2.0 model).
    -- W01 (2026-11-25): only a migrator that may grant it does. On a fresh
    -- database an ordinary owner can't (it needs superuser, or ADMIN on
    -- fos_app), and under 2.1's three logins it doesn't need to: migration
    -- 220 revokes this grant anyway, and fos_app is its own login. So a
    -- non-superuser migrator (the one box's fos_migrator) skips it.
    IF NOT pg_has_role(current_user, 'fos_app', 'MEMBER') THEN
        BEGIN
            EXECUTE format('GRANT fos_app TO %I', current_user);
        EXCEPTION WHEN insufficient_privilege THEN
            RAISE NOTICE 'fos_app is not granted to %: it may not grant it (an ordinary migrator; fos_app logs in itself)', current_user;
        END;
    END IF;
END $$;

GRANT USAGE ON SCHEMA public TO fos_app;
-- Upstream tables FounderOS reads (membership, names). Read only.
GRANT SELECT ON workspaces, workspace_members, "user" TO fos_app;

-- fos_apply_tenancy(table, append_only) applies the SPEC §6.2 contract to a
-- FounderOS table: RLS enabled and forced, the workspace policy, and grants to
-- fos_app (SELECT, INSERT only for append-only tables). Every module migration
-- calls it for each new fos_* table.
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
    FOR seq IN
        SELECT d.objid::regclass
        FROM pg_depend d
        JOIN pg_class c ON c.oid = d.objid AND c.relkind = 'S'
        WHERE d.refobjid = tbl AND d.deptype IN ('a', 'i')
    LOOP
        EXECUTE format('GRANT USAGE, SELECT ON SEQUENCE %s TO fos_app', seq);
    END LOOP;
END
$fn$;
REVOKE ALL ON FUNCTION fos_apply_tenancy(regclass, boolean) FROM PUBLIC;

-- Shared trigger: keep updated_at current.
CREATE OR REPLACE FUNCTION fos_touch_updated_at() RETURNS trigger
LANGUAGE plpgsql AS $fn$
BEGIN
    NEW.updated_at := now();
    RETURN NEW;
END
$fn$;

-- One row per workspace: its links to OptimalEngine, CINTEL and MIOSA (§4.4).
CREATE TABLE IF NOT EXISTS fos_service_links (
    workspace_id        uuid PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
    oe_workspace_id     text,
    oe_key_ref          text,
    cintel_workspace_id text,
    miosa_tag           text,
    state               text NOT NULL DEFAULT 'pending'
                        CHECK (state IN ('pending', 'ok', 'degraded', 'error')),
    last_error          text,
    repaired_at         timestamptz,
    created_at          timestamptz NOT NULL DEFAULT now(),
    updated_at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_fos_service_links_state ON fos_service_links (workspace_id, state);
DROP TRIGGER IF EXISTS fos_service_links_touch ON fos_service_links;
CREATE TRIGGER fos_service_links_touch BEFORE UPDATE ON fos_service_links
    FOR EACH ROW EXECUTE FUNCTION fos_touch_updated_at();
SELECT fos_apply_tenancy('fos_service_links');

-- Per-workspace service keys, AES-256-GCM sealed with TOKEN_ENCRYPTION_KEY (§6.8).
CREATE TABLE IF NOT EXISTS fos_workspace_secrets (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    slug          text NOT NULL CHECK (slug ~ '^[a-z0-9][a-z0-9_-]{0,63}$'),
    name          text NOT NULL CHECK (length(name) BETWEEN 1 AND 128),
    ciphertext    bytea NOT NULL,
    nonce         bytea NOT NULL,
    last4         text CHECK (last4 IS NULL OR length(last4) <= 4),
    verified_at   timestamptz,
    verify_error  text,
    created_by    text,
    created_at    timestamptz NOT NULL DEFAULT now(),
    updated_at    timestamptz NOT NULL DEFAULT now(),
    UNIQUE (workspace_id, slug, name)
);
CREATE INDEX IF NOT EXISTS idx_fos_workspace_secrets_slug ON fos_workspace_secrets (workspace_id, slug);
DROP TRIGGER IF EXISTS fos_workspace_secrets_touch ON fos_workspace_secrets;
CREATE TRIGGER fos_workspace_secrets_touch BEFORE UPDATE ON fos_workspace_secrets
    FOR EACH ROW EXECUTE FUNCTION fos_touch_updated_at();
SELECT fos_apply_tenancy('fos_workspace_secrets');

-- Departments, created by the owner in onboarding. Never seeded with names.
CREATE TABLE IF NOT EXISTS fos_departments (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    name          text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
    slug          text NOT NULL CHECK (slug ~ '^[a-z0-9][a-z0-9-]{0,63}$'),
    tagline       text CHECK (tagline IS NULL OR length(tagline) <= 200),
    colour_token  text CHECK (colour_token IS NULL OR colour_token ~ '^[a-z0-9-]{1,64}$'),
    position      integer NOT NULL DEFAULT 0,
    created_at    timestamptz NOT NULL DEFAULT now(),
    updated_at    timestamptz NOT NULL DEFAULT now(),
    UNIQUE (workspace_id, slug)
);
CREATE INDEX IF NOT EXISTS idx_fos_departments_position ON fos_departments (workspace_id, position);
DROP TRIGGER IF EXISTS fos_departments_touch ON fos_departments;
CREATE TRIGGER fos_departments_touch BEFORE UPDATE ON fos_departments
    FOR EACH ROW EXECUTE FUNCTION fos_touch_updated_at();
SELECT fos_apply_tenancy('fos_departments');

-- Module switches. No row means enabled (all on by default).
CREATE TABLE IF NOT EXISTS fos_modules (
    workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    module        text NOT NULL CHECK (module IN (
                      'home', 'studio', 'contentlab', 'funnel', 'agents', 'compute',
                      'brain', 'skills', 'blueprint', 'connections', 'usage', 'settings')),
    enabled       boolean NOT NULL DEFAULT true,
    updated_by    text,
    updated_at    timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (workspace_id, module)
);
DROP TRIGGER IF EXISTS fos_modules_touch ON fos_modules;
CREATE TRIGGER fos_modules_touch BEFORE UPDATE ON fos_modules
    FOR EACH ROW EXECUTE FUNCTION fos_touch_updated_at();
SELECT fos_apply_tenancy('fos_modules');
