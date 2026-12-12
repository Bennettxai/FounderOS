-- FounderOS 2.1 W01-SEC-10a (spec/v2/workstreams/W01-security.md §5.3, master
-- §12 CR6): the immutable demo flag.
--
-- One row per demo workspace, written once, when the demo workspace is made
-- (W12's fos_demo_create in migration 266, the only writer). A workspace with
-- no row is a real workspace.
--
--   * fos_app may only SELECT: no route can write, change or remove a flag.
--   * An UPDATE raises, for every role, the migrator included.
--   * A DELETE raises unless its workspace is already gone, so the row leaves
--     only by the workspace's ON DELETE CASCADE.
--   * TRUNCATE raises.
--
-- A real workspace can't become a demo workspace (it has no row, and only
-- fos_demo_create inserts one, for a workspace it creates in the same
-- statement), and a demo workspace can't become real (the row can't change).
CREATE TABLE IF NOT EXISTS fos_workspace_flags (
    workspace_id  uuid PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
    is_demo       boolean NOT NULL,
    created_by    text NOT NULL CHECK (length(created_by) BETWEEN 1 AND 128),
    created_at    timestamptz NOT NULL DEFAULT now()
);
SELECT fos_apply_tenancy('fos_workspace_flags', true);
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON fos_workspace_flags FROM fos_app;

CREATE OR REPLACE FUNCTION fos_workspace_flags_immutable() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
BEGIN
    IF TG_OP = 'UPDATE' THEN
        RAISE EXCEPTION 'founderos: a workspace flag never changes' USING ERRCODE = '42501';
    END IF;
    IF TG_OP = 'TRUNCATE' THEN
        RAISE EXCEPTION 'founderos: workspace flags are never truncated' USING ERRCODE = '42501';
    END IF;
    -- DELETE: only the workspace cascade, which runs after the workspace row
    -- is gone.
    IF EXISTS (SELECT 1 FROM workspaces WHERE id = OLD.workspace_id) THEN
        RAISE EXCEPTION 'founderos: a workspace flag leaves only with its workspace' USING ERRCODE = '42501';
    END IF;
    RETURN OLD;
END
$fn$;
REVOKE ALL ON FUNCTION fos_workspace_flags_immutable() FROM PUBLIC;

DROP TRIGGER IF EXISTS fos_workspace_flags_immutable_row ON fos_workspace_flags;
CREATE TRIGGER fos_workspace_flags_immutable_row
    BEFORE UPDATE OR DELETE ON fos_workspace_flags
    FOR EACH ROW EXECUTE FUNCTION fos_workspace_flags_immutable();
DROP TRIGGER IF EXISTS fos_workspace_flags_immutable_truncate ON fos_workspace_flags;
CREATE TRIGGER fos_workspace_flags_immutable_truncate
    BEFORE TRUNCATE ON fos_workspace_flags
    FOR EACH STATEMENT EXECUTE FUNCTION fos_workspace_flags_immutable();

-- The demo workspaces, for install-level work that must skip them (the MIOSA
-- pull, billing sync) and for the process cache at boot. It returns ids only.
CREATE OR REPLACE FUNCTION fos_demo_workspace_ids() RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
    SELECT workspace_id FROM fos_workspace_flags WHERE is_demo ORDER BY workspace_id
$fn$;
REVOKE ALL ON FUNCTION fos_demo_workspace_ids() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fos_demo_workspace_ids() TO fos_app;
