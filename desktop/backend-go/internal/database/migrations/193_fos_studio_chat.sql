-- FounderOS M02 Studio (9 of 9): the chat's Studio state (spec/modules/M02-studio.md
-- §4, 193). Threads, messages, runs and approvals are M05's and the platform's;
-- these side tables follow M05's direct-thread privacy through a restrictive
-- parent policy, so a row is visible only when its thread is.

CREATE TABLE IF NOT EXISTS fos_studio_threads (
    thread_id         uuid PRIMARY KEY REFERENCES fos_threads(id) ON DELETE CASCADE,
    workspace_id      uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    subject           jsonb,
    subject_edit_id   uuid REFERENCES fos_studio_edits(id) ON DELETE SET NULL,
    subject_set_via   text CHECK (subject_set_via IS NULL OR subject_set_via IN ('player', 'mention', 'pick', 'about', 'clear')),
    subject_set_at    timestamptz,
    player            jsonb,
    last_read_seq     bigint NOT NULL DEFAULT 0,
    created_at        timestamptz NOT NULL DEFAULT now(),
    updated_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_fos_studio_threads ON fos_studio_threads (workspace_id, subject_edit_id);
DROP TRIGGER IF EXISTS fos_studio_threads_touch ON fos_studio_threads;
CREATE TRIGGER fos_studio_threads_touch BEFORE UPDATE ON fos_studio_threads
    FOR EACH ROW EXECUTE FUNCTION fos_touch_updated_at();
SELECT fos_apply_tenancy('fos_studio_threads');
DROP POLICY IF EXISTS fos_studio_threads_parent ON fos_studio_threads;
CREATE POLICY fos_studio_threads_parent ON fos_studio_threads AS RESTRICTIVE
    USING (EXISTS (SELECT 1 FROM fos_threads t WHERE t.id = thread_id))
    WITH CHECK (EXISTS (SELECT 1 FROM fos_threads t WHERE t.id = thread_id));

CREATE TABLE IF NOT EXISTS fos_studio_thread_refs (
    workspace_id      uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    thread_id         uuid NOT NULL REFERENCES fos_threads(id) ON DELETE CASCADE,
    ref_kind          text NOT NULL CHECK (ref_kind IN ('shoot', 'clip', 'edit', 'note', 'request', 'run', 'rule', 'style',
                          'skill', 'asset', 'shot', 'photo', 'post', 'person')),
    ref_id            text NOT NULL CHECK (length(ref_id) BETWEEN 1 AND 120),
    as_subject        boolean NOT NULL DEFAULT false,
    first_message_id  uuid,
    last_message_id   uuid,
    mentions          integer NOT NULL DEFAULT 1,
    last_at           timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (thread_id, ref_kind, ref_id)
);
CREATE INDEX IF NOT EXISTS idx_fos_studio_thread_refs ON fos_studio_thread_refs (workspace_id, ref_kind, ref_id, last_at DESC);
SELECT fos_apply_tenancy('fos_studio_thread_refs');
DROP POLICY IF EXISTS fos_studio_thread_refs_parent ON fos_studio_thread_refs;
CREATE POLICY fos_studio_thread_refs_parent ON fos_studio_thread_refs AS RESTRICTIVE
    USING (EXISTS (SELECT 1 FROM fos_threads t WHERE t.id = thread_id))
    WITH CHECK (EXISTS (SELECT 1 FROM fos_threads t WHERE t.id = thread_id));

-- One row per Studio write from the chat or Watch: the receipt of record.
-- Append-only except the three undo columns, which may be set once.
CREATE TABLE IF NOT EXISTS fos_studio_actions (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id    uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    tool            text NOT NULL CHECK (length(tool) BETWEEN 1 AND 64),
    args            jsonb NOT NULL DEFAULT '{}'::jsonb,
    targets         jsonb NOT NULL DEFAULT '[]'::jsonb,
    via             text NOT NULL CHECK (via IN ('card', 'proposal', 'auto', 'note_mode', 'command', 'watch')),
    thread_id       uuid REFERENCES fos_threads(id) ON DELETE SET NULL,
    message_id      uuid,
    approval_id     uuid,
    run_id          uuid,
    actor_user_id   text,
    ok              boolean NOT NULL,
    result          jsonb CHECK (result IS NULL OR octet_length(result::text) <= 16384),
    error           text CHECK (error IS NULL OR length(error) <= 1000),
    undo            jsonb,
    undo_until      timestamptz,
    undone_at       timestamptz,
    undone_by       text,
    undo_action_id  uuid,
    created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_fos_studio_actions ON fos_studio_actions (workspace_id, thread_id, created_at);
SELECT fos_apply_tenancy('fos_studio_actions');
REVOKE DELETE ON fos_studio_actions FROM fos_app;
DROP POLICY IF EXISTS fos_studio_actions_parent ON fos_studio_actions;
CREATE POLICY fos_studio_actions_parent ON fos_studio_actions AS RESTRICTIVE
    USING (thread_id IS NULL OR EXISTS (SELECT 1 FROM fos_threads t WHERE t.id = thread_id))
    WITH CHECK (thread_id IS NULL OR EXISTS (SELECT 1 FROM fos_threads t WHERE t.id = thread_id));

CREATE OR REPLACE FUNCTION fos_studio_actions_guard() RETURNS trigger
LANGUAGE plpgsql AS $fn$
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'fos_studio_actions is append-only' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF (to_jsonb(NEW) - 'undone_at' - 'undone_by' - 'undo_action_id' - 'message_id')
        IS DISTINCT FROM (to_jsonb(OLD) - 'undone_at' - 'undone_by' - 'undo_action_id' - 'message_id') THEN
        RAISE EXCEPTION 'fos_studio_actions is append-only except its undo columns' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF (OLD.undone_at IS NOT NULL AND NEW.undone_at IS DISTINCT FROM OLD.undone_at)
        OR (OLD.undone_by IS NOT NULL AND NEW.undone_by IS DISTINCT FROM OLD.undone_by)
        OR (OLD.undo_action_id IS NOT NULL AND NEW.undo_action_id IS DISTINCT FROM OLD.undo_action_id)
        OR (OLD.message_id IS NOT NULL AND NEW.message_id IS DISTINCT FROM OLD.message_id) THEN
        RAISE EXCEPTION 'fos_studio_actions undo columns are set once' USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
END
$fn$;
DROP TRIGGER IF EXISTS fos_studio_actions_append_only ON fos_studio_actions;
CREATE TRIGGER fos_studio_actions_append_only BEFORE UPDATE OR DELETE ON fos_studio_actions
    FOR EACH ROW EXECUTE FUNCTION fos_studio_actions_guard();

-- The turn log: one row per Studio agent turn, read under the caller's RLS.
CREATE OR REPLACE VIEW fos_studio_turn_log WITH (security_invoker = true) AS
SELECT r.id AS run_id,
       r.workspace_id,
       r.thread_id,
       r.status,
       r.created_at,
       r.finished_at,
       r.tokens_in,
       r.tokens_out,
       coalesce(r.cost_cents, (SELECT sum(u.cost_cents) FROM fos_usage_events u
                               WHERE u.workspace_id = r.workspace_id AND u.agent_id = r.agent_id AND u.job_id = r.id::text)) AS cost_cents,
       coalesce((SELECT array_agg(s.tool_name ORDER BY s.seq) FROM fos_run_steps s
                 WHERE s.run_id = r.id AND s.kind = 'tool'), '{}') AS tools,
       coalesce((SELECT jsonb_agg(jsonb_build_object('tool', s.tool_name,
                     'ms', (extract(epoch FROM (coalesce(s.finished_at, s.started_at) - s.started_at)) * 1000)::bigint) ORDER BY s.seq)
                 FROM fos_run_steps s WHERE s.run_id = r.id AND s.kind = 'tool'), '[]'::jsonb) AS latencies,
       (SELECT count(*) FROM fos_run_steps s WHERE s.run_id = r.id AND s.approval_id IS NOT NULL) AS proposals_created,
       (SELECT count(*) FROM fos_run_steps s JOIN fos_approvals a ON a.id = s.approval_id
        WHERE s.run_id = r.id AND a.status = 'approved') AS proposals_confirmed,
       (SELECT count(*) FROM fos_run_steps s JOIN fos_approvals a ON a.id = s.approval_id
        WHERE s.run_id = r.id AND a.status = 'rejected') AS proposals_rejected,
       (SELECT count(*) FROM fos_run_steps s JOIN fos_approvals a ON a.id = s.approval_id
        WHERE s.run_id = r.id AND a.status IN ('expired', 'cancelled')) AS proposals_expired
FROM fos_agent_runs r
JOIN fos_agents ag ON ag.id = r.agent_id AND ag.builtin_key = 'studio';
GRANT SELECT ON fos_studio_turn_log TO fos_app;
