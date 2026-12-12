-- FounderOS M06 (2 of 5): machine tokens (§4.3, SPEC §6.8). Only the SHA-256
-- of a token is stored; the token itself is shown once. A token names its
-- workspace (fosw_<workspace>_<random>), so the lookup runs under RLS inside
-- that workspace's transaction: there is no cross-workspace query.

CREATE TABLE IF NOT EXISTS fos_worker_tokens (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id    uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    computer_id     uuid NOT NULL REFERENCES fos_computers(id) ON DELETE CASCADE,
    token_hash      bytea NOT NULL CHECK (octet_length(token_hash) = 32),
    hint            text NOT NULL,
    created_by      text,
    created_at      timestamptz NOT NULL DEFAULT now(),
    last_used_at    timestamptz,
    revoked_at      timestamptz,
    revoked_reason  text
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_fos_worker_tokens_hash ON fos_worker_tokens (workspace_id, token_hash);
CREATE UNIQUE INDEX IF NOT EXISTS uq_fos_worker_tokens_live ON fos_worker_tokens (computer_id) WHERE revoked_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_fos_worker_tokens_computer ON fos_worker_tokens (workspace_id, computer_id, created_at DESC);
SELECT fos_apply_tenancy('fos_worker_tokens');
