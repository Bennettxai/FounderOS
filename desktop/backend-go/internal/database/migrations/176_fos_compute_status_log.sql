-- FounderOS M06 (3 of 5): every status change of a registry row (§4.3).
-- Rows older than 90 days are deleted by fos-compute-retention (P6).

CREATE TABLE IF NOT EXISTS fos_computer_status_log (
    id               bigserial PRIMARY KEY,
    workspace_id     uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    computer_id      uuid NOT NULL REFERENCES fos_computers(id) ON DELETE CASCADE,
    at               timestamptz NOT NULL DEFAULT now(),
    from_status      text,
    to_status        text NOT NULL,
    provider_status  text,
    reason           text,
    source           text NOT NULL CHECK (source IN ('poll', 'track', 'webhook', 'action', 'heartbeat', 'sweep'))
);
CREATE INDEX IF NOT EXISTS idx_fos_computer_status_log ON fos_computer_status_log (workspace_id, computer_id, at DESC);
SELECT fos_apply_tenancy('fos_computer_status_log');
