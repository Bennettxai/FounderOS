-- FounderOS 2.2 T (spec/v3/workstreams/T-terminals.md §5, items T-24, T-49):
-- terminal projects. A project is a git checkout on one Mac, tied to that
-- Mac's own_machine row in fos_computers (M06 §6.4, Q-T-8; checked in Go,
-- because a CHECK can't see the other row's kind). repo_path is machine-local
-- data (SPEC §6): Go serves it only to an operator request from the same
-- machine, and null to everyone else.
--
-- source and source_id record where an imported row came from (K10), so
-- re-import is idempotent on (machine_id, source, source_id). Manual rows
-- have no source_id; NULLs are distinct, so the unique key never collides
-- for them. No table here stores terminal output, input, env values or
-- tokens. The guest share policy for sessions is migration 327 (P4, CR64).

CREATE TABLE IF NOT EXISTS fos_term_projects (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),   -- UUID v7, made in Go
    workspace_id    uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    machine_id      uuid NOT NULL REFERENCES fos_computers(id) ON DELETE CASCADE,
    name            text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 200),
    color           text CHECK (color IS NULL OR color ~ '^#?[A-Za-z0-9-]{1,31}$'),
    repo_path       text NOT NULL CHECK (char_length(repo_path) BETWEEN 2 AND 1024 AND left(repo_path, 1) = '/'),
    remote_url      text CHECK (remote_url IS NULL OR (char_length(remote_url) <= 1024 AND remote_url ~ '^https://[A-Za-z0-9.-]+(:[0-9]{1,5})?/[^[:space:]@?#]*$')),
    default_branch  text CHECK (default_branch IS NULL OR char_length(default_branch) BETWEEN 1 AND 255),
    source          text NOT NULL DEFAULT 'manual'
                    CHECK (source IN ('manual', 'paradev-v2', 'paradev-v1', 'orca', 'detector', 'disk')),
    source_id       text CHECK (source_id IS NULL OR char_length(source_id) BETWEEN 1 AND 256),
    tool            text CHECK (tool IS NULL OR tool ~ '^[a-z0-9][a-z0-9_.-]{0,63}$'),
    created_by      text NOT NULL CHECK (char_length(created_by) BETWEEN 1 AND 255),
    created_at      timestamptz NOT NULL DEFAULT now(),
    updated_at      timestamptz NOT NULL DEFAULT now(),
    deleted_at      timestamptz,
    CHECK ((source = 'manual') = (source_id IS NULL)),
    CONSTRAINT fos_term_projects_source_key UNIQUE (workspace_id, machine_id, source, source_id)
);
CREATE INDEX IF NOT EXISTS idx_fos_term_projects_ws
    ON fos_term_projects (workspace_id, machine_id, name) WHERE deleted_at IS NULL;
DROP TRIGGER IF EXISTS trg_fos_term_projects_touch ON fos_term_projects;
CREATE TRIGGER trg_fos_term_projects_touch BEFORE UPDATE ON fos_term_projects
    FOR EACH ROW EXECUTE FUNCTION fos_touch_updated_at();
SELECT fos_apply_tenancy('fos_term_projects');
