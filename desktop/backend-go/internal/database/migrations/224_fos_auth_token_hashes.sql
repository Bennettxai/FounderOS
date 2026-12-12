-- FounderOS 2.1 W01-SEC-06c (spec/v2/workstreams/W01-security.md §5.5, §7;
-- research 06 F-15): session and password-reset tokens are stored hashed.
--
-- Upstream kept the raw bearer value in session.token and verification.value,
-- so anyone who could read either table (a backup, a log of a query, a
-- read-only SQL bug) could sign in as any user or reset any password. Both
-- now hold 'sha256:' || hex(sha256(raw)); the server hashes the presented
-- cookie or link token and compares hashes (middleware.HashToken).
--
-- Existing rows are converted in place. A browser's cookie still carries the
-- raw token, which hashes to the converted value, so nobody is signed out by
-- this migration once the new server is the one answering. (A server still
-- running the old code against this database would find no session at all.)
-- Upstream tables: no new columns, the unique index on session.token stays.

UPDATE session
   SET token = 'sha256:' || encode(sha256(convert_to(token, 'UTF8')), 'hex')
 WHERE token NOT LIKE 'sha256:%';

UPDATE verification
   SET value = 'sha256:' || encode(sha256(convert_to(value, 'UTF8')), 'hex')
 WHERE value NOT LIKE 'sha256:%';

-- Settings › Security marks "This device" by the request's own cookies, which
-- carry raw tokens (migration 170). Compare their hashes now.
CREATE OR REPLACE FUNCTION fos_my_session_for_tokens(tokens text[]) RETURNS text
LANGUAGE sql SECURITY DEFINER STABLE SET search_path = public, pg_temp AS $fn$
    SELECT s.id::text FROM session s
    WHERE s."userId" = fos_scope_user()
      AND s.token = ANY (ARRAY(SELECT 'sha256:' || encode(sha256(convert_to(t, 'UTF8')), 'hex') FROM unnest(tokens) AS t))
      AND s."expiresAt" > now()
    ORDER BY s."createdAt" DESC LIMIT 1
$fn$;
