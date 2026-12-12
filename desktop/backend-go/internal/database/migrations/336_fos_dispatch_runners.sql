-- FounderOS 2.2 A (spec/v3/workstreams/A-agents.md §3.7 to §3.9, §5; items
-- A-20 to A-23, A-26): where an agent's work runs.
--
-- Every run records its runner (native: M05's runtime on this install;
-- harness: a local harness session T launched on the owner's Mac; miosa: a
-- MIOSA cloud agent run), the runner's own reference, the attempt that ran
-- it and, after a cloud fallback, the runner it fell back from. An agent
-- names its default runner, its harness preset (a K10 preset id, operator
-- only) and its fallback for cloud runs. Each cloud attempt is a row in
-- fos_runner_attempts: the retries, the circuit breaker and the uptime line
-- read it.
--
-- The fos_dispatches half of 336 (plan, step, target, refusal) is A-13's and
-- lands in this file below its own heading. Everything here is idempotent,
-- so re-running the file changes nothing.

-- ---- runs and agents (A-20 to A-22) ----

ALTER TABLE fos_agent_runs ADD COLUMN IF NOT EXISTS runner text NOT NULL DEFAULT 'native';
ALTER TABLE fos_agent_runs ADD COLUMN IF NOT EXISTS runner_ref text;
ALTER TABLE fos_agent_runs ADD COLUMN IF NOT EXISTS attempt integer NOT NULL DEFAULT 1;
ALTER TABLE fos_agent_runs ADD COLUMN IF NOT EXISTS fallback_from text;
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fos_agent_runs_runner_check') THEN
        ALTER TABLE fos_agent_runs ADD CONSTRAINT fos_agent_runs_runner_check
            CHECK (runner IN ('native', 'harness', 'miosa'));
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fos_agent_runs_runner_ref_check') THEN
        ALTER TABLE fos_agent_runs ADD CONSTRAINT fos_agent_runs_runner_ref_check
            CHECK (runner_ref IS NULL OR (length(runner_ref) BETWEEN 1 AND 200 AND runner_ref !~ '[[:cntrl:]]'));
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fos_agent_runs_attempt_check') THEN
        ALTER TABLE fos_agent_runs ADD CONSTRAINT fos_agent_runs_attempt_check CHECK (attempt BETWEEN 1 AND 10);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fos_agent_runs_fallback_from_check') THEN
        ALTER TABLE fos_agent_runs ADD CONSTRAINT fos_agent_runs_fallback_from_check
            CHECK (fallback_from IS NULL OR (fallback_from IN ('native', 'harness', 'miosa') AND fallback_from <> runner));
    END IF;
END
$$;
CREATE INDEX IF NOT EXISTS idx_fos_agent_runs_runner ON fos_agent_runs (workspace_id, runner, created_at DESC);

ALTER TABLE fos_agents ADD COLUMN IF NOT EXISTS runner text NOT NULL DEFAULT 'native';
ALTER TABLE fos_agents ADD COLUMN IF NOT EXISTS harness_preset text;
ALTER TABLE fos_agents ADD COLUMN IF NOT EXISTS fallback_runner text NOT NULL DEFAULT 'native';
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fos_agents_runner_check') THEN
        ALTER TABLE fos_agents ADD CONSTRAINT fos_agents_runner_check CHECK (runner IN ('native', 'harness', 'miosa'));
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fos_agents_fallback_runner_check') THEN
        ALTER TABLE fos_agents ADD CONSTRAINT fos_agents_fallback_runner_check
            CHECK (fallback_runner IN ('none', 'native', 'harness'));
    END IF;
    -- A harness agent names its preset; nothing else carries one.
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fos_agents_harness_preset_check') THEN
        ALTER TABLE fos_agents ADD CONSTRAINT fos_agents_harness_preset_check
            CHECK ((runner = 'harness') = (harness_preset IS NOT NULL)
                   AND (harness_preset IS NULL OR harness_preset ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'));
    END IF;
END
$$;

-- ---- cloud attempts (A-22, A-23) ----

CREATE TABLE IF NOT EXISTS fos_runner_attempts (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    run_id        uuid NOT NULL REFERENCES fos_agent_runs(id) ON DELETE CASCADE,
    runner        text NOT NULL CHECK (runner IN ('native', 'harness', 'miosa')),
    attempt       integer NOT NULL CHECK (attempt BETWEEN 1 AND 10),
    started_at    timestamptz NOT NULL DEFAULT now(),
    finished_at   timestamptz,
    outcome       text CHECK (outcome IN ('ok', 'error', 'timeout', 'unavailable', 'rate_limited')),
    -- the provider's code (e.g. http_503, session_ceiling), never its message
    error_code    text CHECK (error_code IS NULL OR error_code ~ '^[a-z0-9_]{1,64}$'),
    latency_ms    integer CHECK (latency_ms IS NULL OR latency_ms >= 0),
    CHECK ((outcome IS NULL) = (finished_at IS NULL)),
    UNIQUE (run_id, runner, attempt)
);
CREATE INDEX IF NOT EXISTS idx_fos_runner_attempts_recent ON fos_runner_attempts (workspace_id, runner, started_at DESC);
SELECT fos_apply_tenancy('fos_runner_attempts');

-- Guests never read attempts (no fos_share policy, D48).
DO $$ BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fos_share') THEN
        EXECUTE 'REVOKE ALL ON fos_runner_attempts FROM fos_share';
    END IF;
END $$;
