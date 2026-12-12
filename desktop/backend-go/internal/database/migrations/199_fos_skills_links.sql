-- FounderOS M08 Skills tree (2 of 2): agent links, dependencies, runs and
-- imports (spec/modules/M08-skills.md §4).
--
-- Agents and skills are many-to-many; a link pins a version or follows the
-- current one (pinned_sha null). A dependency says "skill builds on
-- builds_on"; cycles are refused in the service. A run row is written once
-- per (agent run, skill) when skills_load serves the body; user_id is the
-- person the run acted for, so the observed-reads sweep can read that run's
-- steps under its own visibility (M05 keeps private runs private).

CREATE TABLE IF NOT EXISTS fos_agent_skills (
    workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    agent_id      uuid NOT NULL REFERENCES fos_agents(id) ON DELETE CASCADE,
    skill_id      uuid NOT NULL REFERENCES fos_skills(id) ON DELETE CASCADE,
    pinned_sha    char(64) CHECK (pinned_sha IS NULL OR pinned_sha ~ '^[0-9a-f]{64}$'),
    added_by      text,
    added_at      timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (agent_id, skill_id)
);
CREATE INDEX IF NOT EXISTS idx_fos_agent_skills_skill ON fos_agent_skills (workspace_id, skill_id);
CREATE INDEX IF NOT EXISTS idx_fos_agent_skills_agent ON fos_agent_skills (workspace_id, agent_id);
SELECT fos_apply_tenancy('fos_agent_skills');

CREATE TABLE IF NOT EXISTS fos_skill_deps (
    workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    skill_id      uuid NOT NULL REFERENCES fos_skills(id) ON DELETE CASCADE,
    builds_on_id  uuid NOT NULL REFERENCES fos_skills(id) ON DELETE CASCADE,
    source        text NOT NULL CHECK (source IN ('frontmatter', 'manual')),
    created_at    timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (skill_id, builds_on_id),
    CHECK (skill_id <> builds_on_id)
);
CREATE INDEX IF NOT EXISTS idx_fos_skill_deps_skill ON fos_skill_deps (workspace_id, skill_id);
CREATE INDEX IF NOT EXISTS idx_fos_skill_deps_builds_on ON fos_skill_deps (workspace_id, builds_on_id);
SELECT fos_apply_tenancy('fos_skill_deps');

CREATE TABLE IF NOT EXISTS fos_skill_runs (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    skill_id      uuid NOT NULL REFERENCES fos_skills(id) ON DELETE CASCADE,
    version_sha   char(64) NOT NULL CHECK (version_sha ~ '^[0-9a-f]{64}$'),
    agent_id      uuid NOT NULL REFERENCES fos_agents(id) ON DELETE CASCADE,
    run_id        uuid NOT NULL REFERENCES fos_agent_runs(id) ON DELETE CASCADE,
    user_id       text,
    -- The OE folders the run read through brain_search and brain_read
    -- (§6.6); null until the run has finished and the sweep has looked.
    read_nodes    text[],
    at            timestamptz NOT NULL DEFAULT now(),
    UNIQUE (run_id, skill_id)
);
CREATE INDEX IF NOT EXISTS idx_fos_skill_runs_skill ON fos_skill_runs (workspace_id, skill_id, at DESC);
CREATE INDEX IF NOT EXISTS idx_fos_skill_runs_unread ON fos_skill_runs (workspace_id, at) WHERE read_nodes IS NULL;
SELECT fos_apply_tenancy('fos_skill_runs');

CREATE TABLE IF NOT EXISTS fos_skill_imports (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id    uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    created_by      text,
    storage_prefix  text NOT NULL CHECK (length(storage_prefix) BETWEEN 1 AND 300),
    report          jsonb NOT NULL DEFAULT '{}'::jsonb,
    status          text NOT NULL DEFAULT 'dry_run' CHECK (status IN ('dry_run', 'committed', 'expired')),
    result          jsonb,
    expires_at      timestamptz NOT NULL,
    created_at      timestamptz NOT NULL DEFAULT now(),
    CHECK (status <> 'committed' OR result IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_fos_skill_imports_created ON fos_skill_imports (workspace_id, created_at DESC);
SELECT fos_apply_tenancy('fos_skill_imports');
