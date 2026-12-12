-- FounderOS 2.2 M (spec/v3/workstreams/M-multiplayer.md §7.1, item M-01;
-- SPEC CR40): the canvas op journal. canvassync.Commit writes one row per
-- committed batch, in the same transaction as the window and group rows and
-- the space's seq, so an ack means durable and a client can resume from any
-- seq the journal still holds (CONTRACTS K3).
--
-- ops is the validated, normalised batch (clamped numbers, stripped titles,
-- defaults filled), which replays to the same rows through canvassync.Apply.
-- (space_id, op_id) is unique: a repeated op_id returns the original ack,
-- and two concurrent duplicates serialise on this index. The key leads with
-- workspace_id, as every FounderOS key does (M §7.1); space ids are unique,
-- so that changes nothing about which duplicates it catches.
--
-- Rows are never edited: fos_app may insert, read and delete (the retention
-- job, M-13), and UPDATE is revoked.
--
-- actor_id allows 255 characters, as K1's ActorRef and C's created_by_id do
-- (CONTRACTS: user ids are text up to 255), not the 128 of M §7.1's sketch.

-- C's migration 300 creates seq; this is a no-op unless it ever doesn't (Q-M-1).
ALTER TABLE fos_canvas_spaces ADD COLUMN IF NOT EXISTS seq bigint NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS fos_canvas_ops (
    workspace_id uuid        NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    space_id     uuid        NOT NULL REFERENCES fos_canvas_spaces(id) ON DELETE CASCADE,
    seq          bigint      NOT NULL CHECK (seq >= 1),
    op_id        uuid        NOT NULL,
    actor_kind   text        NOT NULL CHECK (actor_kind IN ('member', 'guest', 'agent', 'system')),
    actor_id     text        NOT NULL CHECK (char_length(actor_id) BETWEEN 1 AND 255),
    ops          jsonb       NOT NULL CHECK (jsonb_typeof(ops) = 'array' AND jsonb_array_length(ops) BETWEEN 1 AND 100),
    at           timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (workspace_id, space_id, seq),
    CONSTRAINT fos_canvas_ops_op_id UNIQUE (workspace_id, space_id, op_id)
);
CREATE INDEX IF NOT EXISTS idx_fos_canvas_ops_at ON fos_canvas_ops (workspace_id, space_id, at);
SELECT fos_apply_tenancy('fos_canvas_ops');
REVOKE UPDATE ON fos_canvas_ops FROM fos_app;
