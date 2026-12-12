-- FounderOS 2.2 B (spec/v3/workstreams/B-brain.md §12, B-73): the Instrument's
-- settings per person per workspace: Calm, Show all documents and the last
-- level. Each person reads and writes only their own row (Go filters by the
-- session's user; RLS holds the workspace). Guests never read it: no
-- fos_share policy.

CREATE TABLE IF NOT EXISTS fos_instrument_prefs (
    workspace_id  uuid        NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    user_id       text        NOT NULL CHECK (length(user_id) BETWEEN 1 AND 255),
    calm          boolean     NOT NULL DEFAULT false,
    show_all_docs boolean     NOT NULL DEFAULT false,
    last_level    text        CHECK (last_level IN ('dial', 'department', 'documents')),
    updated_at    timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (workspace_id, user_id)
);
SELECT fos_apply_tenancy('fos_instrument_prefs');
