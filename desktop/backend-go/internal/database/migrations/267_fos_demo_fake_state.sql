-- FounderOS 2.1 W12 (spec/v2/workstreams/W12-demo.md §3.6, §5): what the
-- fakes a demo workspace uses have changed (computers started, deals moved,
-- posts published, documents added), so the workspace stays the same across
-- restarts while filming. Keyed by fake and key, under the demo workspace's
-- RLS. A real workspace can never hold a row (fos_demo_only, migration 266):
-- install-wide test fakes (FOS_FAKES) keep their in-memory store.
CREATE TABLE IF NOT EXISTS fos_demo_fake_state (
    workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    fake          text NOT NULL CHECK (fake ~ '^[a-z][a-z0-9_]{1,30}$'),
    key           text NOT NULL CHECK (length(key) BETWEEN 1 AND 200),
    value         jsonb NOT NULL CHECK (pg_column_size(value) <= 262144),
    updated_at    timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (workspace_id, fake, key)
);
SELECT fos_apply_tenancy('fos_demo_fake_state');

DROP TRIGGER IF EXISTS fos_demo_fake_state_demo_only ON fos_demo_fake_state;
CREATE TRIGGER fos_demo_fake_state_demo_only BEFORE INSERT OR UPDATE ON fos_demo_fake_state
    FOR EACH ROW EXECUTE FUNCTION fos_demo_only();
DROP TRIGGER IF EXISTS fos_demo_fake_state_touch ON fos_demo_fake_state;
CREATE TRIGGER fos_demo_fake_state_touch BEFORE UPDATE ON fos_demo_fake_state
    FOR EACH ROW EXECUTE FUNCTION fos_touch_updated_at();
