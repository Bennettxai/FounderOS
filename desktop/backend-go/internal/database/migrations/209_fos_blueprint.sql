-- FounderOS M09 Blueprint (spec/modules/M09-blueprint.md §4): per-user
-- prefs and Ask history. The graph itself is never stored: it is compiled
-- per workspace from the live registries and cached in memory.
--
-- Asks are private to the asker: on top of the workspace policy a
-- RESTRICTIVE policy shows a row only to the user who asked (app.user_id,
-- set by WithWorkspaceTx). Prefs are per user the same way.

CREATE TABLE IF NOT EXISTS fos_blueprint_prefs (
    workspace_id    uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    user_id         text NOT NULL CHECK (length(user_id) BETWEEN 1 AND 128),
    level           smallint NOT NULL DEFAULT 2 CHECK (level BETWEEN 1 AND 3),
    hidden_kinds    text[] NOT NULL DEFAULT '{}',
    inspector_open  boolean NOT NULL DEFAULT true,
    updated_at      timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (workspace_id, user_id)
);
SELECT fos_apply_tenancy('fos_blueprint_prefs');
DROP POLICY IF EXISTS fos_blueprint_prefs_own ON fos_blueprint_prefs;
CREATE POLICY fos_blueprint_prefs_own ON fos_blueprint_prefs AS RESTRICTIVE
    USING (user_id = current_setting('app.user_id', true))
    WITH CHECK (user_id = current_setting('app.user_id', true));

CREATE TABLE IF NOT EXISTS fos_blueprint_asks (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id    uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    user_id         text NOT NULL CHECK (length(user_id) BETWEEN 1 AND 128),
    question        text NOT NULL CHECK (char_length(question) BETWEEN 3 AND 600),
    scope_id        text CHECK (scope_id IS NULL OR length(scope_id) BETWEEN 1 AND 300),
    scope_label     text NOT NULL CHECK (length(scope_label) BETWEEN 1 AND 300),
    answer          text NOT NULL CHECK (length(answer) <= 8000),
    model           text NOT NULL CHECK (length(model) BETWEEN 1 AND 200),
    usage_event_id  uuid REFERENCES fos_usage_events(id) ON DELETE SET NULL,
    created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_fos_blueprint_asks_user ON fos_blueprint_asks (workspace_id, user_id, created_at DESC, id DESC);
SELECT fos_apply_tenancy('fos_blueprint_asks', true);
DROP POLICY IF EXISTS fos_blueprint_asks_private ON fos_blueprint_asks;
CREATE POLICY fos_blueprint_asks_private ON fos_blueprint_asks AS RESTRICTIVE
    USING (user_id = current_setting('app.user_id', true))
    WITH CHECK (user_id = current_setting('app.user_id', true));

-- Job daemons' health (§6.2): the last run of each FounderOS job type on
-- upstream's shared queue, and its schedule. background_jobs and
-- scheduled_jobs hold every workspace's jobs, so fos_app gets this
-- aggregate (type, timestamps, the last error) and never the rows or their
-- payloads.
CREATE OR REPLACE FUNCTION fos_job_health(types text[])
RETURNS TABLE (
    job_type        text,
    last_ok_at      timestamptz,
    last_failed_at  timestamptz,
    last_error      text,
    scheduled       boolean,
    active          boolean,
    sched_last_run  timestamptz,
    sched_next_run  timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
    SELECT t.job_type,
           (SELECT max(b.completed_at) FROM background_jobs b WHERE b.job_type = t.job_type AND b.status = 'completed'),
           (SELECT max(coalesce(b.completed_at, b.started_at, b.created_at)) FROM background_jobs b WHERE b.job_type = t.job_type AND b.status = 'failed'),
           (SELECT left(b.last_error, 300) FROM background_jobs b WHERE b.job_type = t.job_type AND b.status = 'failed'
             ORDER BY coalesce(b.completed_at, b.started_at, b.created_at) DESC LIMIT 1),
           EXISTS (SELECT 1 FROM scheduled_jobs s WHERE s.job_type = t.job_type),
           coalesce((SELECT bool_or(s.is_active) FROM scheduled_jobs s WHERE s.job_type = t.job_type), false),
           (SELECT max(s.last_run_at) FROM scheduled_jobs s WHERE s.job_type = t.job_type),
           (SELECT min(s.next_run_at) FROM scheduled_jobs s WHERE s.job_type = t.job_type AND s.is_active)
    FROM unnest(types) AS t(job_type)
$fn$;
REVOKE ALL ON FUNCTION fos_job_health(text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fos_job_health(text[]) TO fos_app;
