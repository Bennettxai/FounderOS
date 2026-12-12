-- FounderOS 2.1 W05 (spec/v2/workstreams/W05-agents.md §5, W05-09): the
-- avatar someone chose for an agent.
--
-- A row exists only once someone chooses; no row means the default (a
-- built-in's fixed default, or the stable mapping from the agent id that web
-- and Go share). Character, palette and accessory are checked against the
-- catalog in the service, not here, so a new character needs no migration;
-- the checks below only keep the values well formed. The service looks the
-- agent up in the caller's workspace (RLS) before it writes.
CREATE TABLE IF NOT EXISTS fos_agent_avatars (
    workspace_id     uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    agent_id         uuid PRIMARY KEY REFERENCES fos_agents(id) ON DELETE CASCADE,
    "character"      text NOT NULL CHECK ("character" ~ '^[a-z][a-z0-9-]{1,30}$'),
    palette          text NOT NULL CHECK (palette ~ '^cat-[0-9]{1,2}$'),
    accessory        text CHECK (accessory IS NULL OR accessory ~ '^[a-z][a-z0-9-]{1,30}$'),
    catalog_version  int NOT NULL CHECK (catalog_version >= 1),
    chosen_by        text NOT NULL CHECK (length(chosen_by) BETWEEN 1 AND 128),
    chosen_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_fos_agent_avatars_workspace ON fos_agent_avatars (workspace_id);
SELECT fos_apply_tenancy('fos_agent_avatars');
