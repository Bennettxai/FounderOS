-- FounderOS M06 (4 of 5): every lifecycle action, with the statement the
-- person confirmed, its spend hold and its Idempotency-Key (§4.3, §6.7).

CREATE TABLE IF NOT EXISTS fos_compute_actions (
    id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id         uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    computer_id          uuid REFERENCES fos_computers(id) ON DELETE CASCADE,
    action               text NOT NULL CHECK (action IN ('create', 'start', 'stop', 'restart', 'pause', 'resume',
                             'extend', 'resize', 'delete', 'wake', 'sleep', 'keepalive')),
    params               jsonb NOT NULL DEFAULT '{}'::jsonb,
    actor_kind           text NOT NULL CHECK (actor_kind IN ('user', 'agent', 'system')),
    actor_id             text,
    confirmed_statement  text,
    approval_id          uuid REFERENCES fos_approvals(id) ON DELETE SET NULL,
    reservation_id       uuid REFERENCES fos_spend_reservations(id) ON DELETE SET NULL,
    idempotency_key      text,
    estimate_cents       integer,
    state                text NOT NULL DEFAULT 'queued' CHECK (state IN ('queued', 'sent', 'done', 'failed')),
    provider_request_id  text,
    error_code           text,
    error_message        text,
    created_at           timestamptz NOT NULL DEFAULT now(),
    sent_at              timestamptz,
    finished_at          timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_fos_compute_actions_idem
    ON fos_compute_actions (workspace_id, action, idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_fos_compute_actions_computer ON fos_compute_actions (workspace_id, computer_id, created_at DESC);
SELECT fos_apply_tenancy('fos_compute_actions');
