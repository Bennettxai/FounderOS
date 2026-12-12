-- FounderOS 2.1 W09-33 (spec/v2/workstreams/W09-studio.md §6.1, 245).
-- The GladOS import (D12): one row per run, and one row per imported source
-- row, keyed by the source id, so re-runs are idempotent and every GladOS id
-- is kept for provenance (research 02 §4.3).

CREATE TABLE IF NOT EXISTS fos_import_runs (
    id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id   uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    source         text NOT NULL CHECK (source IN ('glados')),
    source_sha256  char(64) NOT NULL CHECK (source_sha256 ~ '^[0-9a-f]{64}$'),
    mode           text NOT NULL CHECK (mode IN ('dry', 'apply')),
    options        jsonb NOT NULL DEFAULT '{}'::jsonb,
    counts         jsonb NOT NULL DEFAULT '{}'::jsonb,
    report         jsonb,
    actor          text NOT NULL CHECK (length(actor) BETWEEN 1 AND 200),
    started_at     timestamptz NOT NULL DEFAULT now(),
    finished_at    timestamptz
);
CREATE INDEX IF NOT EXISTS idx_fos_import_runs ON fos_import_runs (workspace_id, started_at DESC);
SELECT fos_apply_tenancy('fos_import_runs');

CREATE TABLE IF NOT EXISTS fos_import_items (
    workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    source        text NOT NULL CHECK (source IN ('glados')),
    entity        text NOT NULL CHECK (entity ~ '^[a-z_]{1,40}$'),
    source_id     text NOT NULL CHECK (length(source_id) BETWEEN 1 AND 300),
    target_table  text NOT NULL,
    target_id     text NOT NULL,
    source_sha    char(64) NOT NULL,
    target_sha    char(64),
    run_id        uuid REFERENCES fos_import_runs(id) ON DELETE SET NULL,
    meta          jsonb,
    imported_at   timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (workspace_id, source, entity, source_id)
);
CREATE INDEX IF NOT EXISTS idx_fos_import_items_target ON fos_import_items (workspace_id, target_table, target_id);
SELECT fos_apply_tenancy('fos_import_items');
