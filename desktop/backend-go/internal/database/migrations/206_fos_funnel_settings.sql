-- FounderOS M04 Funnel (1 of 3): the workspace's funnel settings and the
-- per-source stage maps (spec/modules/M04-funnel.md §4, §6.2).
--
-- Journeys are never stored: they are read live from the CRMs. These rows
-- only say how to read them. A stage map row exists only when an admin saved
-- one; an unmapped external stage uses the default rule (the Attio map, then
-- the position rule).

CREATE TABLE IF NOT EXISTS fos_funnel_settings (
    workspace_id       uuid PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
    source_order       text[] NOT NULL DEFAULT '{attio,gohighlevel,businessos_crm}'
                       CHECK (source_order <@ ARRAY['attio', 'gohighlevel', 'businessos_crm']::text[]),
    likelihood_fields  jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(likelihood_fields) = 'object'),
    updated_by         text,
    updated_at         timestamptz NOT NULL DEFAULT now()
);
SELECT fos_apply_tenancy('fos_funnel_settings');

CREATE TABLE IF NOT EXISTS fos_funnel_stage_maps (
    workspace_id    uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    source          text NOT NULL CHECK (source IN ('attio', 'gohighlevel', 'businessos_crm')),
    external_stage  text NOT NULL CHECK (length(btrim(external_stage)) BETWEEN 1 AND 200),
    stage           text NOT NULL CHECK (stage IN ('first_touch', 'engaged', 'nurtured', 'opted_in', 'converted', 'excluded')),
    updated_by      text,
    updated_at      timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (workspace_id, source, external_stage)
);
SELECT fos_apply_tenancy('fos_funnel_stage_maps');
