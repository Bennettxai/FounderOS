-- FounderOS M07 Brain (1 of 3): Go's own last good OptimalEngine read per
-- workspace (spec/modules/M07-brain.md §4, §3.5, §6.2).
--
-- One row per workspace, replaced on each good live read. A snapshot is
-- usable when it is under 24 h old, its status wasn't down and some
-- workspace held more than 0 signals; otherwise the Brain shows down. graph
-- holds only the distilled knowledge part of the tree (at most 2 MB).

CREATE TABLE IF NOT EXISTS fos_oe_snapshots (
    workspace_id  uuid PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
    captured_at   timestamptz NOT NULL DEFAULT now(),
    oe_status     text NOT NULL CHECK (oe_status IN ('up', 'degraded')),
    degraded      text[] NOT NULL DEFAULT '{}',
    warnings      text[] NOT NULL DEFAULT '{}',
    release       jsonb NOT NULL DEFAULT '{}'::jsonb,
    stats         jsonb NOT NULL DEFAULT '{}'::jsonb,
    graph         jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (pg_column_size(graph) <= 2097152),
    signals       integer CHECK (signals IS NULL OR signals >= 0),
    content_key   text NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_fos_oe_snapshots_captured ON fos_oe_snapshots (workspace_id, captured_at DESC);
SELECT fos_apply_tenancy('fos_oe_snapshots');
