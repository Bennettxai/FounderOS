-- FounderOS M02 Studio (4 of 9): jobs (the queue) and runs (live progress)
-- (spec/modules/M02-studio.md §4, 188). One job per machine is enforced here:
-- a unique index over taken_by_worker_id for running jobs.

CREATE SEQUENCE IF NOT EXISTS fos_studio_job_position_seq;
GRANT USAGE, SELECT ON SEQUENCE fos_studio_job_position_seq TO fos_app;

CREATE TABLE IF NOT EXISTS fos_studio_jobs (
    id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id        uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    ref                 bigserial,
    kind                text NOT NULL CHECK (kind IN ('start_edit', 'revise', 'rerender', 'grade', 'skill_train',
                            'skill_revise', 'footage_index', 'smoke')),
    status              text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'done', 'failed', 'cancelled')),
    hold                text CHECK (hold IS NULL OR hold = 'grade'),
    edit_id             uuid REFERENCES fos_studio_edits(id) ON DELETE CASCADE,
    clip_id             uuid REFERENCES fos_studio_clips(id) ON DELETE CASCADE,
    style_id            uuid,
    style_version       integer,
    idea_id             uuid,
    parent_job_id       uuid REFERENCES fos_studio_jobs(id) ON DELETE SET NULL,
    worker_id           uuid REFERENCES fos_studio_workers(id) ON DELETE SET NULL,
    taken_by_worker_id  uuid REFERENCES fos_studio_workers(id) ON DELETE SET NULL,
    position            bigint NOT NULL DEFAULT nextval('fos_studio_job_position_seq'),
    ask                 text CHECK (ask IS NULL OR length(ask) <= 2000),
    payload             jsonb NOT NULL DEFAULT '{}'::jsonb,
    skills              jsonb NOT NULL DEFAULT '[]'::jsonb,
    requested_by_kind   text NOT NULL DEFAULT 'user' CHECK (requested_by_kind IN ('user', 'agent', 'worker')),
    requested_by_id     text,
    thread_id           uuid,
    approval_id         uuid,
    reservation_id      uuid,
    cancel_requested    boolean NOT NULL DEFAULT false,
    status_line         text CHECK (status_line IS NULL OR length(status_line) <= 200),
    reason              text CHECK (reason IS NULL OR length(reason) <= 300),
    usage               jsonb,
    claimed_at          timestamptz,
    finished_at         timestamptz,
    created_at          timestamptz NOT NULL DEFAULT now(),
    CHECK (status <> 'failed' OR reason IS NOT NULL),
    CHECK (jsonb_array_length(coalesce(payload->'shots', '[]'::jsonb)) <= 40)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_fos_studio_jobs_one_per_worker ON fos_studio_jobs (taken_by_worker_id) WHERE status = 'running';
CREATE UNIQUE INDEX IF NOT EXISTS uq_fos_studio_jobs_ref ON fos_studio_jobs (ref);
CREATE INDEX IF NOT EXISTS idx_fos_studio_jobs_queue ON fos_studio_jobs (workspace_id, status, position);
CREATE INDEX IF NOT EXISTS idx_fos_studio_jobs_edit ON fos_studio_jobs (workspace_id, edit_id, created_at DESC);
SELECT fos_apply_tenancy('fos_studio_jobs');

CREATE TABLE IF NOT EXISTS fos_studio_runs (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    job_id        uuid REFERENCES fos_studio_jobs(id) ON DELETE CASCADE,
    edit_id       uuid REFERENCES fos_studio_edits(id) ON DELETE SET NULL,
    worker_id     uuid REFERENCES fos_studio_workers(id) ON DELETE SET NULL,
    origin        text NOT NULL DEFAULT 'job' CHECK (origin IN ('job', 'terminal')),
    kind          text NOT NULL DEFAULT '' CHECK (length(kind) <= 40),
    label         text NOT NULL DEFAULT '' CHECK (length(label) <= 160),
    format        text,
    phase         text NOT NULL DEFAULT '' CHECK (length(phase) <= 60),
    phase_index   integer NOT NULL DEFAULT 1 CHECK (phase_index BETWEEN 1 AND 100),
    phase_count   integer NOT NULL DEFAULT 1 CHECK (phase_count BETWEEN 1 AND 100),
    unit          text CHECK (unit IS NULL OR unit IN ('frames', 'seconds', 'bytes', 'percent', 'steps')),
    done          numeric,
    total         numeric,
    message       text NOT NULL DEFAULT '' CHECK (length(message) <= 200),
    steps         jsonb NOT NULL DEFAULT '[]'::jsonb,
    samples       jsonb NOT NULL DEFAULT '[]'::jsonb,
    segments      jsonb,
    question      text CHECK (question IS NULL OR length(question) <= 300),
    answer        text CHECK (answer IS NULL OR answer IN ('approved', 'declined')),
    answered_by   text,
    answered_at   timestamptz,
    outcome       text CHECK (outcome IS NULL OR outcome IN ('done', 'failed', 'cancelled')),
    error         text CHECK (error IS NULL OR length(error) <= 500),
    started_at    timestamptz NOT NULL DEFAULT now(),
    updated_at    timestamptz NOT NULL DEFAULT now(),
    finished_at   timestamptz
);
CREATE INDEX IF NOT EXISTS idx_fos_studio_runs_ws ON fos_studio_runs (workspace_id, outcome, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_fos_studio_runs_job ON fos_studio_runs (workspace_id, job_id);
SELECT fos_apply_tenancy('fos_studio_runs');
