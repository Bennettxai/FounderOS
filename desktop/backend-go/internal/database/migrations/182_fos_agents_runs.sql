-- FounderOS M05 Agents and Chat (3 of 3): runs and their steps
-- (spec/modules/M05-agents-chat.md §4, §6.1).
--
-- A run from a private direct thread carries visibility_user_id: a
-- RESTRICTIVE policy shows it only to that member. Steps inherit the run's
-- visibility (the parent must be visible). Tool args are stored with
-- x-secret fields redacted; results over 64 KB are truncated with a flag.

CREATE TABLE IF NOT EXISTS fos_agent_runs (
    id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id          uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    agent_id              uuid NOT NULL REFERENCES fos_agents(id) ON DELETE CASCADE,
    thread_id             uuid REFERENCES fos_threads(id) ON DELETE CASCADE,
    trigger_message_id    uuid REFERENCES fos_messages(id) ON DELETE SET NULL,
    reply_message_id      uuid REFERENCES fos_messages(id) ON DELETE SET NULL,
    task_id               uuid,
    schedule_id           uuid,
    broadcast_id          uuid,
    dispatch_id           uuid,
    parent_run_id         uuid REFERENCES fos_agent_runs(id) ON DELETE SET NULL,
    trigger               text NOT NULL CHECK (trigger IN ('chat', 'task', 'schedule', 'broadcast', 'dispatch', 'resume', 'manual')),
    status                text NOT NULL DEFAULT 'queued'
                          CHECK (status IN ('queued', 'running', 'waiting_approval', 'done', 'failed', 'cancelled')),
    model                 text,
    steps                 integer NOT NULL DEFAULT 0 CHECK (steps >= 0),
    ok                    boolean,
    summary               text NOT NULL DEFAULT '' CHECK (length(summary) <= 500),
    error_code            text,
    error_message         text CHECK (error_message IS NULL OR length(error_message) <= 2000),
    tokens_in             bigint,
    tokens_out            bigint,
    cost_cents            numeric(14,4),
    routed_reason         text,
    created_by            text,
    visibility_user_id    text,
    created_at            timestamptz NOT NULL DEFAULT now(),
    started_at            timestamptz,
    finished_at           timestamptz
);
CREATE INDEX IF NOT EXISTS idx_fos_agent_runs_agent ON fos_agent_runs (workspace_id, agent_id, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_fos_agent_runs_thread ON fos_agent_runs (workspace_id, thread_id, created_at);
CREATE INDEX IF NOT EXISTS idx_fos_agent_runs_live ON fos_agent_runs (workspace_id, status)
    WHERE status IN ('queued', 'running', 'waiting_approval');
SELECT fos_apply_tenancy('fos_agent_runs');
DROP POLICY IF EXISTS fos_agent_runs_private ON fos_agent_runs;
CREATE POLICY fos_agent_runs_private ON fos_agent_runs AS RESTRICTIVE
    USING (visibility_user_id IS NULL OR visibility_user_id = current_setting('app.user_id', true))
    WITH CHECK (visibility_user_id IS NULL OR visibility_user_id = current_setting('app.user_id', true));

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fos_messages_run_fk') THEN
        ALTER TABLE fos_messages ADD CONSTRAINT fos_messages_run_fk
            FOREIGN KEY (run_id) REFERENCES fos_agent_runs(id) ON DELETE SET NULL;
    END IF;
END
$$;

CREATE TABLE IF NOT EXISTS fos_run_steps (
    id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id      uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    run_id            uuid NOT NULL REFERENCES fos_agent_runs(id) ON DELETE CASCADE,
    seq               integer NOT NULL CHECK (seq >= 1),
    kind              text NOT NULL CHECK (kind IN ('llm', 'tool')),
    tool_name         text,
    tool_use_id       text,
    action_class      text CHECK (action_class IS NULL OR action_class IN ('read', 'write', 'spend', 'send', 'destroy')),
    args              jsonb NOT NULL DEFAULT '{}'::jsonb,
    result_summary    text NOT NULL DEFAULT '' CHECK (length(result_summary) <= 500),
    result            jsonb,
    result_truncated  boolean NOT NULL DEFAULT false,
    status            text NOT NULL
                      CHECK (status IN ('ok', 'error', 'pending_approval', 'approved', 'rejected', 'expired', 'cancelled')),
    approval_id       uuid REFERENCES fos_approvals(id) ON DELETE SET NULL,
    usage_event_id    uuid,
    reservation_id    uuid,
    message_id        uuid REFERENCES fos_messages(id) ON DELETE SET NULL,
    started_at        timestamptz NOT NULL DEFAULT now(),
    finished_at       timestamptz,
    UNIQUE (run_id, seq),
    CHECK (kind <> 'tool' OR tool_name IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_fos_run_steps_run ON fos_run_steps (workspace_id, run_id, seq);
CREATE INDEX IF NOT EXISTS idx_fos_run_steps_approval ON fos_run_steps (workspace_id, approval_id) WHERE approval_id IS NOT NULL;
SELECT fos_apply_tenancy('fos_run_steps');
DROP POLICY IF EXISTS fos_run_steps_parent ON fos_run_steps;
CREATE POLICY fos_run_steps_parent ON fos_run_steps AS RESTRICTIVE
    USING (EXISTS (SELECT 1 FROM fos_agent_runs p WHERE p.id = run_id))
    WITH CHECK (EXISTS (SELECT 1 FROM fos_agent_runs p WHERE p.id = run_id));
