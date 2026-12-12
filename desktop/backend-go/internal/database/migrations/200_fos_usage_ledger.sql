-- FounderOS M11 ledger (1 of 2): rollups, budget alerts, calibrated estimates,
-- and the platform column, index and check additions of
-- spec/modules/M11-usage.md §4.1.

-- §4.1 fos_usage_events: the llm columns (169 already has them; kept for a
-- database migrated before they were added) and the provider dedupe key.
-- The key covers the providers FounderOS pulls from (MIOSA sessions and the
-- derived hours): llm rows carry the model's message id, which the stub
-- provider repeats for a repeated prompt, so they aren't deduplicated here.
ALTER TABLE fos_usage_events ADD COLUMN IF NOT EXISTS model text;
ALTER TABLE fos_usage_events ADD COLUMN IF NOT EXISTS tokens_in bigint;
ALTER TABLE fos_usage_events ADD COLUMN IF NOT EXISTS tokens_out bigint;
ALTER TABLE fos_usage_events ADD COLUMN IF NOT EXISTS tokens_cached bigint;
CREATE INDEX IF NOT EXISTS idx_fos_usage_events_ws_at ON fos_usage_events (workspace_id, at);
CREATE UNIQUE INDEX IF NOT EXISTS uq_fos_usage_events_provider_ref
    ON fos_usage_events (workspace_id, provider, provider_ref) WHERE provider_ref IS NOT NULL AND provider = 'miosa';

-- §4.1 fos_budgets: one budget per scope, alert between 1 and 99 %. The
-- $1.00 floor on cap_cents is checked by the API (400), so platform tests
-- that hold tiny caps keep working.
CREATE UNIQUE INDEX IF NOT EXISTS uq_fos_budgets_scope_m11
    ON fos_budgets (workspace_id, scope_kind, coalesce(scope_id, ''));
ALTER TABLE fos_budgets DROP CONSTRAINT IF EXISTS fos_budgets_alert_pct_check;
ALTER TABLE fos_budgets DROP CONSTRAINT IF EXISTS fos_budgets_alert_pct_m11;
ALTER TABLE fos_budgets ADD CONSTRAINT fos_budgets_alert_pct_m11 CHECK (alert_pct BETWEEN 1 AND 99);

-- §4.1 fos_spend_reservations: the calibration key.
ALTER TABLE fos_spend_reservations ADD COLUMN IF NOT EXISTS key text;

-- §4.2 rollups: one row per workspace, UTC hour and dimension set, kept in
-- the inserting transaction by fos_usage_rollup_ins. known_cents is numeric
-- (not bigint) so a view's total equals the exact sum of its events.
CREATE TABLE IF NOT EXISTS fos_usage_rollups (
    workspace_id   uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    hour           timestamptz NOT NULL,
    kind           text NOT NULL,
    module         text,
    agent_id       uuid,
    computer_id    uuid,
    user_id        text,
    provider       text,
    model          text,
    unit           text NOT NULL,
    dim_key        text NOT NULL,
    known_cents    numeric(18,4) NOT NULL DEFAULT 0,
    unknown_count  integer NOT NULL DEFAULT 0,
    event_count    integer NOT NULL DEFAULT 0,
    quantity       numeric(24,6) NOT NULL DEFAULT 0,
    credits        numeric(18,4),
    tokens_in      bigint,
    tokens_out     bigint,
    tokens_cached  bigint,
    PRIMARY KEY (workspace_id, hour, dim_key)
);
CREATE INDEX IF NOT EXISTS idx_fos_usage_rollups_kind ON fos_usage_rollups (workspace_id, kind, hour);
CREATE INDEX IF NOT EXISTS idx_fos_usage_rollups_agent ON fos_usage_rollups (workspace_id, agent_id, hour) WHERE agent_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_fos_usage_rollups_computer ON fos_usage_rollups (workspace_id, computer_id, hour) WHERE computer_id IS NOT NULL;
SELECT fos_apply_tenancy('fos_usage_rollups');

-- §6.2 attribution: an event with a computer and no agent, module or person
-- takes them from the M06 assignment at write time (studio when the machine
-- is assigned to Studio, else compute).
CREATE OR REPLACE FUNCTION fos_usage_events_attribute() RETURNS trigger
LANGUAGE plpgsql AS $fn$
DECLARE
    a_kind text;
    a_id   text;
BEGIN
    IF NEW.computer_id IS NULL THEN
        RETURN NEW;
    END IF;
    SELECT assigned_kind, assigned_id INTO a_kind, a_id
    FROM fos_computers WHERE id = NEW.computer_id AND workspace_id = NEW.workspace_id;
    IF NOT FOUND THEN
        RETURN NEW;
    END IF;
    IF NEW.module IS NULL THEN
        NEW.module := CASE WHEN a_kind = 'studio' THEN 'studio' ELSE 'compute' END;
    END IF;
    IF NEW.agent_id IS NULL AND a_kind = 'agent' AND a_id ~ '^[0-9a-fA-F-]{36}$' THEN
        NEW.agent_id := a_id::uuid;
    END IF;
    IF NEW.user_id IS NULL AND a_kind = 'person' THEN
        NEW.user_id := a_id;
    END IF;
    RETURN NEW;
END
$fn$;
DROP TRIGGER IF EXISTS fos_usage_events_attribute ON fos_usage_events;
CREATE TRIGGER fos_usage_events_attribute BEFORE INSERT ON fos_usage_events
    FOR EACH ROW EXECUTE FUNCTION fos_usage_events_attribute();

CREATE OR REPLACE FUNCTION fos_usage_rollup_ins() RETURNS trigger
LANGUAGE plpgsql AS $fn$
DECLARE
    h timestamptz := date_trunc('hour', NEW.at, 'UTC');
    k text := md5(concat_ws('|', NEW.kind, NEW.unit, coalesce(NEW.module, ''), coalesce(NEW.agent_id::text, ''),
        coalesce(NEW.computer_id::text, ''), coalesce(NEW.user_id, ''), coalesce(NEW.provider, ''), coalesce(NEW.model, '')));
BEGIN
    INSERT INTO fos_usage_rollups AS r (workspace_id, hour, kind, module, agent_id, computer_id, user_id, provider, model,
        unit, dim_key, known_cents, unknown_count, event_count, quantity, credits, tokens_in, tokens_out, tokens_cached)
    VALUES (NEW.workspace_id, h, NEW.kind, NEW.module, NEW.agent_id, NEW.computer_id, NEW.user_id, NEW.provider,
        NEW.model, NEW.unit, k, coalesce(NEW.cost_cents, 0), CASE WHEN NEW.cost_cents IS NULL THEN 1 ELSE 0 END, 1,
        NEW.quantity, NEW.credits, NEW.tokens_in, NEW.tokens_out, NEW.tokens_cached)
    ON CONFLICT (workspace_id, hour, dim_key) DO UPDATE SET
        known_cents   = r.known_cents + EXCLUDED.known_cents,
        unknown_count = r.unknown_count + EXCLUDED.unknown_count,
        event_count   = r.event_count + 1,
        quantity      = r.quantity + EXCLUDED.quantity,
        credits       = CASE WHEN EXCLUDED.credits IS NULL THEN r.credits ELSE coalesce(r.credits, 0) + EXCLUDED.credits END,
        tokens_in     = CASE WHEN EXCLUDED.tokens_in IS NULL THEN r.tokens_in ELSE coalesce(r.tokens_in, 0) + EXCLUDED.tokens_in END,
        tokens_out    = CASE WHEN EXCLUDED.tokens_out IS NULL THEN r.tokens_out ELSE coalesce(r.tokens_out, 0) + EXCLUDED.tokens_out END,
        tokens_cached = CASE WHEN EXCLUDED.tokens_cached IS NULL THEN r.tokens_cached ELSE coalesce(r.tokens_cached, 0) + EXCLUDED.tokens_cached END;
    RETURN NEW;
END
$fn$;
DROP TRIGGER IF EXISTS fos_usage_rollup_ins ON fos_usage_events;
CREATE TRIGGER fos_usage_rollup_ins AFTER INSERT ON fos_usage_events
    FOR EACH ROW EXECUTE FUNCTION fos_usage_rollup_ins();

-- §4.2 alerts: one row per budget, period and level, so each fires once.
CREATE TABLE IF NOT EXISTS fos_budget_alerts (
    id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id      uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    budget_id         uuid NOT NULL REFERENCES fos_budgets(id) ON DELETE CASCADE,
    period_start      date NOT NULL,
    level             text NOT NULL CHECK (level IN ('alert', 'cap')),
    spent_cents       numeric(18,4) NOT NULL,
    cap_cents         bigint NOT NULL,
    fired_at          timestamptz NOT NULL DEFAULT now(),
    notification_ids  text[] NOT NULL DEFAULT '{}',
    UNIQUE (budget_id, period_start, level)
);
CREATE INDEX IF NOT EXISTS idx_fos_budget_alerts ON fos_budget_alerts (workspace_id, budget_id, fired_at DESC);
SELECT fos_apply_tenancy('fos_budget_alerts');

-- §4.2 / §6.4 calibrated estimates: EMA (alpha 0.3) of actual over estimate.
CREATE TABLE IF NOT EXISTS fos_spend_estimates (
    workspace_id         uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    key                  text NOT NULL,
    samples              integer NOT NULL DEFAULT 0,
    ratio                numeric(8,4) NOT NULL DEFAULT 1,
    last_estimate_cents  numeric(14,4),
    last_actual_cents    numeric(14,4),
    updated_at           timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (workspace_id, key)
);
SELECT fos_apply_tenancy('fos_spend_estimates');

-- Settle feeds calibration: a reservation with a key that goes held ->
-- settled folds actual / base into its estimate row.
CREATE OR REPLACE FUNCTION fos_spend_calibrate() RETURNS trigger
LANGUAGE plpgsql AS $fn$
DECLARE
    base numeric := coalesce((NEW.scope->>'key_base_cents')::numeric, (NEW.scope->>'base_cents')::numeric, NEW.estimate_cents);
BEGIN
    IF NEW.key IS NULL OR NEW.state <> 'settled' OR OLD.state <> 'held' OR NEW.settled_cents IS NULL OR base IS NULL OR base <= 0 THEN
        RETURN NEW;
    END IF;
    INSERT INTO fos_spend_estimates AS e (workspace_id, key, samples, ratio, last_estimate_cents, last_actual_cents, updated_at)
    VALUES (NEW.workspace_id, NEW.key, 1, round(0.3 * (NEW.settled_cents / base) + 0.7, 4), base, NEW.settled_cents, now())
    ON CONFLICT (workspace_id, key) DO UPDATE SET
        samples = e.samples + 1,
        ratio = round(0.3 * (NEW.settled_cents / base) + 0.7 * e.ratio, 4),
        last_estimate_cents = base,
        last_actual_cents = NEW.settled_cents,
        updated_at = now();
    RETURN NEW;
END
$fn$;
DROP TRIGGER IF EXISTS fos_spend_calibrate ON fos_spend_reservations;
CREATE TRIGGER fos_spend_calibrate AFTER UPDATE OF state ON fos_spend_reservations
    FOR EACH ROW EXECUTE FUNCTION fos_spend_calibrate();
