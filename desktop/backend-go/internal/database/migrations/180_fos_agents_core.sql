-- FounderOS M05 Agents and Chat (1 of 3): the agent registry, tool grants and
-- the people seated in each department (spec/modules/M05-agents-chat.md §4,
-- SPEC §8.1 R10, R12).
--
-- Agents are never hard-deleted (archive only). Built-in agents carry a
-- builtin_key (the Conductor, a module's agent); nothing else is ever seeded.
-- status is derived in Go, never stored.

CREATE TABLE IF NOT EXISTS fos_agents (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id    uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    slug            text NOT NULL CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND length(slug) <= 60),
    name            text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 80),
    role            text NOT NULL DEFAULT '' CHECK (length(role) <= 120),
    department_id   uuid REFERENCES fos_departments(id) ON DELETE SET NULL,
    tier            text NOT NULL DEFAULT 'worker' CHECK (tier IN ('lead', 'specialist', 'worker')),
    reports_to      uuid REFERENCES fos_agents(id) ON DELETE SET NULL,
    charter         text NOT NULL DEFAULT '' CHECK (length(charter) <= 2000),
    instructions    text NOT NULL DEFAULT '' CHECK (length(instructions) <= 20000),
    model_role      text NOT NULL DEFAULT 'agent' CHECK (model_role IN ('agent', 'deep', 'cheap')),
    model_override  text CHECK (model_override IS NULL OR length(model_override) BETWEEN 1 AND 120),
    -- -> fos_computers (M06, migration 174) when that table exists; written
    -- only through agents.Store.SetComputer.
    computer_id     uuid,
    owner_user_id   text,
    state           text NOT NULL DEFAULT 'active' CHECK (state IN ('active', 'paused', 'archived')),
    builtin_key     text CHECK (builtin_key IS NULL OR builtin_key ~ '^[a-z][a-z0-9_]{1,39}$'),
    max_steps       integer NOT NULL DEFAULT 8 CHECK (max_steps BETWEEN 1 AND 16),
    last_run_at     timestamptz,
    last_run_ok     boolean,
    created_by      text,
    created_at      timestamptz NOT NULL DEFAULT now(),
    updated_at      timestamptz NOT NULL DEFAULT now(),
    CHECK (reports_to IS NULL OR reports_to <> id),
    CHECK (builtin_key IS NULL OR state <> 'archived'),
    UNIQUE (workspace_id, slug),
    UNIQUE (workspace_id, builtin_key)
);
CREATE INDEX IF NOT EXISTS idx_fos_agents_department ON fos_agents (workspace_id, department_id);
CREATE INDEX IF NOT EXISTS idx_fos_agents_state ON fos_agents (workspace_id, state, name);
CREATE INDEX IF NOT EXISTS idx_fos_agents_reports_to ON fos_agents (workspace_id, reports_to);
DROP TRIGGER IF EXISTS fos_agents_touch ON fos_agents;
CREATE TRIGGER fos_agents_touch BEFORE UPDATE ON fos_agents
    FOR EACH ROW EXECUTE FUNCTION fos_touch_updated_at();
SELECT fos_apply_tenancy('fos_agents');

-- M06 owns fos_computers (174). When it exists, computer_id references it.
DO $$
BEGIN
    IF to_regclass('public.fos_computers') IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fos_agents_computer_fk') THEN
        ALTER TABLE fos_agents ADD CONSTRAINT fos_agents_computer_fk
            FOREIGN KEY (computer_id) REFERENCES fos_computers(id) ON DELETE SET NULL;
    END IF;
END
$$;

-- Tool grants. locked (R12) is set only on a module's own built-in agent for
-- that module's tools: nobody can change the grant.
CREATE TABLE IF NOT EXISTS fos_agent_tools (
    workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    agent_id      uuid NOT NULL REFERENCES fos_agents(id) ON DELETE CASCADE,
    tool_name     text NOT NULL CHECK (tool_name ~ '^[a-z][a-z0-9_]{2,63}$'),
    auto_approve  boolean NOT NULL DEFAULT false,
    locked        boolean NOT NULL DEFAULT false,
    granted_by    text,
    granted_at    timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (agent_id, tool_name)
);
CREATE INDEX IF NOT EXISTS idx_fos_agent_tools_ws ON fos_agent_tools (workspace_id, agent_id);
SELECT fos_apply_tenancy('fos_agent_tools');

-- Humans seated in a department (R10: drawn as person nodes by M07).
CREATE TABLE IF NOT EXISTS fos_department_people (
    id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id   uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    department_id  uuid NOT NULL REFERENCES fos_departments(id) ON DELETE CASCADE,
    user_id        text NOT NULL CHECK (length(user_id) BETWEEN 1 AND 128),
    title          text NOT NULL DEFAULT '' CHECK (length(title) <= 120),
    created_at     timestamptz NOT NULL DEFAULT now(),
    UNIQUE (department_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_fos_department_people_ws ON fos_department_people (workspace_id, department_id);
SELECT fos_apply_tenancy('fos_department_people');
