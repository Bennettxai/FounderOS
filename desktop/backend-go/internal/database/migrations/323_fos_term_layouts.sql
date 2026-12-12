-- FounderOS 2.2 T (T-terminals.md §3.4, §5; items T-17, T-49): one pane
-- layout per terminal workspace, Paradev's WorkspaceState v1 ({version: 1,
-- tabs, activeTabId}). Panes hold session ids, never paths. At most 64 KB;
-- the route answers 413 above that, and the CHECK holds it in the database.

CREATE TABLE IF NOT EXISTS fos_term_layouts (
    id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id       uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    term_workspace_id  uuid NOT NULL REFERENCES fos_term_workspaces(id) ON DELETE CASCADE,
    state              jsonb NOT NULL CHECK (
                           jsonb_typeof(state) = 'object'
                           AND state->'version' = '1'::jsonb
                           AND jsonb_typeof(state->'tabs') = 'array'
                           AND pg_column_size(state) <= 65536),
    created_by         text NOT NULL CHECK (char_length(created_by) BETWEEN 1 AND 255),
    created_at         timestamptz NOT NULL DEFAULT now(),
    updated_at         timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT fos_term_layouts_tw UNIQUE (term_workspace_id)
);
CREATE INDEX IF NOT EXISTS idx_fos_term_layouts_ws ON fos_term_layouts (workspace_id);
DROP TRIGGER IF EXISTS trg_fos_term_layouts_touch ON fos_term_layouts;
CREATE TRIGGER trg_fos_term_layouts_touch BEFORE UPDATE ON fos_term_layouts
    FOR EACH ROW EXECUTE FUNCTION fos_touch_updated_at();
SELECT fos_apply_tenancy('fos_term_layouts');
