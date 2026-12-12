-- FounderOS 2.1 W06 (D17): the owner's department to OptimalEngine node
-- mapping (spec/v2/workstreams/W06-brain.md §9, W06-17).
--
-- No row means "match by name, then by slug": a case-insensitive exact name
-- match against a top-level OE node, then the department slug equal to the
-- node slug. A row with mode 'node' is the owner's choice and wins; a row
-- with mode 'none' means "never map this department". A node maps to at most
-- one department, so two owner choices can't name the same node. Writes are
-- owner only (the route gate); the API checks the department is in the
-- caller's workspace before it writes.
CREATE TABLE IF NOT EXISTS fos_brain_dept_map (
    workspace_id   uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    department_id  uuid NOT NULL REFERENCES fos_departments(id) ON DELETE CASCADE,
    mode           text NOT NULL CHECK (mode IN ('node', 'none')),
    oe_node_slug   text CHECK (oe_node_slug IS NULL OR length(oe_node_slug) BETWEEN 1 AND 200),
    set_by         text NOT NULL CHECK (length(set_by) BETWEEN 1 AND 128),
    updated_at     timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (workspace_id, department_id),
    CHECK ((mode = 'node') = (oe_node_slug IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_fos_brain_dept_map_node
    ON fos_brain_dept_map (workspace_id, oe_node_slug) WHERE oe_node_slug IS NOT NULL;
SELECT fos_apply_tenancy('fos_brain_dept_map');
