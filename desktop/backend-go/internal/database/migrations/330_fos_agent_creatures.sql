-- FounderOS 2.2 B (spec/v3/workstreams/B-brain.md §6.7, §12, B-52; SPEC CR44):
-- an agent's creature.
--
-- No row means the default: seed from fnv1a32(agent_id), swatch null. A row
-- holds a swatch an owner picked (B-53), or a 2.1 avatar choice carried over
-- once (migrated_from 'avatar:<character>:<palette>:<accessory>', swatch from
-- the palette's number mod 6). The seed and the family rule are shared by Go
-- (internal/founderos/agents/creature.go) and the web
-- (web/src/creatures/defaults.ts), both checked against
-- web/src/creatures/vectors.json. fos_agent_avatars stays, read-only, through
-- 2.2 (Q-B-13).
CREATE TABLE IF NOT EXISTS fos_agent_creatures (
    workspace_id   uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    agent_id       uuid PRIMARY KEY REFERENCES fos_agents(id) ON DELETE CASCADE,
    seed           bigint NOT NULL CHECK (seed BETWEEN 0 AND 4294967295),
    swatch         smallint CHECK (swatch IS NULL OR swatch BETWEEN 0 AND 5),
    migrated_from  text CHECK (migrated_from IS NULL OR length(migrated_from) <= 80),
    chosen_by      text NOT NULL CHECK (length(chosen_by) BETWEEN 1 AND 128),
    chosen_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_fos_agent_creatures_workspace ON fos_agent_creatures (workspace_id);
SELECT fos_apply_tenancy('fos_agent_creatures');

-- Carry over: Go computes the seed at first boot (one fnv1a32 shared with TS;
-- agents.BackfillCreatureSeeds sets seed for rows with migrated_from LIKE
-- 'avatar:%' AND seed = 0, once, idempotently).
INSERT INTO fos_agent_creatures (workspace_id, agent_id, seed, swatch, migrated_from, chosen_by, chosen_at)
SELECT workspace_id, agent_id, 0,
       (substring(palette from '[0-9]+')::int % 6)::smallint,
       'avatar:' || "character" || ':' || palette || ':' || coalesce(accessory, ''),
       chosen_by, chosen_at
FROM fos_agent_avatars
ON CONFLICT (agent_id) DO NOTHING;
