-- FounderOS M05 Agents and Chat (P5): tasks, schedules, deliverables,
-- broadcasts and dispatches (spec/modules/M05-agents-chat.md §4, 183 and
-- 184; 183 holds the interrupted-run status, so both P5 groups live here).
--
-- Privacy follows 181 and 182. A deliverable is visible only when its run
-- is (a restrictive parent policy), and a dispatch sent from a private
-- direct thread carries visibility_user_id like its run.
--
-- Schedules run on upstream's cron engine: each enabled fos_agent_schedules
-- row is mirrored into one scheduled_jobs row (job_type fos.agent_schedule,
-- payload {workspace_id, schedule_id, revision}). scheduled_jobs has no
-- workspace column and no RLS, so fos_app never touches it directly: the
-- SECURITY DEFINER functions below write only the mirror of a schedule the
-- caller's workspace can see. The job handler re-reads the fos row and
-- refuses a missing, disabled or changed one (revision), so a stale upstream
-- row never runs anything.

CREATE TABLE IF NOT EXISTS fos_agent_tasks (
    id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id      uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    -- null: a person's own task (owner_kind me).
    agent_id          uuid REFERENCES fos_agents(id) ON DELETE CASCADE,
    owner_kind        text NOT NULL CHECK (owner_kind IN ('agent', 'me')),
    assignee_user_id  text CHECK (assignee_user_id IS NULL OR length(assignee_user_id) BETWEEN 1 AND 128),
    title             text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 200),
    detail            text NOT NULL DEFAULT '' CHECK (length(detail) <= 4000),
    status            text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'doing', 'blocked', 'done')),
    priority          text NOT NULL DEFAULT 'normal' CHECK (priority IN ('low', 'normal', 'high')),
    horizon           text CHECK (horizon IS NULL OR horizon IN ('week', 'month', 'quarter')),
    due_at            timestamptz,
    status_at         timestamptz NOT NULL DEFAULT now(),
    last_run_id       uuid REFERENCES fos_agent_runs(id) ON DELETE SET NULL,
    source            text NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'dispatch', 'delegate', 'tool')),
    created_by        text NOT NULL CHECK (length(created_by) BETWEEN 1 AND 128),
    created_at        timestamptz NOT NULL DEFAULT now(),
    updated_at        timestamptz NOT NULL DEFAULT now(),
    CHECK ((owner_kind = 'agent' AND agent_id IS NOT NULL) OR (owner_kind = 'me' AND agent_id IS NULL AND assignee_user_id IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_fos_agent_tasks_agent ON fos_agent_tasks (workspace_id, agent_id, status);
CREATE INDEX IF NOT EXISTS idx_fos_agent_tasks_recent ON fos_agent_tasks (workspace_id, created_at DESC);
DROP TRIGGER IF EXISTS fos_agent_tasks_touch ON fos_agent_tasks;
CREATE TRIGGER fos_agent_tasks_touch BEFORE UPDATE ON fos_agent_tasks
    FOR EACH ROW EXECUTE FUNCTION fos_touch_updated_at();
SELECT fos_apply_tenancy('fos_agent_tasks');

CREATE TABLE IF NOT EXISTS fos_agent_schedules (
    id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id      uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    agent_id          uuid NOT NULL REFERENCES fos_agents(id) ON DELETE CASCADE,
    task_id           uuid REFERENCES fos_agent_tasks(id) ON DELETE SET NULL,
    prompt            text NOT NULL DEFAULT '' CHECK (length(prompt) <= 4000),
    -- Five fields, checked again in Go with robfig/cron/v3.
    cron              text NOT NULL CHECK (array_length(regexp_split_to_array(btrim(cron), '\s+'), 1) = 5),
    timezone          text NOT NULL DEFAULT 'UTC' CHECK (length(timezone) BETWEEN 1 AND 64),
    enabled           boolean NOT NULL DEFAULT true,
    -- upstream scheduled_jobs.id (no FK: upstream owns the table).
    scheduled_job_id  uuid,
    revision          integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
    last_run_at       timestamptz,
    last_run_id       uuid REFERENCES fos_agent_runs(id) ON DELETE SET NULL,
    next_run_at       timestamptz,
    created_by        text NOT NULL CHECK (length(created_by) BETWEEN 1 AND 128),
    created_at        timestamptz NOT NULL DEFAULT now(),
    updated_at        timestamptz NOT NULL DEFAULT now(),
    CHECK (task_id IS NOT NULL OR length(btrim(prompt)) > 0)
);
CREATE INDEX IF NOT EXISTS idx_fos_agent_schedules_agent ON fos_agent_schedules (workspace_id, agent_id);
DROP TRIGGER IF EXISTS fos_agent_schedules_touch ON fos_agent_schedules;
CREATE TRIGGER fos_agent_schedules_touch BEFORE UPDATE ON fos_agent_schedules
    FOR EACH ROW EXECUTE FUNCTION fos_touch_updated_at();
SELECT fos_apply_tenancy('fos_agent_schedules');

CREATE TABLE IF NOT EXISTS fos_deliverables (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    run_id        uuid NOT NULL UNIQUE REFERENCES fos_agent_runs(id) ON DELETE CASCADE,
    agent_id      uuid NOT NULL REFERENCES fos_agents(id) ON DELETE CASCADE,
    task_id       uuid REFERENCES fos_agent_tasks(id) ON DELETE SET NULL,
    title         text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 200),
    summary       text NOT NULL CHECK (length(btrim(summary)) BETWEEN 1 AND 2000),
    links         jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(links) = 'array'),
    approval_id   uuid REFERENCES fos_approvals(id) ON DELETE SET NULL,
    status        text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
    decided_by    text,
    reason        text CHECK (reason IS NULL OR length(reason) <= 2000),
    decided_at    timestamptz,
    created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_fos_deliverables_status ON fos_deliverables (workspace_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_fos_deliverables_approval ON fos_deliverables (workspace_id, approval_id);
SELECT fos_apply_tenancy('fos_deliverables');
DROP POLICY IF EXISTS fos_deliverables_parent ON fos_deliverables;
CREATE POLICY fos_deliverables_parent ON fos_deliverables AS RESTRICTIVE
    USING (EXISTS (SELECT 1 FROM fos_agent_runs p WHERE p.id = run_id))
    WITH CHECK (EXISTS (SELECT 1 FROM fos_agent_runs p WHERE p.id = run_id));

CREATE TABLE IF NOT EXISTS fos_broadcasts (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    thread_id     uuid NOT NULL REFERENCES fos_threads(id) ON DELETE CASCADE,
    -- the broadcast as posted in the team thread
    message_id    uuid REFERENCES fos_messages(id) ON DELETE SET NULL,
    content       text NOT NULL CHECK (length(btrim(content)) BETWEEN 1 AND 32000),
    created_by    text NOT NULL CHECK (length(created_by) BETWEEN 1 AND 128),
    agent_count   integer NOT NULL DEFAULT 0 CHECK (agent_count >= 0),
    reply_count   integer NOT NULL DEFAULT 0 CHECK (reply_count >= 0),
    created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_fos_broadcasts_recent ON fos_broadcasts (workspace_id, created_at DESC);
SELECT fos_apply_tenancy('fos_broadcasts');

CREATE TABLE IF NOT EXISTS fos_dispatches (
    id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id        uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    thread_id           uuid REFERENCES fos_threads(id) ON DELETE SET NULL,
    -- the /dispatch message, and the one receipt row it got in the thread
    message_id          uuid REFERENCES fos_messages(id) ON DELETE SET NULL,
    receipt_message_id  uuid REFERENCES fos_messages(id) ON DELETE SET NULL,
    target_kind         text NOT NULL CHECK (target_kind IN ('agent', 'computer')),
    target_id           uuid NOT NULL,
    target_name         text NOT NULL DEFAULT '' CHECK (length(target_name) <= 120),
    request             text NOT NULL CHECK (length(btrim(request)) BETWEEN 1 AND 4000),
    task_id             uuid REFERENCES fos_agent_tasks(id) ON DELETE SET NULL,
    run_id              uuid REFERENCES fos_agent_runs(id) ON DELETE SET NULL,
    compute_ref         text CHECK (compute_ref IS NULL OR length(compute_ref) <= 200),
    status              text NOT NULL DEFAULT 'accepted' CHECK (status IN ('accepted', 'running', 'done', 'failed')),
    result_summary      text NOT NULL DEFAULT '' CHECK (length(result_summary) <= 2000),
    -- a dispatch is written only once the work was accepted, so it always has its receipt
    receipt_text        text NOT NULL CHECK (length(btrim(receipt_text)) BETWEEN 1 AND 300),
    receipt_href        text NOT NULL CHECK (length(receipt_href) BETWEEN 1 AND 500),
    created_by          text NOT NULL CHECK (length(created_by) BETWEEN 1 AND 128),
    visibility_user_id  text,
    created_at          timestamptz NOT NULL DEFAULT now(),
    updated_at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_fos_dispatches_recent ON fos_dispatches (workspace_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_fos_dispatches_run ON fos_dispatches (workspace_id, run_id) WHERE run_id IS NOT NULL;
DROP TRIGGER IF EXISTS fos_dispatches_touch ON fos_dispatches;
CREATE TRIGGER fos_dispatches_touch BEFORE UPDATE ON fos_dispatches
    FOR EACH ROW EXECUTE FUNCTION fos_touch_updated_at();
SELECT fos_apply_tenancy('fos_dispatches');
DROP POLICY IF EXISTS fos_dispatches_private ON fos_dispatches;
CREATE POLICY fos_dispatches_private ON fos_dispatches AS RESTRICTIVE
    USING (visibility_user_id IS NULL OR visibility_user_id = current_setting('app.user_id', true))
    WITH CHECK (visibility_user_id IS NULL OR visibility_user_id = current_setting('app.user_id', true));

-- Runs point at their task, schedule, broadcast and dispatch (182 left the
-- columns without keys until these tables existed).
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fos_agent_runs_task_fk') THEN
        ALTER TABLE fos_agent_runs ADD CONSTRAINT fos_agent_runs_task_fk
            FOREIGN KEY (task_id) REFERENCES fos_agent_tasks(id) ON DELETE SET NULL;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fos_agent_runs_schedule_fk') THEN
        ALTER TABLE fos_agent_runs ADD CONSTRAINT fos_agent_runs_schedule_fk
            FOREIGN KEY (schedule_id) REFERENCES fos_agent_schedules(id) ON DELETE SET NULL;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fos_agent_runs_broadcast_fk') THEN
        ALTER TABLE fos_agent_runs ADD CONSTRAINT fos_agent_runs_broadcast_fk
            FOREIGN KEY (broadcast_id) REFERENCES fos_broadcasts(id) ON DELETE SET NULL;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fos_agent_runs_dispatch_fk') THEN
        ALTER TABLE fos_agent_runs ADD CONSTRAINT fos_agent_runs_dispatch_fk
            FOREIGN KEY (dispatch_id) REFERENCES fos_dispatches(id) ON DELETE SET NULL;
    END IF;
END
$$;
CREATE INDEX IF NOT EXISTS idx_fos_agent_runs_task ON fos_agent_runs (workspace_id, task_id) WHERE task_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_fos_agent_runs_broadcast ON fos_agent_runs (workspace_id, broadcast_id) WHERE broadcast_id IS NOT NULL;

-- ---- the scheduled_jobs mirror (SECURITY DEFINER, scoped to the caller's workspace) ----

-- Upsert the mirror of one visible, enabled schedule; returns its scheduled_jobs id.
CREATE OR REPLACE FUNCTION fos_agent_schedule_mirror(p_schedule uuid, p_next timestamptz) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE
    ws    uuid := fos_scope_workspace();
    s     record;
    job   uuid;
    body  jsonb;
BEGIN
    SELECT id, cron, timezone, enabled, scheduled_job_id, revision INTO s
    FROM fos_agent_schedules WHERE id = p_schedule AND workspace_id = ws;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'founderos: no such schedule in this workspace' USING ERRCODE = '42501';
    END IF;
    IF NOT s.enabled THEN
        RAISE EXCEPTION 'founderos: a disabled schedule has no mirror' USING ERRCODE = '22023';
    END IF;
    body := jsonb_build_object('workspace_id', ws, 'schedule_id', s.id, 'revision', s.revision);
    IF s.scheduled_job_id IS NOT NULL THEN
        UPDATE scheduled_jobs SET payload = body, cron_expression = s.cron, timezone = s.timezone,
            next_run_at = p_next, is_active = true, updated_at = now()
        WHERE id = s.scheduled_job_id AND job_type = 'fos.agent_schedule' AND payload->>'workspace_id' = ws::text
        RETURNING id INTO job;
    END IF;
    IF job IS NULL THEN
        INSERT INTO scheduled_jobs (job_type, payload, cron_expression, timezone, next_run_at, name, description)
        VALUES ('fos.agent_schedule', body, s.cron, s.timezone, p_next, 'FounderOS agent schedule',
                'Runs one FounderOS agent schedule (M05). The handler re-reads the schedule before it runs.')
        RETURNING id INTO job;
    END IF;
    UPDATE fos_agent_schedules SET scheduled_job_id = job, next_run_at = p_next WHERE id = s.id;
    RETURN job;
END
$fn$;

-- Delete the mirror of one visible schedule (disable, or an agent archived).
CREATE OR REPLACE FUNCTION fos_agent_schedule_unmirror(p_schedule uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE
    ws   uuid := fos_scope_workspace();
    job  uuid;
BEGIN
    SELECT scheduled_job_id INTO job FROM fos_agent_schedules WHERE id = p_schedule AND workspace_id = ws;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'founderos: no such schedule in this workspace' USING ERRCODE = '42501';
    END IF;
    IF job IS NOT NULL THEN
        DELETE FROM scheduled_jobs WHERE id = job AND job_type = 'fos.agent_schedule' AND payload->>'workspace_id' = ws::text;
    END IF;
    UPDATE fos_agent_schedules SET scheduled_job_id = NULL, next_run_at = NULL WHERE id = p_schedule;
END
$fn$;

-- Whether upstream's scheduler is turning: the oldest active scheduled job
-- that is overdue, in seconds (null when nothing is due). The schedules tab
-- reads it to say "Schedules are paused" honestly; no job data leaves.
CREATE OR REPLACE FUNCTION fos_job_scheduler_lag() RETURNS integer
LANGUAGE sql SECURITY DEFINER STABLE SET search_path = public, pg_temp AS $fn$
    SELECT CASE WHEN fos_scope_workspace() IS NULL THEN NULL ELSE
        (SELECT floor(extract(epoch FROM now() - min(next_run_at)))::integer
         FROM scheduled_jobs WHERE is_active AND next_run_at IS NOT NULL AND next_run_at < now()) END
$fn$;

-- Runs in the last 7 days for the roster tile. Private direct-thread runs
-- count toward the agent's stats for everyone (M05 Q4), so this counts
-- across visibility; only a number leaves.
CREATE OR REPLACE FUNCTION fos_agent_runs_7d() RETURNS integer
LANGUAGE sql SECURITY DEFINER STABLE SET search_path = public, pg_temp AS $fn$
    SELECT count(*)::integer FROM fos_agent_runs
    WHERE workspace_id = fos_scope_workspace() AND created_at >= now() - interval '7 days'
$fn$;

DO $$
DECLARE f text;
BEGIN
    FOREACH f IN ARRAY ARRAY[
        'fos_agent_schedule_mirror(uuid, timestamptz)', 'fos_agent_schedule_unmirror(uuid)',
        'fos_job_scheduler_lag()', 'fos_agent_runs_7d()'
    ] LOOP
        EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
        EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO fos_app', f);
    END LOOP;
END $$;
