-- FounderOS 2.1 W12 (spec/v2/workstreams/W12-demo.md §5): the demo workspace's
-- state and the owner-only link from the real workspace that made it.
--
-- fos_demo_state lives in the demo workspace (its world's version, seed, date
-- and the generator's progress). fos_demo_links lives in the real workspace;
-- demo_workspace_id is deliberately not a foreign key, so a teardown cut short
-- can finish after the demo workspace is gone. A RESTRICTIVE policy shows a
-- link only to the owner who made it.
--
-- fos_demo_create is the one way a demo workspace comes to exist: in the
-- caller's real workspace scope, by its owner, it inserts the workspace (the
-- same columns as upstream's CreateWorkspace), the owner's membership, the
-- immutable flag (migration 223), the link and the state, in one statement.
-- fos_demo_delete removes a demo workspace, and only a demo workspace that
-- the scoped real workspace links to.

CREATE TABLE IF NOT EXISTS fos_demo_state (
    workspace_id      uuid PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
    world_version     int NOT NULL CHECK (world_version >= 1),
    seed              bigint NOT NULL,
    size              text NOT NULL DEFAULT 'standard' CHECK (size IN ('standard')),
    as_of             date NOT NULL,
    status            text NOT NULL CHECK (status IN ('generating', 'ready', 'failed')),
    progress          int NOT NULL DEFAULT 0 CHECK (progress BETWEEN 0 AND 100),
    step              text NULL CHECK (step IS NULL OR length(step) <= 200),
    error             text NULL CHECK (error IS NULL OR length(error) <= 500),
    generated_at      timestamptz NULL,
    last_advance_day  date NULL,
    updated_at        timestamptz NOT NULL DEFAULT now()
);
SELECT fos_apply_tenancy('fos_demo_state');
REVOKE DELETE ON fos_demo_state FROM fos_app;

DROP TRIGGER IF EXISTS fos_demo_state_touch ON fos_demo_state;
CREATE TRIGGER fos_demo_state_touch BEFORE UPDATE ON fos_demo_state
    FOR EACH ROW EXECUTE FUNCTION fos_touch_updated_at();

-- A state row only in a demo workspace.
CREATE OR REPLACE FUNCTION fos_demo_only() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM fos_workspace_flags f WHERE f.workspace_id = NEW.workspace_id AND f.is_demo) THEN
        RAISE EXCEPTION 'founderos: % takes rows only in a demo workspace', TG_TABLE_NAME USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
END
$fn$;
REVOKE ALL ON FUNCTION fos_demo_only() FROM PUBLIC;

DROP TRIGGER IF EXISTS fos_demo_state_demo_only ON fos_demo_state;
CREATE TRIGGER fos_demo_state_demo_only BEFORE INSERT OR UPDATE ON fos_demo_state
    FOR EACH ROW EXECUTE FUNCTION fos_demo_only();

CREATE TABLE IF NOT EXISTS fos_demo_links (
    workspace_id       uuid PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
    demo_workspace_id  uuid NOT NULL UNIQUE,
    owner_user_id      text NOT NULL CHECK (length(owner_user_id) BETWEEN 1 AND 128),
    status             text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'tearing_down')),
    created_at         timestamptz NOT NULL DEFAULT now(),
    CHECK (demo_workspace_id <> workspace_id)
);
SELECT fos_apply_tenancy('fos_demo_links');
REVOKE INSERT ON fos_demo_links FROM fos_app;

DROP POLICY IF EXISTS fos_demo_links_owner ON fos_demo_links;
CREATE POLICY fos_demo_links_owner ON fos_demo_links AS RESTRICTIVE
    USING (owner_user_id = nullif(current_setting('app.user_id', true), ''))
    WITH CHECK (owner_user_id = nullif(current_setting('app.user_id', true), ''));

-- A link's demo workspace can't change; only its status moves, and only
-- forward (active to tearing_down).
CREATE OR REPLACE FUNCTION fos_demo_links_guard() RETURNS trigger
LANGUAGE plpgsql AS $fn$
BEGIN
    IF NEW.workspace_id <> OLD.workspace_id OR NEW.demo_workspace_id <> OLD.demo_workspace_id
       OR NEW.owner_user_id <> OLD.owner_user_id OR NEW.created_at <> OLD.created_at THEN
        RAISE EXCEPTION 'founderos: a demo link only changes its status' USING ERRCODE = '42501';
    END IF;
    IF OLD.status = 'tearing_down' AND NEW.status <> 'tearing_down' THEN
        RAISE EXCEPTION 'founderos: a teardown is never undone' USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
END
$fn$;
DROP TRIGGER IF EXISTS fos_demo_links_guard ON fos_demo_links;
CREATE TRIGGER fos_demo_links_guard BEFORE UPDATE ON fos_demo_links
    FOR EACH ROW EXECUTE FUNCTION fos_demo_links_guard();

-- Make the demo workspace for the scoped real workspace's owner.
CREATE OR REPLACE FUNCTION fos_demo_create(p_name text, p_slug text, p_world_version int, p_seed bigint, p_as_of date)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE
    ws   uuid := fos_scope_workspace();
    uid  text := fos_scope_user();
    nid  uuid;
BEGIN
    IF EXISTS (SELECT 1 FROM fos_workspace_flags WHERE workspace_id = ws AND is_demo) THEN
        RAISE EXCEPTION 'founderos: a demo workspace makes no demo workspace' USING ERRCODE = '42501';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM workspaces w WHERE w.id = ws AND w.owner_id = uid)
       AND NOT EXISTS (SELECT 1 FROM workspace_members m
                       WHERE m.workspace_id = ws AND m.user_id = uid AND m.status = 'active'
                         AND (m.role = 'owner' OR m.role_name = 'owner')) THEN
        RAISE EXCEPTION 'founderos: only the workspace owner turns this on' USING ERRCODE = '42501';
    END IF;
    IF EXISTS (SELECT 1 FROM fos_demo_links WHERE workspace_id = ws) THEN
        RAISE EXCEPTION 'founderos: this workspace already has one' USING ERRCODE = '23505';
    END IF;
    IF length(p_name) NOT BETWEEN 1 AND 120 OR p_slug !~ '^[a-z0-9][a-z0-9-]{2,60}$' THEN
        RAISE EXCEPTION 'founderos: bad workspace name or slug' USING ERRCODE = '22023';
    END IF;
    INSERT INTO workspaces (name, slug, owner_id) VALUES (p_name, p_slug, uid) RETURNING id INTO nid;
    INSERT INTO workspace_members (workspace_id, user_id, role, role_name, status)
        VALUES (nid, uid, 'owner', 'owner', 'active');
    INSERT INTO fos_workspace_flags (workspace_id, is_demo, created_by) VALUES (nid, true, uid);
    INSERT INTO fos_demo_links (workspace_id, demo_workspace_id, owner_user_id, status) VALUES (ws, nid, uid, 'active');
    INSERT INTO fos_demo_state (workspace_id, world_version, seed, as_of, status, progress, step)
        VALUES (nid, p_world_version, p_seed, p_as_of, 'generating', 0, 'Starting');
    RETURN nid;
END
$fn$;
REVOKE ALL ON FUNCTION fos_demo_create(text, text, int, bigint, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fos_demo_create(text, text, int, bigint, date) TO fos_app;

-- Delete the scoped real workspace's demo workspace: only one its link names,
-- and only a workspace whose flag says demo. 0 when it's already gone.
CREATE OR REPLACE FUNCTION fos_demo_delete(p_demo uuid) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE
    ws  uuid := fos_scope_workspace();
    uid text := fos_scope_user();
    n   integer;
BEGIN
    IF NOT EXISTS (SELECT 1 FROM fos_demo_links l
                   WHERE l.workspace_id = ws AND l.demo_workspace_id = p_demo AND l.owner_user_id = uid) THEN
        RAISE EXCEPTION 'founderos: no such demo workspace here' USING ERRCODE = '42501';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM workspaces WHERE id = p_demo) THEN
        RETURN 0;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM fos_workspace_flags WHERE workspace_id = p_demo AND is_demo) THEN
        RAISE EXCEPTION 'founderos: refusing to delete a workspace that is not a demo workspace' USING ERRCODE = '42501';
    END IF;
    DELETE FROM workspaces WHERE id = p_demo;
    GET DIAGNOSTICS n = ROW_COUNT;
    RETURN n;
END
$fn$;
REVOKE ALL ON FUNCTION fos_demo_delete(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fos_demo_delete(uuid) TO fos_app;

-- Links whose teardown was cut short, for the next boot to finish. The boot
-- job then works in each real workspace's scope as its owner.
CREATE OR REPLACE FUNCTION fos_demo_links_tearing_down()
RETURNS TABLE (workspace_id uuid, demo_workspace_id uuid, owner_user_id text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
    SELECT l.workspace_id, l.demo_workspace_id, l.owner_user_id
    FROM fos_demo_links l WHERE l.status = 'tearing_down' ORDER BY l.created_at
$fn$;
REVOKE ALL ON FUNCTION fos_demo_links_tearing_down() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fos_demo_links_tearing_down() TO fos_app;

-- The owner of each demo workspace, for the advance job and boot seeding.
CREATE OR REPLACE FUNCTION fos_demo_owners()
RETURNS TABLE (demo_workspace_id uuid, workspace_id uuid, owner_user_id text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
    SELECT l.demo_workspace_id, l.workspace_id, l.owner_user_id
    FROM fos_demo_links l
    JOIN fos_workspace_flags f ON f.workspace_id = l.demo_workspace_id AND f.is_demo
    WHERE l.status = 'active' ORDER BY l.created_at
$fn$;
REVOKE ALL ON FUNCTION fos_demo_owners() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fos_demo_owners() TO fos_app;
