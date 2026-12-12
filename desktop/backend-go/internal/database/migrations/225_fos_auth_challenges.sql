-- FounderOS 2.1 W01-SEC-05g (server half): one-time desktop sign-in codes.
--
-- The packaged app signs in through the system browser. Upstream handed the
-- session token back in the deep link (founderos://auth/callback?token=...),
-- so any web page could open that link and sign the app into an attacker's
-- account (research 06 F-10). Now the browser leg ends with a one-time code
-- bound to the app's PKCE S256 challenge, and the app's main process trades
-- code plus verifier for a session at POST /api/v1/fos/auth/desktop/exchange.
--
-- A code is stored only as sha256(code), lives 60 seconds, and is burned by
-- the first exchange that presents it, right or wrong. The app's `state`
-- travels with it (its sha256 is kept), so the redirect carries back the
-- state the app issued. No app role holds any privilege on the table; the
-- two SECURITY DEFINER functions are the only way in. The MFA challenges of
-- SEC-06b (P9) can join this table under purpose 'mfa'.

CREATE TABLE IF NOT EXISTS fos_auth_challenges (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id         varchar(255) NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
    purpose         text NOT NULL CHECK (purpose IN ('desktop', 'mfa')),
    code_sha256     bytea NOT NULL UNIQUE CHECK (octet_length(code_sha256) = 32),
    pkce_challenge  text CHECK (pkce_challenge IS NULL OR pkce_challenge ~ '^[A-Za-z0-9_-]{43}$'),
    state_sha256    bytea CHECK (state_sha256 IS NULL OR octet_length(state_sha256) = 32),
    created_at      timestamptz NOT NULL DEFAULT now(),
    expires_at      timestamptz NOT NULL,
    used_at         timestamptz,
    CHECK (expires_at > created_at AND expires_at <= created_at + interval '10 minutes'),
    CHECK (purpose <> 'desktop' OR pkce_challenge IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_fos_auth_challenges_expiry ON fos_auth_challenges (expires_at);
ALTER TABLE fos_auth_challenges ENABLE ROW LEVEL SECURITY;
ALTER TABLE fos_auth_challenges FORCE ROW LEVEL SECURITY;
REVOKE ALL ON fos_auth_challenges FROM PUBLIC;
REVOKE ALL ON fos_auth_challenges FROM fos_app;
REVOKE ALL ON fos_auth_challenges FROM bos_app;
DO $$
BEGIN
    EXECUTE 'DROP POLICY IF EXISTS fos_auth_challenges_owner ON fos_auth_challenges';
    EXECUTE format('CREATE POLICY fos_auth_challenges_owner ON fos_auth_challenges TO %I USING (true) WITH CHECK (true)', current_user);
END $$;

-- Issue a desktop code for uid, bound to the app's S256 challenge (and its
-- state). Called by upstream's Google callback through the FounderOS pool.
CREATE OR REPLACE FUNCTION fos_auth_desktop_issue(uid text, code_sha256 bytea, pkce_challenge text, state_sha256 bytea, ttl_seconds integer)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
BEGIN
    IF ttl_seconds IS NULL OR ttl_seconds < 1 OR ttl_seconds > 600 THEN
        RAISE EXCEPTION 'desktop code ttl out of range';
    END IF;
    DELETE FROM fos_auth_challenges c WHERE c.expires_at < now() - interval '1 day';
    INSERT INTO fos_auth_challenges (user_id, purpose, code_sha256, pkce_challenge, state_sha256, expires_at)
    VALUES (uid, 'desktop', fos_auth_desktop_issue.code_sha256, fos_auth_desktop_issue.pkce_challenge,
            fos_auth_desktop_issue.state_sha256, now() + make_interval(secs => ttl_seconds));
END
$fn$;
REVOKE ALL ON FUNCTION fos_auth_desktop_issue(text, bytea, text, bytea, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fos_auth_desktop_issue(text, bytea, text, bytea, integer) TO fos_app;

-- Trade a code for its user. The code is burned by this call whatever the
-- outcome, so a wrong verifier can't be retried; NULL means refused (unknown,
-- used, expired, or a verifier whose S256 challenge doesn't match).
CREATE OR REPLACE FUNCTION fos_auth_desktop_exchange(code_sha256 bytea, verifier_challenge text)
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE
    r record;
BEGIN
    UPDATE fos_auth_challenges c SET used_at = now()
    WHERE c.code_sha256 = fos_auth_desktop_exchange.code_sha256 AND c.purpose = 'desktop' AND c.used_at IS NULL
    RETURNING c.user_id, c.pkce_challenge, c.expires_at INTO r;
    IF NOT FOUND OR r.expires_at <= now() OR r.pkce_challenge IS DISTINCT FROM verifier_challenge THEN
        RETURN NULL;
    END IF;
    RETURN r.user_id;
END
$fn$;
REVOKE ALL ON FUNCTION fos_auth_desktop_exchange(bytea, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fos_auth_desktop_exchange(bytea, text) TO fos_app;
