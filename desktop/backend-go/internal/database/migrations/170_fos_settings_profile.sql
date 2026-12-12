-- FounderOS M12 Settings (1 of 2): the workspace profile and model settings,
-- plus the narrow, workspace-scoped access Settings needs to upstream tables
-- (spec/modules/M12-settings.md §4.1, §4.2).
--
-- fos_app reads only workspaces, workspace_members and "user" (migration
-- 166). Settings writes a few upstream columns (the workspace name, member
-- roles, the owner on transfer, the workspace row on delete, one key of
-- user_settings.custom_settings) and reads the caller's own sessions. Rather
-- than grant fos_app those tables, each write is a SECURITY DEFINER function
-- that acts only on the workspace in app.workspace_id or the user in
-- app.user_id (both SET LOCAL by platform.WithWorkspaceTx). fos_app can call
-- the functions and touch nothing else, so there is still no bypass path.

-- The workspace profile. One row per workspace, created on first save.
CREATE TABLE IF NOT EXISTS fos_workspace_profile (
    workspace_id          uuid PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
    tagline               text CHECK (tagline IS NULL OR length(tagline) <= 120),
    description           text CHECK (description IS NULL OR length(description) <= 2000),
    website               text CHECK (website IS NULL OR (website ~ '^https://' AND length(website) <= 200)),
    timezone              text NOT NULL CHECK (length(timezone) BETWEEN 1 AND 64),
    logo_key              text CHECK (logo_key IS NULL OR length(logo_key) <= 512),
    business_profile      jsonb,
    profile_source        text CHECK (profile_source IS NULL OR profile_source IN ('gmail', 'manual')),
    profile_confirmed_at  timestamptz,
    updated_by            text,
    updated_at            timestamptz NOT NULL DEFAULT now()
);
DROP TRIGGER IF EXISTS fos_workspace_profile_touch ON fos_workspace_profile;
CREATE TRIGGER fos_workspace_profile_touch BEFORE UPDATE ON fos_workspace_profile
    FOR EACH ROW EXECUTE FUNCTION fos_touch_updated_at();
SELECT fos_apply_tenancy('fos_workspace_profile');

-- Model settings per workspace. A null model means the install env, then the
-- SPEC §6.9 default.
CREATE TABLE IF NOT EXISTS fos_model_settings (
    workspace_id  uuid PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
    provider      text NOT NULL DEFAULT 'install' CHECK (provider IN ('install', 'anthropic', 'openai_compat')),
    model_agent   text CHECK (model_agent IS NULL OR model_agent ~ '^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,127}$'),
    model_router  text CHECK (model_router IS NULL OR model_router ~ '^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,127}$'),
    model_deep    text CHECK (model_deep IS NULL OR model_deep ~ '^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,127}$'),
    model_cheap   text CHECK (model_cheap IS NULL OR model_cheap ~ '^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,127}$'),
    updated_by    text,
    updated_at    timestamptz NOT NULL DEFAULT now()
);
DROP TRIGGER IF EXISTS fos_model_settings_touch ON fos_model_settings;
CREATE TRIGGER fos_model_settings_touch BEFORE UPDATE ON fos_model_settings
    FOR EACH ROW EXECUTE FUNCTION fos_touch_updated_at();
SELECT fos_apply_tenancy('fos_model_settings');

-- Chat has its own sidebar item (SPEC §7.3), so it gets its own switch.
ALTER TABLE fos_modules DROP CONSTRAINT IF EXISTS fos_modules_module_check;
ALTER TABLE fos_modules ADD CONSTRAINT fos_modules_module_check CHECK (module IN (
    'home', 'chat', 'studio', 'contentlab', 'funnel', 'agents', 'compute',
    'brain', 'skills', 'blueprint', 'connections', 'usage', 'settings'));

-- Upstream reads Settings needs as fos_app (read only).
GRANT SELECT ON workspace_roles TO fos_app;

-- ---- scoped helpers ----

CREATE OR REPLACE FUNCTION fos_scope_workspace() RETURNS uuid
LANGUAGE plpgsql STABLE AS $fn$
DECLARE
    ws uuid := nullif(current_setting('app.workspace_id', true), '')::uuid;
BEGIN
    IF ws IS NULL THEN
        RAISE EXCEPTION 'founderos: no workspace scope' USING ERRCODE = '42501';
    END IF;
    RETURN ws;
END
$fn$;

CREATE OR REPLACE FUNCTION fos_scope_user() RETURNS text
LANGUAGE plpgsql STABLE AS $fn$
DECLARE
    u text := nullif(current_setting('app.user_id', true), '');
BEGIN
    IF u IS NULL THEN
        RAISE EXCEPTION 'founderos: no user scope' USING ERRCODE = '42501';
    END IF;
    RETURN u;
END
$fn$;

-- Rename the scoped workspace (upstream PUT /api/workspaces/:id writes the same column).
CREATE OR REPLACE FUNCTION fos_ws_rename(new_name text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
BEGIN
    IF new_name IS NULL OR length(btrim(new_name)) = 0 OR length(new_name) > 255 THEN
        RAISE EXCEPTION 'founderos: workspace name must be 1 to 255 characters' USING ERRCODE = '22023';
    END IF;
    UPDATE workspaces SET name = new_name, updated_at = now() WHERE id = fos_scope_workspace();
END
$fn$;

-- Make user_id the scoped workspace's owner (transfer). The caller checks roles.
CREATE OR REPLACE FUNCTION fos_ws_set_owner(new_owner text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
BEGIN
    UPDATE workspaces SET owner_id = new_owner, updated_at = now() WHERE id = fos_scope_workspace();
END
$fn$;

-- Delete the scoped workspace row (the last teardown step; cascades every
-- workspace table, fos_* included). Upstream DELETE /api/workspaces/:id does
-- the same statement.
CREATE OR REPLACE FUNCTION fos_ws_delete() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE
    n integer;
BEGIN
    DELETE FROM workspaces WHERE id = fos_scope_workspace();
    GET DIAGNOSTICS n = ROW_COUNT;
    RETURN n;
END
$fn$;

-- Set a member's role: role, role_name and role_id agree, in one statement
-- (research/01 §4.2: upstream reads all three). role_id is the workspace's
-- seeded role of that name, or null when the workspace has none.
CREATE OR REPLACE FUNCTION fos_member_set_role(member text, new_role text) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE
    ws uuid := fos_scope_workspace();
    n integer;
BEGIN
    IF new_role NOT IN ('owner', 'admin', 'manager', 'member') THEN
        RAISE EXCEPTION 'founderos: unknown role %', new_role USING ERRCODE = '22023';
    END IF;
    UPDATE workspace_members wm
       SET role = new_role,
           role_name = new_role,
           role_id = (SELECT wr.id FROM workspace_roles wr WHERE wr.workspace_id = ws AND wr.name = new_role),
           updated_at = now()
     WHERE wm.workspace_id = ws AND wm.user_id = member;
    GET DIAGNOSTICS n = ROW_COUNT;
    RETURN n;
END
$fn$;

-- Remove a member from the scoped workspace.
CREATE OR REPLACE FUNCTION fos_member_remove(member text) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE
    n integer;
BEGIN
    DELETE FROM workspace_members WHERE workspace_id = fos_scope_workspace() AND user_id = member;
    GET DIAGNOSTICS n = ROW_COUNT;
    RETURN n;
END
$fn$;

-- Add the scoped user to the scoped workspace (invite redeem). Returns false
-- when they are already a member.
CREATE OR REPLACE FUNCTION fos_member_join(new_role text, invited_by text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE
    ws uuid := fos_scope_workspace();
    u text := fos_scope_user();
    n integer;
BEGIN
    IF new_role NOT IN ('admin', 'manager', 'member') THEN
        RAISE EXCEPTION 'founderos: invites never grant %', new_role USING ERRCODE = '22023';
    END IF;
    INSERT INTO workspace_members (workspace_id, user_id, role_id, role_name, role, status, invited_by, invited_at, joined_at)
    VALUES (ws, u, (SELECT wr.id FROM workspace_roles wr WHERE wr.workspace_id = ws AND wr.name = new_role),
            new_role, new_role, 'active', invited_by, now(), now())
    ON CONFLICT (workspace_id, user_id) DO NOTHING;
    GET DIAGNOSTICS n = ROW_COUNT;
    RETURN n = 1;
END
$fn$;

-- ---- the scoped user's own account ----

-- The caller's sessions, never the token.
CREATE OR REPLACE FUNCTION fos_my_sessions()
RETURNS TABLE (id text, created_at timestamptz, last_active_at timestamptz, expires_at timestamptz, ip text, user_agent text)
LANGUAGE sql SECURITY DEFINER STABLE SET search_path = public, pg_temp AS $fn$
    SELECT s.id::text, s."createdAt", s."updatedAt", s."expiresAt", s."ipAddress"::text, s."userAgent"
    FROM session s
    WHERE s."userId" = fos_scope_user() AND s."expiresAt" > now()
    ORDER BY s."createdAt" DESC
$fn$;

-- Which of the caller's sessions holds one of these raw tokens (the current
-- request's cookies). Returns null when none does.
CREATE OR REPLACE FUNCTION fos_my_session_for_tokens(tokens text[]) RETURNS text
LANGUAGE sql SECURITY DEFINER STABLE SET search_path = public, pg_temp AS $fn$
    SELECT s.id::text FROM session s
    WHERE s."userId" = fos_scope_user() AND s.token = ANY(tokens) AND s."expiresAt" > now()
    ORDER BY s."createdAt" DESC LIMIT 1
$fn$;

-- Revoke the caller's sessions: one by id, or every one except keep_id (null
-- keeps none). Returns how many went.
CREATE OR REPLACE FUNCTION fos_my_sessions_revoke(only_id text, keep_id text) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE
    n integer;
BEGIN
    DELETE FROM session s
     WHERE s."userId" = fos_scope_user()
       AND (only_id IS NULL OR s.id = only_id)
       AND (keep_id IS NULL OR s.id <> keep_id);
    GET DIAGNOSTICS n = ROW_COUNT;
    RETURN n;
END
$fn$;

-- The caller's credential account: whether one exists and its hash.
CREATE OR REPLACE FUNCTION fos_my_password() RETURNS TABLE (has_account boolean, hash text)
LANGUAGE sql SECURITY DEFINER STABLE SET search_path = public, pg_temp AS $fn$
    SELECT count(*) > 0, max(a.password)
    FROM account a
    WHERE a."userId" = fos_scope_user() AND a."providerId" = 'credential'
$fn$;

-- Set the caller's credential password hash (bcrypt, computed in Go).
CREATE OR REPLACE FUNCTION fos_my_password_set(new_hash text) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE
    n integer;
BEGIN
    IF new_hash IS NULL OR new_hash !~ '^\$2[aby]\$' THEN
        RAISE EXCEPTION 'founderos: password hash must be bcrypt' USING ERRCODE = '22023';
    END IF;
    UPDATE account SET password = new_hash, "updatedAt" = now()
     WHERE "userId" = fos_scope_user() AND "providerId" = 'credential';
    GET DIAGNOSTICS n = ROW_COUNT;
    RETURN n;
END
$fn$;

-- One key of the caller's user_settings.custom_settings (upstream, per user).
CREATE OR REPLACE FUNCTION fos_my_setting(k text) RETURNS jsonb
LANGUAGE sql SECURITY DEFINER STABLE SET search_path = public, pg_temp AS $fn$
    SELECT us.custom_settings -> k FROM user_settings us WHERE us.user_id = fos_scope_user()
$fn$;

CREATE OR REPLACE FUNCTION fos_my_setting_put(k text, v jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
BEGIN
    IF k NOT LIKE 'fos\_%' THEN
        RAISE EXCEPTION 'founderos: only fos_ keys of custom_settings' USING ERRCODE = '22023';
    END IF;
    INSERT INTO user_settings (user_id, custom_settings)
    VALUES (fos_scope_user(), jsonb_build_object(k, v))
    ON CONFLICT (user_id) DO UPDATE
       SET custom_settings = coalesce(user_settings.custom_settings, '{}'::jsonb) || jsonb_build_object(k, v),
           updated_at = now();
END
$fn$;

-- Last activity of the scoped workspace's members: their newest session touch.
CREATE OR REPLACE FUNCTION fos_member_last_active() RETURNS TABLE (user_id text, last_active_at timestamptz)
LANGUAGE sql SECURITY DEFINER STABLE SET search_path = public, pg_temp AS $fn$
    SELECT wm.user_id::text, max(s."updatedAt")
    FROM workspace_members wm
    JOIN session s ON s."userId" = wm.user_id
    WHERE wm.workspace_id = fos_scope_workspace()
    GROUP BY wm.user_id
$fn$;

-- Upstream POST /api/users/me/complete-onboarding, for the scoped user, so
-- upstream state agrees when FounderOS onboarding completes.
CREATE OR REPLACE FUNCTION fos_my_onboarding_complete() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
BEGIN
    IF EXISTS (SELECT 1 FROM information_schema.columns
               WHERE table_schema = 'public' AND table_name = 'user' AND column_name = 'onboarding_completed') THEN
        EXECUTE 'UPDATE "user" SET onboarding_completed = TRUE, "updatedAt" = now() WHERE id = $1' USING fos_scope_user();
    END IF;
END
$fn$;

DO $$
DECLARE
    f text;
BEGIN
    FOREACH f IN ARRAY ARRAY[
        'fos_scope_workspace()', 'fos_scope_user()', 'fos_ws_rename(text)', 'fos_ws_set_owner(text)',
        'fos_ws_delete()', 'fos_member_set_role(text, text)', 'fos_member_remove(text)',
        'fos_member_join(text, text)', 'fos_my_sessions()', 'fos_my_session_for_tokens(text[])',
        'fos_my_sessions_revoke(text, text)', 'fos_my_password()', 'fos_my_password_set(text)',
        'fos_my_setting(text)', 'fos_my_setting_put(text, jsonb)', 'fos_member_last_active()',
        'fos_my_onboarding_complete()'
    ] LOOP
        EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
        EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO fos_app', f);
    END LOOP;
END $$;
