-- FounderOS 2.1 W09-11 (spec/v2/workstreams/W09-studio.md §6.1, §6.2, 252).
-- Links give an idea many edits, its Content Lab origin, the chat thread it
-- came from and its reuse history without widening the row. The OE mirror
-- keeps OptimalEngine, an optional and rebuildable index, in step. Angle runs
-- keep the GladOS fields the import would otherwise drop (research 02 §3.8).

CREATE TABLE IF NOT EXISTS fos_studio_idea_links (
    workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    idea_id       uuid NOT NULL REFERENCES fos_studio_ideas(id) ON DELETE CASCADE,
    kind          text NOT NULL CHECK (kind IN ('lab_idea', 'angle_run', 'edit', 'thread', 'message', 'post', 'idea')),
    ref           text NOT NULL CHECK (length(ref) BETWEEN 1 AND 200),
    role          text NOT NULL CHECK (role IN ('origin', 'made', 'reused', 'related', 'duplicate_of')),
    created_by    text,
    created_at    timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (idea_id, kind, ref, role)
);
CREATE INDEX IF NOT EXISTS idx_fos_studio_idea_links_ref ON fos_studio_idea_links (workspace_id, kind, ref);
SELECT fos_apply_tenancy('fos_studio_idea_links');

CREATE TABLE IF NOT EXISTS fos_studio_idea_oe (
    workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    idea_id       uuid NOT NULL REFERENCES fos_studio_ideas(id) ON DELETE CASCADE,
    oe_signal_id  text,
    content_sha   char(64) NOT NULL,
    state         text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'ingested', 'failed')),
    error         text CHECK (error IS NULL OR length(error) <= 500),
    ingested_at   timestamptz,
    PRIMARY KEY (workspace_id, idea_id)
);
CREATE INDEX IF NOT EXISTS idx_fos_studio_idea_oe_state ON fos_studio_idea_oe (workspace_id, state);
SELECT fos_apply_tenancy('fos_studio_idea_oe');

ALTER TABLE fos_studio_angle_runs ADD COLUMN IF NOT EXISTS dropped jsonb;
ALTER TABLE fos_studio_angle_runs ADD COLUMN IF NOT EXISTS pool text;
ALTER TABLE fos_studio_angle_runs ADD COLUMN IF NOT EXISTS searched jsonb;
ALTER TABLE fos_studio_angle_runs ADD COLUMN IF NOT EXISTS hook_index integer;
ALTER TABLE fos_studio_angle_runs ADD COLUMN IF NOT EXISTS step_note text CHECK (step_note IS NULL OR length(step_note) <= 200);

-- Send to Studio's provenance (W09-18): the Lab writes fos_lab_handoffs in
-- the same transaction as Studio's CreateIdeaTx, and its call doesn't pass
-- the Lab idea's id, so the origin link is written here, in that same
-- transaction, on whichever Studio idea the handoff names (a new one, or the
-- existing idea a duplicate resolved to).
CREATE OR REPLACE FUNCTION fos_studio_idea_link_from_lab() RETURNS trigger
LANGUAGE plpgsql AS $fn$
BEGIN
    INSERT INTO fos_studio_idea_links (workspace_id, idea_id, kind, ref, role, created_by)
    SELECT NEW.workspace_id, i.id, 'lab_idea', NEW.cintel_idea_id::text, 'origin', NEW.sent_by
    FROM fos_studio_ideas i WHERE i.id = NEW.studio_idea_id
    ON CONFLICT DO NOTHING;
    RETURN NEW;
END
$fn$;
DROP TRIGGER IF EXISTS fos_lab_handoffs_idea_link ON fos_lab_handoffs;
CREATE TRIGGER fos_lab_handoffs_idea_link AFTER INSERT ON fos_lab_handoffs
    FOR EACH ROW EXECUTE FUNCTION fos_studio_idea_link_from_lab();
