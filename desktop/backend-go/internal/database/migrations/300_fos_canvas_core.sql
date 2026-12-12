-- FounderOS 2.2 C (spec/v3/workstreams/C-canvas.md §6, item C-80): the
-- canvas core. A space holds windows and groups (CONTRACTS K1). Window and
-- group rows, and a space's name and settings, are written only by M's
-- canvassync.Commit (SPEC CR40), which also takes the next seq on the space
-- row. C's own code inserts spaces and soft-deletes them; it never writes a
-- window or group row.
--
-- 301 is reserved: the op journal (fos_canvas_ops) is M's migration 310.

CREATE TABLE IF NOT EXISTS fos_canvas_spaces (
    id             uuid PRIMARY KEY,                      -- UUID v7, made in Go
    workspace_id   uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    name           text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120),
    owner_user_id  text NOT NULL CHECK (char_length(owner_user_id) BETWEEN 1 AND 255),
    is_default     boolean NOT NULL DEFAULT false,
    seq            bigint NOT NULL DEFAULT 0 CHECK (seq >= 0),
    settings       jsonb NOT NULL DEFAULT '{"grid": 16, "snap": true, "background": "dots"}'::jsonb,
    created_at     timestamptz NOT NULL DEFAULT now(),
    updated_at     timestamptz NOT NULL DEFAULT now(),
    deleted_at     timestamptz,
    CONSTRAINT fos_canvas_spaces_settings_shape CHECK (
        jsonb_typeof(settings) = 'object'
        AND jsonb_typeof(settings->'grid') = 'number'
        AND (settings->>'grid')::numeric BETWEEN 8 AND 64
        AND (settings->>'grid')::numeric = floor((settings->>'grid')::numeric)
        AND jsonb_typeof(settings->'snap') = 'boolean'
        AND settings->>'background' IN ('dots', 'plain', 'grid')
    )
);
-- One default "Work" space per member (C Q-C-2, K1 default).
CREATE UNIQUE INDEX IF NOT EXISTS uq_fos_canvas_spaces_default
    ON fos_canvas_spaces (workspace_id, owner_user_id) WHERE is_default AND deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_fos_canvas_spaces_ws
    ON fos_canvas_spaces (workspace_id, created_at) WHERE deleted_at IS NULL;
DROP TRIGGER IF EXISTS trg_fos_canvas_spaces_touch ON fos_canvas_spaces;
CREATE TRIGGER trg_fos_canvas_spaces_touch BEFORE UPDATE ON fos_canvas_spaces
    FOR EACH ROW EXECUTE FUNCTION fos_touch_updated_at();
SELECT fos_apply_tenancy('fos_canvas_spaces');

CREATE TABLE IF NOT EXISTS fos_canvas_groups (
    id             uuid PRIMARY KEY,                      -- client UUID v7
    workspace_id   uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    space_id       uuid NOT NULL REFERENCES fos_canvas_spaces(id) ON DELETE CASCADE,
    name           text NOT NULL DEFAULT '' CHECK (char_length(name) <= 80),
    z              text COLLATE "C" NOT NULL CHECK (char_length(z) BETWEEN 1 AND 64),
    version        bigint NOT NULL DEFAULT 0 CHECK (version >= 0),
    created_at     timestamptz NOT NULL DEFAULT now(),
    deleted_at     timestamptz
);
CREATE INDEX IF NOT EXISTS idx_fos_canvas_groups_space
    ON fos_canvas_groups (workspace_id, space_id) WHERE deleted_at IS NULL;
SELECT fos_apply_tenancy('fos_canvas_groups');

CREATE TABLE IF NOT EXISTS fos_canvas_windows (
    id               uuid PRIMARY KEY,                    -- client UUID v7
    workspace_id     uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    space_id         uuid NOT NULL REFERENCES fos_canvas_spaces(id) ON DELETE CASCADE,
    -- K2: the 18 kinds of 2.2 (contracts/canvas/kinds.json).
    kind             text NOT NULL CHECK (kind IN (
        'agent_chat', 'conductor', 'terminal_local', 'terminal_cloud', 'browser_embed', 'browser_local',
        'browser_cloud', 'computer', 'canvas_board', 'video', 'notes', 'table', 'module', 'widget',
        'brain', 'agents', 'whatsapp', 'user_module')),
    -- The kind's (or the K8 manifest page's) value at insert. The loopback
    -- rule for browser_embed depends on the current URL, so the projection
    -- applies it at read time.
    shareable        boolean NOT NULL,
    ref_type         text CHECK (ref_type IS NULL OR (ref_type ~ '^[a-z][a-z0-9_]*$' AND char_length(ref_type) <= 64)),
    ref_id           text CHECK (ref_id IS NULL OR char_length(ref_id) BETWEEN 1 AND 200),
    -- BETWEEN also rejects NaN and the infinities.
    x                double precision NOT NULL CHECK (x BETWEEN -1e6 AND 1e6),
    y                double precision NOT NULL CHECK (y BETWEEN -1e6 AND 1e6),
    w                double precision NOT NULL CHECK (w > 0 AND w <= 1e6),
    h                double precision NOT NULL CHECK (h > 0 AND h <= 1e6),
    z                text COLLATE "C" NOT NULL CHECK (char_length(z) BETWEEN 1 AND 64),
    state            text NOT NULL DEFAULT 'normal' CHECK (state IN ('normal', 'minimized', 'docked')),
    group_id         uuid REFERENCES fos_canvas_groups(id) ON DELETE SET NULL,
    title            text NOT NULL DEFAULT '' CHECK (char_length(title) <= 200),
    locked           boolean NOT NULL DEFAULT false,
    props            jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(props) = 'object' AND pg_column_size(props) <= 8192),
    version          bigint NOT NULL DEFAULT 0 CHECK (version >= 0),
    created_by_kind  text NOT NULL CHECK (created_by_kind IN ('member', 'guest', 'agent', 'system')),
    created_by_id    text NOT NULL CHECK (char_length(created_by_id) BETWEEN 1 AND 255),
    origin           jsonb CHECK (origin IS NULL OR jsonb_typeof(origin) = 'object'),
    updated_by_kind  text NOT NULL CHECK (updated_by_kind IN ('member', 'guest', 'agent', 'system')),
    updated_by_id    text NOT NULL CHECK (char_length(updated_by_id) BETWEEN 1 AND 255),
    created_at       timestamptz NOT NULL DEFAULT now(),
    updated_at       timestamptz NOT NULL DEFAULT now(),
    deleted_at       timestamptz,
    CONSTRAINT fos_canvas_windows_ref_pair CHECK ((ref_type IS NULL) = (ref_id IS NULL))
);
CREATE INDEX IF NOT EXISTS idx_fos_canvas_windows_space
    ON fos_canvas_windows (workspace_id, space_id) WHERE deleted_at IS NULL;
-- Trash and the nightly purge read deleted rows by age.
CREATE INDEX IF NOT EXISTS idx_fos_canvas_windows_deleted
    ON fos_canvas_windows (workspace_id, deleted_at) WHERE deleted_at IS NOT NULL;
SELECT fos_apply_tenancy('fos_canvas_windows');

-- A window's identity never changes (K1: ref and kind are set at create;
-- created_by and origin are the server's). Any update to these columns is
-- refused here, whatever code path tries it.
CREATE OR REPLACE FUNCTION fos_canvas_windows_immutable() RETURNS trigger
LANGUAGE plpgsql AS $fn$
BEGIN
    IF NEW.kind IS DISTINCT FROM OLD.kind
       OR NEW.ref_type IS DISTINCT FROM OLD.ref_type
       OR NEW.ref_id IS DISTINCT FROM OLD.ref_id
       OR NEW.shareable IS DISTINCT FROM OLD.shareable
       OR NEW.space_id IS DISTINCT FROM OLD.space_id
       OR NEW.workspace_id IS DISTINCT FROM OLD.workspace_id
       OR NEW.created_by_kind IS DISTINCT FROM OLD.created_by_kind
       OR NEW.created_by_id IS DISTINCT FROM OLD.created_by_id
       OR NEW.origin IS DISTINCT FROM OLD.origin THEN
        RAISE EXCEPTION 'fos_canvas_windows: kind, ref, shareable, space, workspace, created_by and origin are immutable'
            USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END
$fn$;
DROP TRIGGER IF EXISTS fos_canvas_windows_immutable ON fos_canvas_windows;
CREATE TRIGGER fos_canvas_windows_immutable BEFORE UPDATE ON fos_canvas_windows
    FOR EACH ROW EXECUTE FUNCTION fos_canvas_windows_immutable();
