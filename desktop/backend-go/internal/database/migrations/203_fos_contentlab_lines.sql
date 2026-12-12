-- FounderOS M03 Content Lab (spec/modules/M03-content-lab.md §4.1), 1 of 3:
-- spend lines and the usage pull cursor. Line rows come from code defaults
-- on first read (§6.6), never from a seed.
CREATE TABLE IF NOT EXISTS fos_lab_lines (
    workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    line          text NOT NULL CHECK (line ~ '^[a-z]+(\.[a-z_]+)?$'),
    provider_kind text NOT NULL CHECK (provider_kind IN ('apify', 'stt', 'llm')),
    cap_cents     integer NOT NULL CHECK (cap_cents >= 0),
    enabled       boolean NOT NULL DEFAULT true,
    thin_at_pct   integer NOT NULL DEFAULT 80 CHECK (thin_at_pct BETWEEN 1 AND 100),
    updated_by    text,
    updated_at    timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (workspace_id, line)
);
SELECT fos_apply_tenancy('fos_lab_lines');

CREATE TABLE IF NOT EXISTS fos_lab_sync (
    workspace_id uuid PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
    usage_cursor bigint NOT NULL DEFAULT 0 CHECK (usage_cursor >= 0),
    last_pull_at timestamptz,
    last_health  jsonb,
    health_at    timestamptz
);
SELECT fos_apply_tenancy('fos_lab_sync');
