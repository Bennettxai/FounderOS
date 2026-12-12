-- FounderOS 2.2 T (T-terminals.md §3.7, §5; items T-25, T-49): terminal
-- workspaces. Three kinds, as Paradev has them: worktree (a git worktree
-- under FOS_WORKTREES_DIR), session (a git-initialised scratch folder under
-- FOS_WORKTREES_DIR/_sessions) and local (the project's main checkout).
-- path is machine-local, served only to an operator on the same machine.
-- Archiving sets archived_at (teardown runs first, after approval); restore
-- clears it. Imported rows are idempotent on (machine_id, source, source_id).

CREATE TABLE IF NOT EXISTS fos_term_workspaces (
    id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),  -- UUID v7, made in Go
    workspace_id      uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    project_id        uuid NOT NULL REFERENCES fos_term_projects(id) ON DELETE CASCADE,
    machine_id        uuid NOT NULL REFERENCES fos_computers(id) ON DELETE CASCADE,
    kind              text NOT NULL CHECK (kind IN ('worktree', 'session', 'local')),
    path              text NOT NULL CHECK (char_length(path) BETWEEN 2 AND 1024 AND left(path, 1) = '/'),
    branch            text CHECK (branch IS NULL OR char_length(branch) BETWEEN 1 AND 255),
    base_branch       text CHECK (base_branch IS NULL OR char_length(base_branch) BETWEEN 1 AND 255),
    name              text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 200),
    source            text NOT NULL DEFAULT 'manual'
                      CHECK (source IN ('manual', 'paradev-v2', 'paradev-v1', 'orca', 'detector', 'disk')),
    source_id         text CHECK (source_id IS NULL OR char_length(source_id) BETWEEN 1 AND 256),
    archived_at       timestamptz,
    last_activity_at  timestamptz,
    created_by        text NOT NULL CHECK (char_length(created_by) BETWEEN 1 AND 255),
    created_at        timestamptz NOT NULL DEFAULT now(),
    updated_at        timestamptz NOT NULL DEFAULT now(),
    CHECK ((source = 'manual') = (source_id IS NULL)),
    CONSTRAINT fos_term_workspaces_source_key UNIQUE (workspace_id, machine_id, source, source_id)
);
CREATE INDEX IF NOT EXISTS idx_fos_term_workspaces_project
    ON fos_term_workspaces (workspace_id, project_id, created_at);
DROP TRIGGER IF EXISTS trg_fos_term_workspaces_touch ON fos_term_workspaces;
CREATE TRIGGER trg_fos_term_workspaces_touch BEFORE UPDATE ON fos_term_workspaces
    FOR EACH ROW EXECUTE FUNCTION fos_touch_updated_at();
SELECT fos_apply_tenancy('fos_term_workspaces');
