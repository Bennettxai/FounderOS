-- FounderOS X07 (4 of 4): the metering ledger, budgets and spend reservations
-- (SPEC §6.12, §7.1). The spend gate itself is X12.

-- Append-only usage ledger. cost_cents and credits are null when unknown; they
-- are never guessed.
CREATE TABLE IF NOT EXISTS fos_usage_events (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id    uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    at              timestamptz NOT NULL DEFAULT now(),
    kind            text NOT NULL CHECK (kind IN ('llm', 'compute', 'apify', 'stt', 'storage', 'oe', 'other')),
    quantity        numeric(20,6) NOT NULL DEFAULT 0 CHECK (quantity >= 0),
    unit            text NOT NULL,
    cost_cents      numeric(14,4) CHECK (cost_cents IS NULL OR cost_cents >= 0),
    credits         numeric(14,4),
    agent_id        uuid,
    computer_id     uuid,
    module          text,
    user_id         text,
    job_id          text,
    reservation_id  uuid,
    provider        text,
    provider_ref    text,
    model           text,
    tokens_in       bigint CHECK (tokens_in IS NULL OR tokens_in >= 0),
    tokens_out      bigint CHECK (tokens_out IS NULL OR tokens_out >= 0),
    tokens_cached   bigint CHECK (tokens_cached IS NULL OR tokens_cached >= 0)
);
CREATE INDEX IF NOT EXISTS idx_fos_usage_events_at ON fos_usage_events (workspace_id, at DESC);
CREATE INDEX IF NOT EXISTS idx_fos_usage_events_kind ON fos_usage_events (workspace_id, kind, at DESC);
CREATE INDEX IF NOT EXISTS idx_fos_usage_events_agent ON fos_usage_events (workspace_id, agent_id, at DESC) WHERE agent_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_fos_usage_events_computer ON fos_usage_events (workspace_id, computer_id, at DESC) WHERE computer_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_fos_usage_events_module ON fos_usage_events (workspace_id, module, at DESC) WHERE module IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_fos_usage_events_user ON fos_usage_events (workspace_id, user_id, at DESC) WHERE user_id IS NOT NULL;

CREATE OR REPLACE FUNCTION fos_usage_events_no_update() RETURNS trigger
LANGUAGE plpgsql AS $fn$
BEGIN
    RAISE EXCEPTION 'fos_usage_events is append-only';
END
$fn$;
DROP TRIGGER IF EXISTS fos_usage_events_append_only ON fos_usage_events;
CREATE TRIGGER fos_usage_events_append_only BEFORE UPDATE ON fos_usage_events
    FOR EACH ROW EXECUTE FUNCTION fos_usage_events_no_update();
SELECT fos_apply_tenancy('fos_usage_events', true);

-- Monthly caps per scope. scope_id is null only for the workspace scope.
CREATE TABLE IF NOT EXISTS fos_budgets (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    scope_kind    text NOT NULL CHECK (scope_kind IN ('workspace', 'module', 'agent', 'computer', 'person', 'kind')),
    scope_id      text,
    period        text NOT NULL DEFAULT 'month' CHECK (period IN ('month')),
    cap_cents     bigint NOT NULL CHECK (cap_cents >= 0),
    alert_pct     integer NOT NULL DEFAULT 80 CHECK (alert_pct BETWEEN 1 AND 100),
    hard_stop     boolean NOT NULL DEFAULT true,
    created_by    text,
    created_at    timestamptz NOT NULL DEFAULT now(),
    updated_at    timestamptz NOT NULL DEFAULT now(),
    CHECK ((scope_kind = 'workspace') = (scope_id IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_fos_budgets_scope
    ON fos_budgets (workspace_id, scope_kind, coalesce(scope_id, ''), period);
DROP TRIGGER IF EXISTS fos_budgets_touch ON fos_budgets;
CREATE TRIGGER fos_budgets_touch BEFORE UPDATE ON fos_budgets
    FOR EACH ROW EXECUTE FUNCTION fos_touch_updated_at();
SELECT fos_apply_tenancy('fos_budgets');

-- Money held before an action runs; settled with the actual or released.
CREATE TABLE IF NOT EXISTS fos_spend_reservations (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id    uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    scope           jsonb NOT NULL DEFAULT '{}'::jsonb,
    kind            text CHECK (kind IS NULL OR kind IN ('llm', 'compute', 'apify', 'stt', 'storage', 'oe', 'other')),
    estimate_cents  numeric(14,4) NOT NULL CHECK (estimate_cents >= 0),
    state           text NOT NULL DEFAULT 'held' CHECK (state IN ('held', 'settled', 'released', 'expired')),
    settled_cents   numeric(14,4) CHECK (settled_cents IS NULL OR settled_cents >= 0),
    usage_event_id  uuid,
    created_by      text,
    created_at      timestamptz NOT NULL DEFAULT now(),
    expires_at      timestamptz,
    settled_at      timestamptz,
    CHECK ((state = 'settled') = (settled_cents IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_fos_spend_reservations_state ON fos_spend_reservations (workspace_id, state, created_at DESC);
SELECT fos_apply_tenancy('fos_spend_reservations');
