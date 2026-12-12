-- FounderOS M06 (5 of 5): MIOSA webhook deliveries (§4.3, §6.6). The receiver
-- is P6 and off by default; a delivery whose workspace can't be resolved is
-- logged and dropped, never stored without a workspace.

CREATE TABLE IF NOT EXISTS fos_compute_webhook_inbox (
    id            bigserial PRIMARY KEY,
    workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    delivery_id   text NOT NULL,
    event         text NOT NULL,
    provider_id   text,
    payload       jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (octet_length(payload::text) <= 65536),
    received_at   timestamptz NOT NULL DEFAULT now(),
    processed_at  timestamptz,
    error         text
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_fos_compute_webhook_inbox ON fos_compute_webhook_inbox (workspace_id, delivery_id);
SELECT fos_apply_tenancy('fos_compute_webhook_inbox');
