-- FounderOS 2.2 T (T-terminals.md §3.7, §5; items T-27, T-49, S-I-09): a
-- project's setup, teardown and run scripts run only after the operator has
-- seen every command. The approval is stored against the SHA-256 of the
-- resolved commands, so any change to them asks again. sources holds file
-- names only (".paradev/config.toml", "orca.yaml"), never a path.

-- At most 8 relative file names inside the repo: one or two plain segments
-- (".paradev/config.toml", "orca.yaml"), never absolute, never "..".
CREATE OR REPLACE FUNCTION fos_term_source_names_ok(names text[])
RETURNS boolean
LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $fn$
    SELECT cardinality(names) <= 8 AND NOT EXISTS (
        SELECT 1 FROM unnest(names) n
        WHERE n IS NULL OR n !~ '^[A-Za-z0-9._-]{1,64}(/[A-Za-z0-9._-]{1,64})?$' OR n ~ '(^|/)\.\.?(/|$)'
    )
$fn$;

CREATE TABLE IF NOT EXISTS fos_term_config_approvals (
    id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id   uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    project_id     uuid NOT NULL REFERENCES fos_term_projects(id) ON DELETE CASCADE,
    config_sha256  text NOT NULL CHECK (config_sha256 ~ '^[0-9a-f]{64}$'),
    sources        text[] NOT NULL DEFAULT '{}' CHECK (fos_term_source_names_ok(sources)),
    approved_by    text NOT NULL CHECK (char_length(approved_by) BETWEEN 1 AND 255),
    approved_at    timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT fos_term_config_approvals_key UNIQUE (workspace_id, project_id, config_sha256)
);
SELECT fos_apply_tenancy('fos_term_config_approvals');
