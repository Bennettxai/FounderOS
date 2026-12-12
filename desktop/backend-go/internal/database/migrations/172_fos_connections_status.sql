-- FounderOS M10 Connections (1 of 2): the latest check of every connection
-- subject (spec/modules/M10-connections.md §4.2). One row per (workspace,
-- slug, capability, subject user); capability '' is the entry's main check,
-- subject_user_id is set for per-user OAuth checks. cred_fp is the first 16
-- bytes of HMAC-SHA256(TOKEN_ENCRYPTION_KEY, the credential) at check time,
-- so a check made against an older key never makes the new one Live. detail
-- has passed through the redactor and never holds a credential.
CREATE TABLE IF NOT EXISTS fos_connection_status (
    id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id     uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    slug             text NOT NULL CHECK (slug ~ '^[a-z][a-z0-9]{1,31}$'),
    capability       text NOT NULL DEFAULT '' CHECK (capability ~ '^([a-z][a-z0-9_]{0,31})?$'),
    subject_user_id  text,
    ok               boolean NOT NULL,
    checked_at       timestamptz NOT NULL,
    ok_at            timestamptz,
    cred_fp          bytea NOT NULL CHECK (octet_length(cred_fp) = 16),
    latency_ms       integer CHECK (latency_ms IS NULL OR latency_ms >= 0),
    http_status      integer CHECK (http_status IS NULL OR http_status BETWEEN 100 AND 599),
    error_code       text CHECK (error_code IS NULL OR error_code IN ('unauthorized', 'timeout', 'unreachable', 'refused', 'bad_response')),
    detail           text CHECK (detail IS NULL OR length(detail) <= 500),
    degraded         boolean NOT NULL DEFAULT false,
    warnings         jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(warnings) = 'array'),
    meta             jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(meta) = 'object'),
    fake             boolean NOT NULL,
    CHECK (ok = (error_code IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_fos_connection_status_subject
    ON fos_connection_status (workspace_id, slug, capability, coalesce(subject_user_id, ''));
CREATE INDEX IF NOT EXISTS idx_fos_connection_status_checked ON fos_connection_status (workspace_id, checked_at);
SELECT fos_apply_tenancy('fos_connection_status');

-- Members of the scoped workspace connected to an upstream OAuth provider.
-- Tokens stay per user in upstream's tables; FounderOS reads only who is
-- connected (the "3 members connected" line), never a token.
CREATE OR REPLACE FUNCTION fos_connection_members(provider text) RETURNS SETOF text
LANGUAGE sql SECURITY DEFINER STABLE SET search_path = public, pg_temp AS $fn$
    SELECT DISTINCT ui.user_id::text
    FROM user_integrations ui
    JOIN workspace_members wm ON wm.user_id = ui.user_id
        AND wm.workspace_id = fos_scope_workspace()
        AND coalesce(wm.status, 'active') = 'active'
    WHERE ui.provider_id = provider AND coalesce(ui.status, 'connected') = 'connected'
$fn$;
REVOKE ALL ON FUNCTION fos_connection_members(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fos_connection_members(text) TO fos_app;
