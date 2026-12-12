-- FounderOS M03 Content Lab §4.1, 2 of 3: every costed run Go starts on the
-- fork, with its reservation, approval and the settled cost.
CREATE TABLE IF NOT EXISTS fos_lab_runs (
    id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id      uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    cintel_run_id     uuid,
    line              text NOT NULL,
    kind              text NOT NULL,
    scope             jsonb NOT NULL DEFAULT '{}'::jsonb,
    scheduled         boolean NOT NULL DEFAULT false,
    reservation_id    uuid REFERENCES fos_spend_reservations(id) ON DELETE SET NULL,
    approval_id       uuid REFERENCES fos_approvals(id) ON DELETE SET NULL,
    estimate_cents    integer NOT NULL DEFAULT 0 CHECK (estimate_cents >= 0),
    settled_cents     integer CHECK (settled_cents >= 0),
    cost_unknown      boolean NOT NULL DEFAULT false,
    state             text NOT NULL DEFAULT 'planned'
                      CHECK (state IN ('planned', 'queued', 'running', 'done', 'failed', 'stopped', 'refused')),
    refused_reason    text,
    requested_by_kind text NOT NULL CHECK (requested_by_kind IN ('user', 'agent', 'system')),
    requested_by_id   text,
    idempotency_key   text,
    progress          jsonb NOT NULL DEFAULT '{}'::jsonb,
    started_at        timestamptz NOT NULL DEFAULT now(),
    finished_at       timestamptz,
    error             text,
    UNIQUE (workspace_id, cintel_run_id),
    UNIQUE (workspace_id, idempotency_key)
);
CREATE INDEX IF NOT EXISTS idx_fos_lab_runs_line ON fos_lab_runs (workspace_id, line, started_at);
CREATE INDEX IF NOT EXISTS idx_fos_lab_runs_state ON fos_lab_runs (workspace_id, state);
SELECT fos_apply_tenancy('fos_lab_runs');

-- §6.8 exactly once: the second guard on the usage pull. M11's key covers
-- MIOSA rows only; the Lab's rows carry provider_ref cintel:<outbox id>.
CREATE UNIQUE INDEX IF NOT EXISTS uq_fos_usage_events_cintel_ref
    ON fos_usage_events (workspace_id, provider, provider_ref) WHERE provider_ref LIKE 'cintel:%';
