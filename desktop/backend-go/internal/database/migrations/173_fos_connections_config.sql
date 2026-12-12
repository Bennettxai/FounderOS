-- FounderOS M10 Connections (2 of 2): non-secret connection fields per
-- workspace (spec/modules/M10-connections.md §4.2), such as a GoHighLevel
-- location id or a model gateway URL. Secrets live in fos_workspace_secrets;
-- the Go layer refuses any field the catalogue marks secret.
CREATE TABLE IF NOT EXISTS fos_connection_config (
    workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    slug          text NOT NULL CHECK (slug ~ '^[a-z][a-z0-9]{1,31}$'),
    name          text NOT NULL CHECK (name ~ '^[A-Z][A-Z0-9_]{1,63}$'),
    value         text NOT NULL CHECK (length(value) BETWEEN 1 AND 500),
    updated_by    text,
    updated_at    timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (workspace_id, slug, name)
);
DROP TRIGGER IF EXISTS fos_connection_config_touch ON fos_connection_config;
CREATE TRIGGER fos_connection_config_touch BEFORE UPDATE ON fos_connection_config
    FOR EACH ROW EXECUTE FUNCTION fos_touch_updated_at();
SELECT fos_apply_tenancy('fos_connection_config');
