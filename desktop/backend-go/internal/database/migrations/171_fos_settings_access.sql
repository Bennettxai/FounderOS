-- FounderOS M12 Settings (2 of 2): invite links, bring-up marks and the
-- onboarding state (spec/modules/M12-settings.md §4.3).

-- Invite links. The link is <workspace_id>.<secret>; only sha256(secret) is
-- stored, so the database never holds a usable token. An invite redeems once
-- and expires. Email is stored lowercased (no citext on this install).
CREATE TABLE IF NOT EXISTS fos_invites (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    token_sha256  bytea NOT NULL UNIQUE CHECK (octet_length(token_sha256) = 32),
    role          text NOT NULL CHECK (role IN ('admin', 'manager', 'member')),
    email         text CHECK (email IS NULL OR (email = lower(email) AND length(email) BETWEEN 3 AND 320)),
    note          text CHECK (note IS NULL OR length(note) <= 200),
    created_by    text NOT NULL,
    created_at    timestamptz NOT NULL DEFAULT now(),
    expires_at    timestamptz NOT NULL,
    used_at       timestamptz,
    used_by       text,
    revoked_at    timestamptz,
    revoked_by    text,
    CHECK (expires_at > created_at AND expires_at <= created_at + interval '30 days'),
    CHECK (NOT (used_at IS NOT NULL AND revoked_at IS NOT NULL)),
    CHECK ((used_at IS NULL) = (used_by IS NULL)),
    CHECK ((revoked_at IS NULL) = (revoked_by IS NULL))
);
CREATE INDEX IF NOT EXISTS idx_fos_invites_created ON fos_invites (workspace_id, created_at DESC);
SELECT fos_apply_tenancy('fos_invites');

-- Manual bring-up ticks only; auto steps check themselves.
CREATE TABLE IF NOT EXISTS fos_setup_checks (
    workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    step_id       text NOT NULL CHECK (step_id ~ '^[a-z][a-z0-9_]*\.[a-z0-9_.-]{1,64}$'),
    marked_by     text NOT NULL,
    marked_at     timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (workspace_id, step_id)
);
SELECT fos_apply_tenancy('fos_setup_checks');

-- First-run onboarding, one row per workspace.
CREATE TABLE IF NOT EXISTS fos_onboarding (
    workspace_id            uuid PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
    step                    text NOT NULL DEFAULT 'workspace'
                            CHECK (step IN ('workspace', 'profile', 'departments', 'connections', 'team', 'done')),
    skipped                 text[] NOT NULL DEFAULT '{}'
                            CHECK (skipped <@ ARRAY['profile', 'departments', 'connections', 'team']::text[]),
    upstream_session_id     uuid,
    scan_state              text NOT NULL DEFAULT 'idle' CHECK (scan_state IN ('idle', 'running', 'ready', 'failed')),
    scan_error              text CHECK (scan_error IS NULL OR length(scan_error) <= 2000),
    scan_job_id             uuid,
    profile_draft           jsonb,
    started_by              text,
    started_at              timestamptz NOT NULL DEFAULT now(),
    completed_at            timestamptz,
    checklist_completed_at  timestamptz,
    updated_at              timestamptz NOT NULL DEFAULT now()
);
DROP TRIGGER IF EXISTS fos_onboarding_touch ON fos_onboarding;
CREATE TRIGGER fos_onboarding_touch BEFORE UPDATE ON fos_onboarding
    FOR EACH ROW EXECUTE FUNCTION fos_touch_updated_at();
CREATE INDEX IF NOT EXISTS idx_fos_onboarding_scan ON fos_onboarding (workspace_id, scan_state);
SELECT fos_apply_tenancy('fos_onboarding');

-- The upstream Gmail scan writes onboarding_sessions and
-- onboarding_email_metadata for the owner; the profile builder reads only
-- aggregates of the scoped user's own session (never bodies).
CREATE OR REPLACE FUNCTION fos_my_scan_aggregates(sess uuid)
RETURNS TABLE (emails bigint, sender_domains jsonb, tools jsonb, topics jsonb, categories jsonb, first_at timestamptz, last_at timestamptz)
LANGUAGE sql SECURITY DEFINER STABLE SET search_path = public, pg_temp AS $fn$
    WITH m AS (
        SELECT em.* FROM onboarding_email_metadata em
        JOIN onboarding_sessions os ON os.id = em.session_id
        WHERE em.session_id = sess AND os.user_id = fos_scope_user()
    )
    SELECT
        (SELECT count(*) FROM m),
        (SELECT coalesce(jsonb_object_agg(d, c), '{}'::jsonb) FROM (
            SELECT sender_domain AS d, count(*) AS c FROM m WHERE sender_domain IS NOT NULL
            GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT 25) x),
        (SELECT coalesce(jsonb_object_agg(k, n), '{}'::jsonb) FROM (
            SELECT t.key AS k, sum((t.value)::text::numeric) AS n FROM m, jsonb_each(coalesce(m.detected_tools, '{}'::jsonb)) t
            WHERE jsonb_typeof(t.value) = 'number' GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT 25) x),
        (SELECT coalesce(jsonb_object_agg(k, n), '{}'::jsonb) FROM (
            SELECT t.key AS k, sum((t.value)::text::numeric) AS n FROM m, jsonb_each(coalesce(m.topics, '{}'::jsonb)) t
            WHERE jsonb_typeof(t.value) = 'number' GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT 25) x),
        (SELECT coalesce(jsonb_object_agg(c, n), '{}'::jsonb) FROM (
            SELECT category AS c, count(*) AS n FROM m WHERE category IS NOT NULL GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT 10) x),
        (SELECT min(created_at) FROM m),
        (SELECT max(created_at) FROM m)
$fn$;
REVOKE ALL ON FUNCTION fos_my_scan_aggregates(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fos_my_scan_aggregates(uuid) TO fos_app;

-- Open an upstream onboarding session for the scoped user in the scoped
-- workspace; the upstream Gmail scan writes its metadata against it.
CREATE OR REPLACE FUNCTION fos_my_onboarding_session_start() RETURNS uuid
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
    INSERT INTO onboarding_sessions (user_id, status, current_step, workspace_id)
    VALUES (fos_scope_user(), 'in_progress', 'gmail_scan', fos_scope_workspace())
    RETURNING id
$fn$;
REVOKE ALL ON FUNCTION fos_my_onboarding_session_start() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fos_my_onboarding_session_start() TO fos_app;
