-- FounderOS 2.2 T (T-terminals.md §3.12, §5; items T-41, T-46, T-49): one
-- row per import run. counts holds numbers only, per source and per skip
-- reason ({source: {projects, workspaces, presets, skipped: {reason: n}}}),
-- never a path, a name or any other string value: the CHECK refuses every
-- string and boolean leaf, so a bug can't put a path here.

CREATE TABLE IF NOT EXISTS fos_term_imports (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    machine_id    uuid NOT NULL REFERENCES fos_computers(id) ON DELETE CASCADE,
    started_at    timestamptz NOT NULL DEFAULT now(),
    finished_at   timestamptz,
    counts        jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (
                      jsonb_typeof(counts) = 'object'
                      AND pg_column_size(counts) <= 8192
                      AND NOT jsonb_path_exists(counts, '$.** ? (@.type() == "string" || @.type() == "boolean" || @.type() == "null")')),
    created_by    text NOT NULL CHECK (char_length(created_by) BETWEEN 1 AND 255),
    CHECK (finished_at IS NULL OR finished_at >= started_at)
);
CREATE INDEX IF NOT EXISTS idx_fos_term_imports_ws ON fos_term_imports (workspace_id, started_at DESC);
SELECT fos_apply_tenancy('fos_term_imports');
