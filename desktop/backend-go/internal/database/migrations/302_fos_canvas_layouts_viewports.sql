-- FounderOS 2.2 C (spec/v3/workstreams/C-canvas.md §6, items C-62, C-80,
-- C-83): saved layouts (K1 Layout) and each member's viewport (K1 Viewport).
-- A layout holds positions only, never content, and is shared with the
-- space's members. A viewport is personal and never an op.

CREATE TABLE IF NOT EXISTS fos_canvas_layouts (
    id            uuid PRIMARY KEY,                      -- UUID v7, made in Go
    workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    space_id      uuid NOT NULL REFERENCES fos_canvas_spaces(id) ON DELETE CASCADE,
    name          text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
    -- [{window_id, rect: {x, y, w, h}, state, z}], at most 250 entries.
    windows       jsonb NOT NULL DEFAULT '[]'::jsonb
                  CHECK (jsonb_typeof(windows) = 'array' AND jsonb_array_length(windows) <= 250),
    created_by    text NOT NULL CHECK (char_length(created_by) BETWEEN 1 AND 255),
    created_at    timestamptz NOT NULL DEFAULT now(),
    updated_at    timestamptz NOT NULL DEFAULT now()
);
-- Names are unique per space, ignoring case. At most 50 a space (service check).
CREATE UNIQUE INDEX IF NOT EXISTS uq_fos_canvas_layouts_name
    ON fos_canvas_layouts (workspace_id, space_id, lower(name));
DROP TRIGGER IF EXISTS trg_fos_canvas_layouts_touch ON fos_canvas_layouts;
CREATE TRIGGER trg_fos_canvas_layouts_touch BEFORE UPDATE ON fos_canvas_layouts
    FOR EACH ROW EXECUTE FUNCTION fos_touch_updated_at();
SELECT fos_apply_tenancy('fos_canvas_layouts');

CREATE TABLE IF NOT EXISTS fos_canvas_viewports (
    workspace_id     uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    space_id         uuid NOT NULL REFERENCES fos_canvas_spaces(id) ON DELETE CASCADE,
    user_id          text NOT NULL CHECK (char_length(user_id) BETWEEN 1 AND 255),
    x                double precision NOT NULL DEFAULT 0 CHECK (x BETWEEN -1e6 AND 1e6),
    y                double precision NOT NULL DEFAULT 0 CHECK (y BETWEEN -1e6 AND 1e6),
    zoom             double precision NOT NULL DEFAULT 1 CHECK (zoom BETWEEN 0.1 AND 2.0),
    view             text NOT NULL DEFAULT 'space' CHECK (view IN ('space', 'grid', 'focus', 'chat')),
    focus_window_id  uuid,
    updated_at       timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (workspace_id, space_id, user_id)
);
SELECT fos_apply_tenancy('fos_canvas_viewports');
