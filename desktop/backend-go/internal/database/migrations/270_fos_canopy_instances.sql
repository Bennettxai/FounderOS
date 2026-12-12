-- FounderOS W13 (spec/v2/workstreams/W13-desktop-canopy.md §5): the Canopy
-- sidecar's owner. One local Canopy per install, attached to one workspace,
-- because Canopy keeps every session in one store and has no users or
-- tenancy of its own (R03 §4.5). Moving it means canopy-db.sh --reset.
-- Terminal sessions and file saves go to fos_activity; secrets stay in
-- fos_workspace_secrets and Electron memory, so this is the only table.

CREATE TABLE IF NOT EXISTS fos_canopy_instances (
    id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id   uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    -- 'workspace_vm' is added (271 to 274 are W13's) when hosting lands.
    mode           text NOT NULL CHECK (mode IN ('local')),
    -- A loopback URL in local mode (checked in Go before every write).
    base_url       text NOT NULL,
    -- The vendored commit, services/canopy/UPSTREAM.
    version        text NOT NULL,
    status         text NOT NULL CHECK (status IN ('starting', 'ready', 'stopped', 'error')),
    status_reason  text,
    attached_by    text NOT NULL,
    created_at     timestamptz NOT NULL DEFAULT now(),
    status_at      timestamptz NOT NULL DEFAULT now(),
    health_at      timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_fos_canopy_instances_workspace ON fos_canopy_instances (workspace_id);
-- One local Canopy per install.
CREATE UNIQUE INDEX IF NOT EXISTS uq_fos_canopy_local ON fos_canopy_instances ((true)) WHERE mode = 'local';
SELECT fos_apply_tenancy('fos_canopy_instances');

-- No SECURITY DEFINER probe: whether another of the operator's workspaces
-- holds the local Canopy is read workspace by workspace under RLS
-- (canopy.Service.localTaken), and a second attach meets uq_fos_canopy_local.

-- The Desktop and Canopy launchers can be switched off in Settings like the
-- other switchable modules (W13 §4.5).
ALTER TABLE fos_modules DROP CONSTRAINT IF EXISTS fos_modules_module_check;
ALTER TABLE fos_modules ADD CONSTRAINT fos_modules_module_check CHECK (module IN (
    'home', 'chat', 'studio', 'contentlab', 'funnel', 'agents', 'compute',
    'brain', 'skills', 'blueprint', 'connections', 'usage', 'settings',
    'desktop', 'canopy'));
