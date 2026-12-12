-- FounderOS X07 (2 of 4): idempotency records and the activity log
-- (SPEC §6.3, §6.5, §6.11, §7.1).

-- Stored results of create and money actions, keyed by Idempotency-Key and the
-- exact route. response_status 0 marks a request still in flight. Rows older
-- than 24 h are ignored and swept.
CREATE TABLE IF NOT EXISTS fos_idempotency (
    workspace_id     uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    key              text NOT NULL CHECK (length(key) BETWEEN 1 AND 255),
    route            text NOT NULL,
    request_hash     text NOT NULL,
    response_status  integer NOT NULL DEFAULT 0,
    response_type    text,
    response_body    bytea,
    created_at       timestamptz NOT NULL DEFAULT now(),
    UNIQUE (workspace_id, key, route)
);
CREATE INDEX IF NOT EXISTS idx_fos_idempotency_created ON fos_idempotency (workspace_id, created_at);
SELECT fos_apply_tenancy('fos_idempotency');

-- Append-only activity log. Every state change writes one row and emits the
-- matching workspace event; the row id is the event id (Last-Event-ID).
CREATE TABLE IF NOT EXISTS fos_activity (
    id            bigserial PRIMARY KEY,
    workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    at            timestamptz NOT NULL DEFAULT now(),
    actor_kind    text NOT NULL CHECK (actor_kind IN ('user', 'agent', 'system', 'machine')),
    actor_id      text,
    topic         text NOT NULL CHECK (topic IN (
                      'agents', 'threads', 'approvals', 'studio', 'compute', 'brain', 'skills',
                      'usage', 'connections', 'contentlab', 'funnel', 'settings', 'activity')),
    type          text NOT NULL CHECK (type ~ '^[a-z][a-z0-9_.]{0,63}$'),
    subject_kind  text,
    subject_id    text,
    summary       text NOT NULL DEFAULT '' CHECK (length(summary) <= 500),
    data          jsonb NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS idx_fos_activity_ws_id ON fos_activity (workspace_id, id);
CREATE INDEX IF NOT EXISTS idx_fos_activity_ws_at ON fos_activity (workspace_id, at DESC);
CREATE INDEX IF NOT EXISTS idx_fos_activity_ws_topic ON fos_activity (workspace_id, topic, id);
CREATE INDEX IF NOT EXISTS idx_fos_activity_ws_subject ON fos_activity (workspace_id, subject_kind, subject_id);

-- Append-only for everyone: rows are never edited. Deletes happen only by the
-- workspace cascade (fos_app has no DELETE grant).
CREATE OR REPLACE FUNCTION fos_activity_no_update() RETURNS trigger
LANGUAGE plpgsql AS $fn$
BEGIN
    RAISE EXCEPTION 'fos_activity is append-only';
END
$fn$;
DROP TRIGGER IF EXISTS fos_activity_append_only ON fos_activity;
CREATE TRIGGER fos_activity_append_only BEFORE UPDATE ON fos_activity
    FOR EACH ROW EXECUTE FUNCTION fos_activity_no_update();
SELECT fos_apply_tenancy('fos_activity', true);
