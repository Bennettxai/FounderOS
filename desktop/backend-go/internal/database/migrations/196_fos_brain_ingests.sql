-- FounderOS M07 Brain (2 of 3): every ingest into the brain, with its real
-- state (spec/modules/M07-brain.md §4, §6.6). A failed ingest keeps OE's
-- real error; Retry sends it again.

CREATE TABLE IF NOT EXISTS fos_brain_ingests (
    id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id   uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    kind           text NOT NULL CHECK (kind IN ('text', 'file', 'url')),
    title          text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 300),
    source_url     text CHECK (source_url IS NULL OR length(source_url) <= 2048),
    filename       text CHECK (filename IS NULL OR length(filename) <= 255),
    mime           text CHECK (mime IS NULL OR length(mime) <= 255),
    bytes          bigint CHECK (bytes IS NULL OR bytes >= 0),
    storage_key    text,
    oe_node        text CHECK (oe_node IS NULL OR length(oe_node) <= 200),
    oe_signal_id   text,
    status         text NOT NULL DEFAULT 'sending' CHECK (status IN ('sending', 'indexed', 'failed')),
    error_code     text,
    error_message  text CHECK (error_message IS NULL OR length(error_message) <= 2000),
    created_by     text,
    created_at     timestamptz NOT NULL DEFAULT now(),
    finished_at    timestamptz,
    CHECK (status <> 'failed' OR error_message IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_fos_brain_ingests_created ON fos_brain_ingests (workspace_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_fos_brain_ingests_status ON fos_brain_ingests (workspace_id, status, created_at DESC);
SELECT fos_apply_tenancy('fos_brain_ingests');
