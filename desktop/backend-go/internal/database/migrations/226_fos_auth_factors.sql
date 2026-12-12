-- FounderOS 2.1 W01-SEC-06b and 06e (spec/v2/workstreams/W01-security.md
-- §5.5, §6.4, §7; master D26): MFA factors, recovery codes, sign-in
-- challenges and fresh sign-ins.
--
-- W01 §7 put these in 225; 225 shipped first as the desktop codes table
-- (SEC-05g), so they land here, in W01's free range, and MFA challenges join
-- fos_auth_challenges under purpose 'mfa' as 225 planned.
--
--   fos_auth_factors         one TOTP factor per user: the secret sealed with
--                            TOKEN_ENCRYPTION_KEY and bound to the user id,
--                            verified_at once a first code is confirmed, and
--                            the last time step used (a code works once).
--   fos_auth_recovery_codes  ten per user, sha256 only, each usable once.
--   fos_auth_reauth          a fresh sign-in for one session (sha256 of its
--                            stored token hash), for FreshAuth routes.
--
-- No app role holds any privilege on these tables (RLS forced, one policy
-- for the owner the functions run as), as with fos_auth_challenges: there is
-- no workspace yet when they are read (sign-in), and nothing outside these
-- SECURITY DEFINER functions can list another user's factor or codes. Each
-- function acts on the one user id it is given, which FounderOS takes from
-- the signed-in session or from a challenge it issued.

CREATE TABLE IF NOT EXISTS fos_auth_factors (
    user_id         varchar(255) PRIMARY KEY REFERENCES "user"(id) ON DELETE CASCADE,
    kind            text NOT NULL DEFAULT 'totp' CHECK (kind = 'totp'),
    secret_sealed   bytea NOT NULL CHECK (octet_length(secret_sealed) BETWEEN 16 AND 512),
    created_at      timestamptz NOT NULL DEFAULT now(),
    verified_at     timestamptz,
    last_used_step  bigint NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS fos_auth_recovery_codes (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id      varchar(255) NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
    code_sha256  bytea NOT NULL CHECK (octet_length(code_sha256) = 32),
    created_at   timestamptz NOT NULL DEFAULT now(),
    used_at      timestamptz,
    UNIQUE (user_id, code_sha256)
);
CREATE INDEX IF NOT EXISTS idx_fos_auth_recovery_codes_user ON fos_auth_recovery_codes (user_id);

CREATE TABLE IF NOT EXISTS fos_auth_reauth (
    session_token_sha256  text PRIMARY KEY CHECK (session_token_sha256 ~ '^sha256:[0-9a-f]{64}$'),
    user_id               varchar(255) NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
    reauthed_at           timestamptz NOT NULL DEFAULT now(),
    with_mfa              boolean NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_fos_auth_reauth_user ON fos_auth_reauth (user_id);

-- A challenge counts its wrong codes; the fifth burns it.
ALTER TABLE fos_auth_challenges ADD COLUMN IF NOT EXISTS attempts smallint NOT NULL DEFAULT 0;

DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['fos_auth_factors', 'fos_auth_recovery_codes', 'fos_auth_reauth'] LOOP
        EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
        EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
        EXECUTE format('REVOKE ALL ON %I FROM PUBLIC', t);
        EXECUTE format('REVOKE ALL ON %I FROM fos_app', t);
        EXECUTE format('REVOKE ALL ON %I FROM bos_app', t);
        EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_owner', t);
        EXECUTE format('CREATE POLICY %I ON %I TO %I USING (true) WITH CHECK (true)', t || '_owner', t, current_user);
    END LOOP;
END $$;

-- ---- factors ----

-- The user's factor: whether one is verified, when, and how many recovery
-- codes are left. Never the secret.
CREATE OR REPLACE FUNCTION fos_mfa_status(uid text)
RETURNS TABLE (enrolled boolean, pending boolean, verified_at timestamptz, codes_left integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
    SELECT coalesce(bool_or(f.verified_at IS NOT NULL), false),
           coalesce(bool_or(f.user_id IS NOT NULL AND f.verified_at IS NULL), false),
           max(f.verified_at),
           (SELECT count(*)::int FROM fos_auth_recovery_codes c WHERE c.user_id = uid AND c.used_at IS NULL)
    FROM (SELECT 1) one LEFT JOIN fos_auth_factors f ON f.user_id = uid
$fn$;

-- Start enrolment: store a new, unverified secret. Refused (false) while a
-- verified factor exists: removing it is its own, fresh-sign-in step.
CREATE OR REPLACE FUNCTION fos_mfa_begin(uid text, sealed bytea)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
BEGIN
    IF EXISTS (SELECT 1 FROM fos_auth_factors f WHERE f.user_id = uid AND f.verified_at IS NOT NULL) THEN
        RETURN false;
    END IF;
    INSERT INTO fos_auth_factors (user_id, secret_sealed) VALUES (uid, sealed)
    ON CONFLICT (user_id) DO UPDATE SET secret_sealed = EXCLUDED.secret_sealed, created_at = now(), verified_at = NULL, last_used_step = 0;
    RETURN true;
END
$fn$;

-- The sealed secret, to check a code against. verified tells the caller
-- whether this is enrolment (pending) or sign-in.
CREATE OR REPLACE FUNCTION fos_mfa_secret(uid text)
RETURNS TABLE (secret_sealed bytea, verified boolean, last_used_step bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
    SELECT f.secret_sealed, f.verified_at IS NOT NULL, f.last_used_step FROM fos_auth_factors f WHERE f.user_id = uid
$fn$;

-- Spend a time step: true only if it is later than the last one used, so a
-- code can't be replayed. confirm also marks a pending factor verified.
CREATE OR REPLACE FUNCTION fos_mfa_use_step(uid text, step bigint, confirm boolean)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE
    n integer;
BEGIN
    UPDATE fos_auth_factors f
       SET last_used_step = step,
           verified_at = CASE WHEN confirm THEN coalesce(f.verified_at, now()) ELSE f.verified_at END
     WHERE f.user_id = uid AND f.last_used_step < step
       AND (confirm OR f.verified_at IS NOT NULL);
    GET DIAGNOSTICS n = ROW_COUNT;
    RETURN n = 1;
END
$fn$;

-- Remove the factor and its recovery codes. Returns whether there was one.
CREATE OR REPLACE FUNCTION fos_mfa_remove(uid text)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE
    n integer;
BEGIN
    DELETE FROM fos_auth_recovery_codes c WHERE c.user_id = uid;
    DELETE FROM fos_auth_factors f WHERE f.user_id = uid;
    GET DIAGNOSTICS n = ROW_COUNT;
    RETURN n = 1;
END
$fn$;

-- Whether uid must have a factor (D26): the owner of a workspace, or an
-- active member whose role is owner or admin (RequireWorkspace's rule, per
-- workspace; this is the same rule over all of them, for the setup screen).
CREATE OR REPLACE FUNCTION fos_mfa_required(uid text)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
    SELECT EXISTS (SELECT 1 FROM workspaces w WHERE w.owner_id = uid)
        OR EXISTS (SELECT 1 FROM workspace_members m
                   WHERE m.user_id = uid AND m.status::text = 'active'
                     AND (lower(m.role::text) IN ('owner', 'admin') OR lower(coalesce(m.role_name::text, '')) IN ('owner', 'admin')))
$fn$;

-- ---- recovery codes ----

-- Replace every recovery code with these hashes (ten, at enrolment or on
-- request). Only for a user with a verified factor.
CREATE OR REPLACE FUNCTION fos_mfa_codes_replace(uid text, hashes bytea[])
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM fos_auth_factors f WHERE f.user_id = uid AND f.verified_at IS NOT NULL) THEN
        RETURN false;
    END IF;
    IF hashes IS NULL OR cardinality(hashes) <> 10 THEN
        RAISE EXCEPTION 'founderos: ten recovery codes, no more and no fewer';
    END IF;
    DELETE FROM fos_auth_recovery_codes c WHERE c.user_id = uid;
    INSERT INTO fos_auth_recovery_codes (user_id, code_sha256) SELECT uid, h FROM unnest(hashes) AS h;
    RETURN true;
END
$fn$;

-- Use one recovery code: true once, never again.
CREATE OR REPLACE FUNCTION fos_mfa_code_use(uid text, code_sha256 bytea)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE
    n integer;
BEGIN
    UPDATE fos_auth_recovery_codes c SET used_at = now()
     WHERE c.user_id = uid AND c.code_sha256 = fos_mfa_code_use.code_sha256 AND c.used_at IS NULL
       AND EXISTS (SELECT 1 FROM fos_auth_factors f WHERE f.user_id = uid AND f.verified_at IS NOT NULL);
    GET DIAGNOSTICS n = ROW_COUNT;
    RETURN n = 1;
END
$fn$;

-- ---- sign-in challenges (fos_auth_challenges, purpose 'mfa') ----

CREATE OR REPLACE FUNCTION fos_auth_mfa_issue(uid text, code_sha256 bytea, ttl_seconds integer)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
BEGIN
    IF ttl_seconds IS NULL OR ttl_seconds < 1 OR ttl_seconds > 600 THEN
        RAISE EXCEPTION 'mfa challenge ttl out of range';
    END IF;
    DELETE FROM fos_auth_challenges c WHERE c.expires_at < now() - interval '1 day';
    INSERT INTO fos_auth_challenges (user_id, purpose, code_sha256, expires_at)
    VALUES (uid, 'mfa', fos_auth_mfa_issue.code_sha256, now() + make_interval(secs => ttl_seconds));
END
$fn$;

-- The user a live challenge is for (NULL: unknown, used, expired or burned).
CREATE OR REPLACE FUNCTION fos_auth_mfa_peek(code_sha256 bytea)
RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
    SELECT c.user_id FROM fos_auth_challenges c
    WHERE c.code_sha256 = fos_auth_mfa_peek.code_sha256 AND c.purpose = 'mfa'
      AND c.used_at IS NULL AND c.expires_at > now() AND c.attempts < 5
$fn$;

-- Settle a try: ok burns the challenge and returns true for the first caller
-- only; a wrong code counts, and the fifth burns it.
CREATE OR REPLACE FUNCTION fos_auth_mfa_finish(code_sha256 bytea, ok boolean)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE
    n integer;
BEGIN
    IF ok THEN
        UPDATE fos_auth_challenges c SET used_at = now()
         WHERE c.code_sha256 = fos_auth_mfa_finish.code_sha256 AND c.purpose = 'mfa'
           AND c.used_at IS NULL AND c.expires_at > now() AND c.attempts < 5;
        GET DIAGNOSTICS n = ROW_COUNT;
        RETURN n = 1;
    END IF;
    UPDATE fos_auth_challenges c
       SET attempts = c.attempts + 1,
           used_at = CASE WHEN c.attempts + 1 >= 5 THEN now() ELSE c.used_at END
     WHERE c.code_sha256 = fos_auth_mfa_finish.code_sha256 AND c.purpose = 'mfa' AND c.used_at IS NULL;
    RETURN false;
END
$fn$;

-- ---- fresh sign-in (FreshAuth) ----

-- Record a re-auth for the session whose stored token hash is given (it must
-- be the user's own live session).
CREATE OR REPLACE FUNCTION fos_auth_reauth_record(uid text, token_hash text, with_mfa boolean)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM session s WHERE s.token = token_hash AND s."userId" = uid AND s."expiresAt" > now()) THEN
        RETURN false;
    END IF;
    DELETE FROM fos_auth_reauth r WHERE r.reauthed_at < now() - interval '1 day';
    INSERT INTO fos_auth_reauth (session_token_sha256, user_id, reauthed_at, with_mfa)
    VALUES (token_hash, uid, now(), with_mfa)
    ON CONFLICT (session_token_sha256) DO UPDATE SET reauthed_at = now(), with_mfa = EXCLUDED.with_mfa, user_id = EXCLUDED.user_id;
    RETURN true;
END
$fn$;

-- Whether one of the request's sessions (stored token hashes) for uid was
-- signed in or re-authed within window_seconds. With need_mfa, a re-auth
-- counts only if it took a code; a sign-in always did (MFA comes before the
-- session exists).
CREATE OR REPLACE FUNCTION fos_auth_fresh(uid text, token_hashes text[], window_seconds integer, need_mfa boolean)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
    SELECT EXISTS (
        SELECT 1 FROM session s
        WHERE s.token = ANY (token_hashes) AND s."userId" = uid AND s."expiresAt" > now()
          AND (s."createdAt" > now() - make_interval(secs => window_seconds)
               OR EXISTS (SELECT 1 FROM fos_auth_reauth r
                          WHERE r.session_token_sha256 = s.token AND r.user_id = uid
                            AND r.reauthed_at > now() - make_interval(secs => window_seconds)
                            AND (r.with_mfa OR NOT need_mfa))))
$fn$;

DO $$
DECLARE
    f text;
BEGIN
    FOREACH f IN ARRAY ARRAY[
        'fos_mfa_status(text)', 'fos_mfa_required(text)', 'fos_mfa_begin(text, bytea)', 'fos_mfa_secret(text)',
        'fos_mfa_use_step(text, bigint, boolean)', 'fos_mfa_remove(text)',
        'fos_mfa_codes_replace(text, bytea[])', 'fos_mfa_code_use(text, bytea)',
        'fos_auth_mfa_issue(text, bytea, integer)', 'fos_auth_mfa_peek(bytea)', 'fos_auth_mfa_finish(bytea, boolean)',
        'fos_auth_reauth_record(text, text, boolean)', 'fos_auth_fresh(text, text[], integer, boolean)'] LOOP
        EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
        EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO fos_app', f);
    END LOOP;
END $$;
