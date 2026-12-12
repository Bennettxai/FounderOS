-- FounderOS 2.2 A (spec/v3/workstreams/A-agents.md §3.2 to §3.6, §5; items
-- A-02 to A-16, A-37): the Conductor's modes, preferences, plans, Acts on,
-- and the plan half of dispatch.
--
--   * fos_messages carries each message's mode, model and effort (chosen
--     per message, A §3.2), a guest author's session (D48, P4) and up to 4
--     window references dragged onto the bar (A §3.3).
--   * fos_conductor_prefs is each person's last mode, model and effort, the
--     bar's defaults. Private to its user (the owner-column policy, as M05's
--     private rows).
--   * fos_conductor_plans is one conductor_plan call: 1 to 8 steps, Build or
--     Do, its status, and the report run (A §3.6). tainted records that the
--     planning turn had read outside text (W01-SEC-09a), so a step bound for a
--     local harness always waits on an approval (S H8, S-H-12).
--   * fos_conductor_access is the Conductor's access to a window, per
--     conductor thread: none, read or drive, plus the origins allowed for
--     this chat (A §3.5).
--   * fos_dispatches widens for conductor dispatches: plan and step, the
--     two agents, the target, the runner, the refusal, the outcome and the
--     receipt. A refused or proposed dispatch keeps its row and has no
--     receipt (M05 §6.6 holds: a receipt is written only on accept), so the
--     receipt columns may be null for a plan's rows and only for them.
--     fos_dispatches already has target_kind ('agent' or 'computer', what
--     M05 dispatches to), so the window kind a step opens is
--     target_window_kind.
--
-- The plan and access rows are private through their thread: a direct
-- thread is its owner's alone (M05 181), so is every plan and grant on it.

-- ---- messages (A-02 to A-04) ----

ALTER TABLE fos_messages ADD COLUMN IF NOT EXISTS mode text;
ALTER TABLE fos_messages ADD COLUMN IF NOT EXISTS model text;
ALTER TABLE fos_messages ADD COLUMN IF NOT EXISTS effort text;
ALTER TABLE fos_messages ADD COLUMN IF NOT EXISTS author_guest_session_id uuid;
ALTER TABLE fos_messages ADD COLUMN IF NOT EXISTS window_refs uuid[] NOT NULL DEFAULT '{}';
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fos_messages_mode_check') THEN
        ALTER TABLE fos_messages ADD CONSTRAINT fos_messages_mode_check CHECK (mode IS NULL OR mode IN ('ask', 'build', 'do'));
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fos_messages_model_check') THEN
        ALTER TABLE fos_messages ADD CONSTRAINT fos_messages_model_check
            CHECK (model IS NULL OR (length(model) BETWEEN 1 AND 120 AND model !~ '[[:cntrl:]]'));
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fos_messages_effort_check') THEN
        ALTER TABLE fos_messages ADD CONSTRAINT fos_messages_effort_check
            CHECK (effort IS NULL OR effort IN ('low', 'medium', 'high'));
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fos_messages_window_refs_check') THEN
        ALTER TABLE fos_messages ADD CONSTRAINT fos_messages_window_refs_check CHECK (cardinality(window_refs) <= 4);
    END IF;
END
$$;

-- ---- preferences (A-02, A-03) ----

CREATE TABLE IF NOT EXISTS fos_conductor_prefs (
    workspace_id uuid        NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    user_id      text        NOT NULL CHECK (length(user_id) BETWEEN 1 AND 255),
    mode         text        NOT NULL DEFAULT 'ask' CHECK (mode IN ('ask', 'build', 'do')),
    model        text        CHECK (model IS NULL OR (length(model) BETWEEN 1 AND 120 AND model !~ '[[:cntrl:]]')),
    effort       text        NOT NULL DEFAULT 'medium' CHECK (effort IN ('low', 'medium', 'high')),
    updated_at   timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (workspace_id, user_id)
);
SELECT fos_apply_tenancy('fos_conductor_prefs');
DROP POLICY IF EXISTS fos_conductor_prefs_private ON fos_conductor_prefs;
CREATE POLICY fos_conductor_prefs_private ON fos_conductor_prefs AS RESTRICTIVE
    USING (user_id = current_setting('app.user_id', true))
    WITH CHECK (user_id = current_setting('app.user_id', true));

-- ---- plans (A-12 to A-16) ----

CREATE TABLE IF NOT EXISTS fos_conductor_plans (
    id            uuid        PRIMARY KEY,
    workspace_id  uuid        NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    thread_id     uuid        NOT NULL REFERENCES fos_threads(id) ON DELETE CASCADE,
    space_id      uuid        NOT NULL,
    run_id        uuid        REFERENCES fos_agent_runs(id) ON DELETE SET NULL,
    mode          text        NOT NULL CHECK (mode IN ('build', 'do')),
    status        text        NOT NULL DEFAULT 'proposed'
                  CHECK (status IN ('proposed', 'running', 'done', 'cancelled', 'expired')),
    step_count    integer     NOT NULL CHECK (step_count BETWEEN 1 AND 8),
    report_run_id uuid        REFERENCES fos_agent_runs(id) ON DELETE SET NULL,
    tainted       boolean     NOT NULL DEFAULT false,
    created_by    text        NOT NULL CHECK (length(created_by) BETWEEN 1 AND 255),
    created_at    timestamptz NOT NULL DEFAULT now(),
    expires_at    timestamptz,
    updated_at    timestamptz NOT NULL DEFAULT now(),
    -- a Build plan waits at most 24 h for Run plan; a Do plan runs at once
    CHECK ((mode = 'build') = (expires_at IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_fos_conductor_plans_thread ON fos_conductor_plans (workspace_id, thread_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_fos_conductor_plans_expiry ON fos_conductor_plans (workspace_id, expires_at) WHERE status = 'proposed';
DROP TRIGGER IF EXISTS fos_conductor_plans_touch ON fos_conductor_plans;
CREATE TRIGGER fos_conductor_plans_touch BEFORE UPDATE ON fos_conductor_plans
    FOR EACH ROW EXECUTE FUNCTION fos_touch_updated_at();
SELECT fos_apply_tenancy('fos_conductor_plans');
DROP POLICY IF EXISTS fos_conductor_plans_private ON fos_conductor_plans;
CREATE POLICY fos_conductor_plans_private ON fos_conductor_plans AS RESTRICTIVE
    USING (EXISTS (SELECT 1 FROM fos_threads t WHERE t.id = thread_id))
    WITH CHECK (EXISTS (SELECT 1 FROM fos_threads t WHERE t.id = thread_id));

-- ---- Acts on (A-09, A-10) ----

CREATE TABLE IF NOT EXISTS fos_conductor_access (
    workspace_id uuid        NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    thread_id    uuid        NOT NULL REFERENCES fos_threads(id) ON DELETE CASCADE,
    window_id    uuid        NOT NULL,
    level        text        NOT NULL CHECK (level IN ('none', 'read', 'drive')),
    -- each an allowed origin: https://host[:port] or http://localhost[:port]
    origins      text[]      NOT NULL DEFAULT '{}' CHECK (cardinality(origins) <= 50),
    granted_by   text        NOT NULL CHECK (length(granted_by) BETWEEN 1 AND 255),
    granted_at   timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (workspace_id, thread_id, window_id)
);
CREATE INDEX IF NOT EXISTS idx_fos_conductor_access_window ON fos_conductor_access (workspace_id, window_id);
SELECT fos_apply_tenancy('fos_conductor_access');
DROP POLICY IF EXISTS fos_conductor_access_private ON fos_conductor_access;
CREATE POLICY fos_conductor_access_private ON fos_conductor_access AS RESTRICTIVE
    USING (EXISTS (SELECT 1 FROM fos_threads t WHERE t.id = thread_id))
    WITH CHECK (EXISTS (SELECT 1 FROM fos_threads t WHERE t.id = thread_id));

-- ---- conductor dispatches (A-13; the fos_dispatches half of A §5 336) ----

ALTER TABLE fos_dispatches ADD COLUMN IF NOT EXISTS plan_id uuid REFERENCES fos_conductor_plans(id) ON DELETE CASCADE;
ALTER TABLE fos_dispatches ADD COLUMN IF NOT EXISTS step integer;
ALTER TABLE fos_dispatches ADD COLUMN IF NOT EXISTS from_agent_id uuid;
ALTER TABLE fos_dispatches ADD COLUMN IF NOT EXISTS to_agent_id uuid;
ALTER TABLE fos_dispatches ADD COLUMN IF NOT EXISTS target_window_id uuid;
ALTER TABLE fos_dispatches ADD COLUMN IF NOT EXISTS target_window_kind text;
ALTER TABLE fos_dispatches ADD COLUMN IF NOT EXISTS target_params jsonb;
ALTER TABLE fos_dispatches ADD COLUMN IF NOT EXISTS runner text;
ALTER TABLE fos_dispatches ADD COLUMN IF NOT EXISTS refuse_reason text;
ALTER TABLE fos_dispatches ADD COLUMN IF NOT EXISTS outcome text;
ALTER TABLE fos_dispatches ADD COLUMN IF NOT EXISTS receipt_id uuid;
ALTER TABLE fos_dispatches ADD COLUMN IF NOT EXISTS started_at timestamptz;
ALTER TABLE fos_dispatches ALTER COLUMN receipt_text DROP NOT NULL;
ALTER TABLE fos_dispatches ALTER COLUMN receipt_href DROP NOT NULL;
DO $$
DECLARE c text;
BEGIN
    -- 184's inline status check becomes the widened one.
    FOR c IN SELECT conname FROM pg_constraint
             WHERE conrelid = 'fos_dispatches'::regclass AND contype = 'c'
               AND pg_get_constraintdef(oid) LIKE '%status%' AND conname <> 'fos_dispatches_status_22_check'
    LOOP
        EXECUTE format('ALTER TABLE fos_dispatches DROP CONSTRAINT %I', c);
    END LOOP;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fos_dispatches_status_22_check') THEN
        ALTER TABLE fos_dispatches ADD CONSTRAINT fos_dispatches_status_22_check
            CHECK (status IN ('proposed', 'accepted', 'running', 'done', 'failed', 'cancelled', 'refused'));
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fos_dispatches_plan_step') THEN
        ALTER TABLE fos_dispatches ADD CONSTRAINT fos_dispatches_plan_step UNIQUE (plan_id, step);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fos_dispatches_step_check') THEN
        ALTER TABLE fos_dispatches ADD CONSTRAINT fos_dispatches_step_check
            CHECK ((plan_id IS NULL AND step IS NULL) OR (plan_id IS NOT NULL AND step BETWEEN 0 AND 7));
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fos_dispatches_target_params_check') THEN
        ALTER TABLE fos_dispatches ADD CONSTRAINT fos_dispatches_target_params_check
            CHECK (target_params IS NULL OR (jsonb_typeof(target_params) = 'object' AND octet_length(target_params::text) <= 8192));
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fos_dispatches_target_window_kind_check') THEN
        ALTER TABLE fos_dispatches ADD CONSTRAINT fos_dispatches_target_window_kind_check
            CHECK (target_window_kind IS NULL OR target_window_kind ~ '^[a-z][a-z_]{1,31}$');
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fos_dispatches_runner_check') THEN
        ALTER TABLE fos_dispatches ADD CONSTRAINT fos_dispatches_runner_check
            CHECK (runner IS NULL OR runner IN ('native', 'harness', 'miosa'));
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fos_dispatches_refuse_reason_check') THEN
        ALTER TABLE fos_dispatches ADD CONSTRAINT fos_dispatches_refuse_reason_check
            CHECK ((status = 'refused') = (refuse_reason IS NOT NULL) AND (refuse_reason IS NULL OR refuse_reason IN
                ('removed', 'expired', 'agent_paused', 'agent_archived', 'not_configured', 'operator_only',
                 'runner_unavailable', 'not_found', 'kind_mismatch', 'window_cap', 'rejected', 'budget_exceeded', 'guest')));
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fos_dispatches_outcome_check') THEN
        ALTER TABLE fos_dispatches ADD CONSTRAINT fos_dispatches_outcome_check
            CHECK (outcome IS NULL OR outcome IN ('ok', 'error', 'cancelled'));
    END IF;
    -- M05's rows always have their receipt; a plan's row has one only once
    -- accepted, and a refused one never does.
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fos_dispatches_receipt_check') THEN
        ALTER TABLE fos_dispatches ADD CONSTRAINT fos_dispatches_receipt_check
            CHECK ((plan_id IS NULL AND receipt_text IS NOT NULL AND receipt_href IS NOT NULL)
                OR (plan_id IS NOT NULL AND status IN ('proposed', 'refused') AND receipt_id IS NULL)
                OR (plan_id IS NOT NULL AND status NOT IN ('proposed', 'refused') AND receipt_id IS NOT NULL));
    END IF;
END
$$;
CREATE INDEX IF NOT EXISTS idx_fos_dispatches_plan ON fos_dispatches (workspace_id, plan_id, step) WHERE plan_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_fos_dispatches_live ON fos_dispatches (workspace_id, status) WHERE plan_id IS NOT NULL AND status IN ('accepted', 'running');
