-- FounderOS 2.2 B (spec/v3/workstreams/B-brain.md §12, B-61): the K6 event
-- log. Every Brain event Go emits (after coalescing) is kept here for 7 days
-- and at most 50,000 rows per workspace (brainevents prunes hourly), and
-- Replay the week reads it. body is the event's K6 JSON: targets are node
-- ids and uris, never document content. graph.changed is a K6 type too, so
-- the type CHECK takes graph.* beside the spec's knowledge, ingest and node.
-- Guests never read it: no fos_share policy. 333 and 334 stay reserved for B.

CREATE TABLE IF NOT EXISTS fos_brain_events (
    workspace_id uuid        NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    id           uuid        NOT NULL,
    type         text        NOT NULL CHECK (type ~ '^(knowledge|ingest|node|graph)\.[a-z_]+$'),
    at           timestamptz NOT NULL,
    agent_id     uuid,
    run_id       uuid,
    body         jsonb       NOT NULL CHECK (pg_column_size(body) <= 2048),
    PRIMARY KEY (workspace_id, at, id)
);
SELECT fos_apply_tenancy('fos_brain_events');
