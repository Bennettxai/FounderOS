-- FounderOS 2.1 W01-SEC-16a and 16b (spec/v2/workstreams/W01-security.md
-- §5.5, §7): the minimal security event log.
--
-- One row per security event: a sign-in, a failed sign-in, an MFA change, a
-- role change, a key created, replaced or deleted, an approval decision, an
-- export, a refused demo egress. Two kinds of row:
--
--   * workspace rows (workspace_id set) sit under the workspace policy, so a
--     workspace's owner and admins read only their own (fos_app: SELECT and
--     INSERT, nothing else);
--   * install rows (workspace_id NULL: sign-in, MFA, anything about an
--     account rather than a workspace) are written only through the SECURITY
--     DEFINER fos_record_install_event and read by no app role, because the
--     workspace policy never matches NULL.
--
-- Append-only (16b): fos_app holds no UPDATE or DELETE, bos_app holds
-- nothing, and a trigger refuses UPDATE, DELETE and TRUNCATE for every role,
-- the migrator included. There is no foreign key to workspaces on purpose: a
-- deleted workspace leaves its events behind (unreadable, since no one is a
-- member any more) instead of cascading them away. Retention and off-box
-- shipping are Gate B (SEC-24).
--
-- detail is redacted by the writer (never a token, a password, a code or a
-- key) and capped at 4 KB; user_agent at 300 characters.

CREATE TABLE IF NOT EXISTS fos_security_events (
    id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id   uuid,
    occurred_at    timestamptz NOT NULL DEFAULT now(),
    actor_user_id  text CHECK (actor_user_id IS NULL OR length(actor_user_id) BETWEEN 1 AND 255),
    actor_kind     text NOT NULL CHECK (actor_kind IN ('user', 'machine', 'system')),
    ip             text CHECK (ip IS NULL OR length(ip) <= 64),
    user_agent     text CHECK (user_agent IS NULL OR length(user_agent) <= 300),
    action         text NOT NULL CHECK (action IN (
                       'sign_in', 'sign_in_failed', 'mfa_challenge_failed', 'mfa_enrolled',
                       'mfa_removed', 'mfa_recovery_codes_created', 'mfa_recovery_code_used',
                       'reauth', 'reauth_failed', 'password_reset', 'role_changed',
                       'key_created', 'key_replaced', 'key_deleted',
                       'approval_approved', 'approval_rejected', 'export', 'demo_egress_refused')),
    target_kind    text CHECK (target_kind IS NULL OR length(target_kind) BETWEEN 1 AND 64),
    target_id      text CHECK (target_id IS NULL OR length(target_id) BETWEEN 1 AND 255),
    outcome        text NOT NULL CHECK (outcome IN ('ok', 'denied', 'error')),
    detail         jsonb NOT NULL DEFAULT '{}'::jsonb
                   CHECK (jsonb_typeof(detail) = 'object' AND octet_length(detail::text) <= 4096)
);
CREATE INDEX IF NOT EXISTS idx_fos_security_events_ws ON fos_security_events (workspace_id, occurred_at DESC);
CREATE INDEX IF NOT EXISTS idx_fos_security_events_actor ON fos_security_events (actor_user_id, occurred_at DESC);
SELECT fos_apply_tenancy('fos_security_events', true);
REVOKE UPDATE, DELETE, TRUNCATE ON fos_security_events FROM fos_app;
REVOKE ALL ON fos_security_events FROM bos_app;
REVOKE ALL ON fos_security_events FROM PUBLIC;

CREATE OR REPLACE FUNCTION fos_security_events_append_only() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
BEGIN
    RAISE EXCEPTION 'founderos: security events are append-only (% refused)', TG_OP USING ERRCODE = '42501';
END
$fn$;
REVOKE ALL ON FUNCTION fos_security_events_append_only() FROM PUBLIC;

DROP TRIGGER IF EXISTS fos_security_events_append_only_row ON fos_security_events;
CREATE TRIGGER fos_security_events_append_only_row
    BEFORE UPDATE OR DELETE ON fos_security_events
    FOR EACH ROW EXECUTE FUNCTION fos_security_events_append_only();
DROP TRIGGER IF EXISTS fos_security_events_append_only_truncate ON fos_security_events;
CREATE TRIGGER fos_security_events_append_only_truncate
    BEFORE TRUNCATE ON fos_security_events
    FOR EACH STATEMENT EXECUTE FUNCTION fos_security_events_append_only();

-- An install row: an event about an account, not a workspace (sign-in, MFA).
-- Called on FounderOS's pool before or outside any workspace scope; it writes
-- one row and returns nothing, so it can't be used to read the log.
CREATE OR REPLACE FUNCTION fos_record_install_event(actor_user_id text, actor_kind text, ip text, user_agent text,
    action text, target_kind text, target_id text, outcome text, detail jsonb)
RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
    INSERT INTO fos_security_events (workspace_id, actor_user_id, actor_kind, ip, user_agent, action, target_kind, target_id, outcome, detail)
    VALUES (NULL, nullif(fos_record_install_event.actor_user_id, ''), fos_record_install_event.actor_kind,
            nullif(fos_record_install_event.ip, ''), left(nullif(fos_record_install_event.user_agent, ''), 300),
            fos_record_install_event.action, nullif(fos_record_install_event.target_kind, ''),
            nullif(fos_record_install_event.target_id, ''), fos_record_install_event.outcome,
            coalesce(fos_record_install_event.detail, '{}'::jsonb))
$fn$;
REVOKE ALL ON FUNCTION fos_record_install_event(text, text, text, text, text, text, text, text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fos_record_install_event(text, text, text, text, text, text, text, text, jsonb) TO fos_app;
