-- FounderOS M02 Studio (7 of 9): the content calendar: weekday pillars,
-- weekly targets, ideas, entries (2 a day) and Find angles runs
-- (spec/modules/M02-studio.md §4, 191).

CREATE TABLE IF NOT EXISTS fos_studio_pillars (
    workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    weekday       integer NOT NULL CHECK (weekday BETWEEN 0 AND 6),
    name          text CHECK (name IS NULL OR length(name) <= 80),
    colour_token  text CHECK (colour_token IS NULL OR colour_token IN ('chart-1', 'chart-2', 'chart-3', 'chart-4', 'chart-5')),
    feed          boolean NOT NULL DEFAULT true,
    PRIMARY KEY (workspace_id, weekday)
);
SELECT fos_apply_tenancy('fos_studio_pillars');

CREATE TABLE IF NOT EXISTS fos_studio_targets (
    workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    platform      text NOT NULL CHECK (platform IN ('instagram', 'facebook', 'tiktok', 'youtube', 'linkedin', 'x')),
    per_week      integer NOT NULL CHECK (per_week BETWEEN 0 AND 50),
    PRIMARY KEY (workspace_id, platform)
);
SELECT fos_apply_tenancy('fos_studio_targets');

CREATE TABLE IF NOT EXISTS fos_studio_ideas (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    title         text NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
    day           date,
    pillar        text CHECK (pillar IS NULL OR length(pillar) <= 80),
    hook          text NOT NULL DEFAULT '' CHECK (length(hook) <= 500),
    body          text NOT NULL DEFAULT '' CHECK (length(body) <= 2000),
    format        text NOT NULL DEFAULT '' CHECK (length(format) <= 80),
    cta           text NOT NULL DEFAULT '' CHECK (length(cta) <= 120),
    tam           text NOT NULL DEFAULT '' CHECK (length(tam) <= 500),
    type          text NOT NULL DEFAULT 'other' CHECK (type IN ('main', 'trial', 'prompt_pack', 'ad', 'other')),
    length_s      integer CHECK (length_s IS NULL OR length_s BETWEEN 1 AND 7200),
    platforms     text[] NOT NULL DEFAULT '{}'
                  CHECK (platforms <@ ARRAY['instagram', 'facebook', 'tiktok', 'youtube', 'linkedin', 'x']::text[]),
    notes         text NOT NULL DEFAULT '' CHECK (length(notes) <= 4000),
    footage_url   text NOT NULL DEFAULT '' CHECK (length(footage_url) <= 500),
    edit_id       uuid REFERENCES fos_studio_edits(id) ON DELETE SET NULL,
    archived      boolean NOT NULL DEFAULT false,
    created_by    text,
    created_at    timestamptz NOT NULL DEFAULT now(),
    updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_fos_studio_ideas ON fos_studio_ideas (workspace_id, archived, day);
DROP TRIGGER IF EXISTS fos_studio_ideas_touch ON fos_studio_ideas;
CREATE TRIGGER fos_studio_ideas_touch BEFORE UPDATE ON fos_studio_ideas
    FOR EACH ROW EXECUTE FUNCTION fos_touch_updated_at();
SELECT fos_apply_tenancy('fos_studio_ideas');

CREATE TABLE IF NOT EXISTS fos_studio_idea_shoots (
    workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    idea_id       uuid NOT NULL REFERENCES fos_studio_ideas(id) ON DELETE CASCADE,
    shoot_id      uuid NOT NULL REFERENCES fos_studio_shoots(id) ON DELETE CASCADE,
    PRIMARY KEY (idea_id, shoot_id)
);
CREATE INDEX IF NOT EXISTS idx_fos_studio_idea_shoots ON fos_studio_idea_shoots (workspace_id, shoot_id);
SELECT fos_apply_tenancy('fos_studio_idea_shoots');

CREATE TABLE IF NOT EXISTS fos_studio_entries (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    edit_id       uuid REFERENCES fos_studio_edits(id) ON DELETE CASCADE,
    idea_id       uuid REFERENCES fos_studio_ideas(id) ON DELETE CASCADE,
    day           date NOT NULL,
    position      integer NOT NULL CHECK (position BETWEEN 1 AND 2),
    platforms     text[] NOT NULL CHECK (cardinality(platforms) >= 1
                  AND platforms <@ ARRAY['instagram', 'facebook', 'tiktok', 'youtube', 'linkedin', 'x']::text[]),
    time          time,
    draft         boolean NOT NULL DEFAULT false,
    created_by    text,
    created_at    timestamptz NOT NULL DEFAULT now(),
    CHECK ((edit_id IS NULL) <> (idea_id IS NULL)),
    UNIQUE (workspace_id, day, position)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_fos_studio_entries_edit ON fos_studio_entries (workspace_id, edit_id) WHERE edit_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_fos_studio_entries_idea ON fos_studio_entries (workspace_id, idea_id) WHERE idea_id IS NOT NULL;
SELECT fos_apply_tenancy('fos_studio_entries');

CREATE TABLE IF NOT EXISTS fos_studio_angle_runs (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    idea_id       uuid NOT NULL REFERENCES fos_studio_ideas(id) ON DELETE CASCADE,
    status        text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'researching', 'writing', 'ready', 'picked', 'failed')),
    angles        jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_array_length(angles) <= 3),
    picked        integer CHECK (picked IS NULL OR picked BETWEEN 1 AND 3),
    body          text,
    error         text,
    reservation_id uuid,
    created_at    timestamptz NOT NULL DEFAULT now(),
    finished_at   timestamptz
);
CREATE INDEX IF NOT EXISTS idx_fos_studio_angle_runs ON fos_studio_angle_runs (workspace_id, idea_id, created_at DESC);
SELECT fos_apply_tenancy('fos_studio_angle_runs');
