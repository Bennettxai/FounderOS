-- FounderOS 2.1 W01-SEC-11a (spec/v2/workstreams/W01-security.md §5.5, §7;
-- research 06 §4.6): every sealed workspace secret names the key that sealed
-- it and is bound to where it lives.
--
--   key_id       which key sealed the value. 'v1' is TOKEN_ENCRYPTION_KEY,
--                the only key today; Gate B's KMS envelope (SEC-17) adds
--                per-workspace data keys under new ids without touching rows
--                sealed under v1.
--   aad_version  0: sealed with no additional data (every row before this
--                migration); 1: sealed with AAD = '<workspace_id>/<slug>/<name>',
--                so a value copied to another workspace, slug or name fails
--                to open. platform.Secrets.Reseal moves rows from 0 to 1, once
--                per workspace at boot; it is idempotent.
--
-- No new table; fos_workspace_secrets keeps its forced RLS and policy
-- (migration 166).
ALTER TABLE fos_workspace_secrets ADD COLUMN IF NOT EXISTS key_id text NOT NULL DEFAULT 'v1'
    CHECK (key_id ~ '^[a-z0-9][a-z0-9_-]{0,31}$');
ALTER TABLE fos_workspace_secrets ADD COLUMN IF NOT EXISTS aad_version smallint NOT NULL DEFAULT 0
    CHECK (aad_version IN (0, 1));
