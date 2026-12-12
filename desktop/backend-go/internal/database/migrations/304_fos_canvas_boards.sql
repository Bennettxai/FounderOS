-- FounderOS 2.2 C (spec/v3/workstreams/C-canvas.md §6, items C-46, C-80):
-- canvas_board windows. Pen strokes (at most 2,000 points each), sticky
-- notes and text; each item is last writer wins, at most 2,000 items a board
-- (service checks). No shape library and no connectors (Q-C-7). M's 315
-- adds the RESTRICTIVE fos_share policies in P4.

CREATE TABLE IF NOT EXISTS fos_canvas_boards (
    id            uuid PRIMARY KEY,                      -- UUID v7, made in Go
    workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    title         text NOT NULL DEFAULT '' CHECK (char_length(title) <= 200),
    created_by    text NOT NULL CHECK (char_length(created_by) BETWEEN 1 AND 255),
    created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_fos_canvas_boards_ws ON fos_canvas_boards (workspace_id, created_at);
SELECT fos_apply_tenancy('fos_canvas_boards');

CREATE TABLE IF NOT EXISTS fos_canvas_board_items (
    id            uuid PRIMARY KEY,                      -- client UUID v7
    workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    board_id      uuid NOT NULL REFERENCES fos_canvas_boards(id) ON DELETE CASCADE,
    kind          text NOT NULL CHECK (kind IN ('stroke', 'sticky', 'text')),
    data          jsonb NOT NULL CHECK (jsonb_typeof(data) = 'object' AND octet_length(data::text) <= 16384),
    z             text COLLATE "C" NOT NULL CHECK (char_length(z) BETWEEN 1 AND 64),
    version       bigint NOT NULL DEFAULT 1 CHECK (version >= 1),
    updated_by    text NOT NULL CHECK (char_length(updated_by) BETWEEN 1 AND 255),
    updated_at    timestamptz NOT NULL DEFAULT now(),
    deleted_at    timestamptz
);
CREATE INDEX IF NOT EXISTS idx_fos_canvas_board_items_board
    ON fos_canvas_board_items (workspace_id, board_id, z) WHERE deleted_at IS NULL;
SELECT fos_apply_tenancy('fos_canvas_board_items');
