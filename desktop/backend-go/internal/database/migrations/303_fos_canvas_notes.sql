-- FounderOS 2.2 C (spec/v3/workstreams/C-canvas.md §6, items C-44, C-80):
-- notes windows. A document is a list of blocks; each block is last writer
-- wins in server order (version), and co-editing is out of 2.2 (SPEC §10).
-- At most 2,000 blocks a document (service check). M's 315 adds the
-- RESTRICTIVE fos_share policies in P4.

CREATE TABLE IF NOT EXISTS fos_canvas_notes (
    id            uuid PRIMARY KEY,                      -- UUID v7, made in Go
    workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    title         text NOT NULL DEFAULT '' CHECK (char_length(title) <= 200),
    created_by    text NOT NULL CHECK (char_length(created_by) BETWEEN 1 AND 255),
    created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_fos_canvas_notes_ws ON fos_canvas_notes (workspace_id, created_at);
SELECT fos_apply_tenancy('fos_canvas_notes');

CREATE TABLE IF NOT EXISTS fos_canvas_note_blocks (
    id            uuid PRIMARY KEY,                      -- client UUID v7
    workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    doc_id        uuid NOT NULL REFERENCES fos_canvas_notes(id) ON DELETE CASCADE,
    -- A fractional index, compared bytewise, as window z is.
    ord           text COLLATE "C" NOT NULL CHECK (char_length(ord) BETWEEN 1 AND 64),
    kind          text NOT NULL CHECK (kind IN ('p', 'h1', 'h2', 'todo', 'bullet', 'code')),
    text          text NOT NULL DEFAULT '' CHECK (char_length(text) <= 8000),
    checked       boolean NOT NULL DEFAULT false,
    version       bigint NOT NULL DEFAULT 1 CHECK (version >= 1),
    updated_by    text NOT NULL CHECK (char_length(updated_by) BETWEEN 1 AND 255),
    updated_at    timestamptz NOT NULL DEFAULT now(),
    deleted_at    timestamptz
);
CREATE INDEX IF NOT EXISTS idx_fos_canvas_note_blocks_doc
    ON fos_canvas_note_blocks (workspace_id, doc_id, ord) WHERE deleted_at IS NULL;
SELECT fos_apply_tenancy('fos_canvas_note_blocks');
