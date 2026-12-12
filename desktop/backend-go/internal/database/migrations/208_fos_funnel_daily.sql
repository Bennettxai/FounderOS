-- FounderOS M04 Funnel (3 of 3): daily stage counts for the trend
-- (spec/modules/M04-funnel.md §4, §6.3). Written by fos-funnel-daily for each
-- live source only, so a gap stays a gap. No names, emails or record ids:
-- counts and a USD converted value only (other currencies are never
-- converted, so they never land here).

CREATE TABLE IF NOT EXISTS fos_funnel_daily (
    workspace_id           uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    day                    date NOT NULL,
    source                 text NOT NULL CHECK (source IN ('attio', 'gohighlevel', 'businessos_crm')),
    stage                  text NOT NULL CHECK (stage IN ('first_touch', 'engaged', 'nurtured', 'opted_in', 'converted')),
    lane                   text NOT NULL CHECK (lane IN ('organic', 'ads', 'crm')),
    count                  integer NOT NULL CHECK (count >= 0),
    converted_value_cents  bigint CHECK (converted_value_cents IS NULL OR converted_value_cents >= 0),
    PRIMARY KEY (workspace_id, day, source, stage, lane)
);
SELECT fos_apply_tenancy('fos_funnel_daily');
