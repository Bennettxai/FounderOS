-- FounderOS M02 Studio (5 of 9): styles, their versions and training sources,
-- and the skills mirror synced by workers (spec/modules/M02-studio.md §4, 189).

CREATE TABLE IF NOT EXISTS fos_studio_styles (
    id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id     uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    slug             text NOT NULL CHECK (slug ~ '^[a-z0-9-]{1,48}$'),
    name             text NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
    name_set_by      text NOT NULL DEFAULT 'user' CHECK (name_set_by IN ('user', 'training')),
    purpose          text CHECK (purpose IS NULL OR length(purpose) BETWEEN 10 AND 300),
    description      text NOT NULL DEFAULT '' CHECK (length(description) <= 300),
    format           text NOT NULL CHECK (format IN ('short-form', 'long-form', 'ad-16x9')),
    aspect           text NOT NULL CHECK (aspect IN ('9:16', '16:9')),
    skills           jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_array_length(skills) <= 12),
    notes            text NOT NULL DEFAULT '' CHECK (length(notes) <= 4000),
    graded           boolean,
    inspiration      text[] NOT NULL DEFAULT '{}' CHECK (cardinality(inspiration) <= 20),
    status           text NOT NULL CHECK (status IN ('training', 'review', 'ready', 'archived')),
    version          integer NOT NULL DEFAULT 1 CHECK (version >= 1),
    gate_report      jsonb,
    demo_edit_id     uuid REFERENCES fos_studio_edits(id) ON DELETE SET NULL,
    poster_key       text,
    loop_key         text,
    picker_key       text,
    thumb_key        text,
    position         integer NOT NULL DEFAULT 0 CHECK (position BETWEEN 0 AND 1000),
    test_footage     text CHECK (test_footage IS NULL OR test_footage IN ('faceless', 'talking', 'both', 'clips')),
    train_worker_id  uuid REFERENCES fos_studio_workers(id) ON DELETE SET NULL,
    approved_at      timestamptz,
    approved_by      text,
    created_by       text,
    created_at       timestamptz NOT NULL DEFAULT now(),
    updated_at       timestamptz NOT NULL DEFAULT now(),
    UNIQUE (workspace_id, slug)
);
DROP TRIGGER IF EXISTS fos_studio_styles_touch ON fos_studio_styles;
CREATE TRIGGER fos_studio_styles_touch BEFORE UPDATE ON fos_studio_styles
    FOR EACH ROW EXECUTE FUNCTION fos_touch_updated_at();
SELECT fos_apply_tenancy('fos_studio_styles');

CREATE TABLE IF NOT EXISTS fos_studio_style_versions (
    workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    style_id      uuid NOT NULL REFERENCES fos_studio_styles(id) ON DELETE CASCADE,
    number        integer NOT NULL CHECK (number >= 1),
    demo_edit_id  uuid REFERENCES fos_studio_edits(id) ON DELETE SET NULL,
    gate_report   jsonb,
    rejected      boolean NOT NULL DEFAULT false,
    reject_lines  text[] NOT NULL DEFAULT '{}' CHECK (cardinality(reject_lines) <= 20),
    created_at    timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (style_id, number)
);
CREATE INDEX IF NOT EXISTS idx_fos_studio_style_versions ON fos_studio_style_versions (workspace_id, style_id);
SELECT fos_apply_tenancy('fos_studio_style_versions');

CREATE TABLE IF NOT EXISTS fos_studio_style_sources (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    style_id      uuid NOT NULL REFERENCES fos_studio_styles(id) ON DELETE CASCADE,
    kind          text NOT NULL CHECK (kind IN ('link', 'edit', 'upload')),
    url           text CHECK (url IS NULL OR length(url) <= 400),
    edit_id       uuid,
    upload_id     uuid,
    state         text NOT NULL DEFAULT 'waiting' CHECK (state IN ('waiting', 'uploading', 'fetching', 'fetched', 'failed')),
    duration_s    numeric CHECK (duration_s IS NULL OR duration_s <= 900),
    storage_key   text,
    error         text CHECK (error IS NULL OR length(error) <= 500),
    created_at    timestamptz NOT NULL DEFAULT now(),
    CHECK ((kind = 'link' AND url IS NOT NULL) OR (kind = 'edit' AND edit_id IS NOT NULL) OR (kind = 'upload' AND upload_id IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_fos_studio_style_sources ON fos_studio_style_sources (workspace_id, style_id);
SELECT fos_apply_tenancy('fos_studio_style_sources');

CREATE TABLE IF NOT EXISTS fos_studio_skills (
    workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    slug          text NOT NULL CHECK (slug ~ '^[a-z0-9][a-z0-9._-]{0,79}$'),
    name          text NOT NULL DEFAULT '' CHECK (length(name) <= 120),
    description   text NOT NULL DEFAULT '' CHECK (length(description) <= 1000),
    version       char(12) NOT NULL CHECK (version ~ '^[0-9a-f]{12}$'),
    body          text NOT NULL DEFAULT '' CHECK (octet_length(body) <= 262144),
    removed_at    timestamptz,
    synced_at     timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (workspace_id, slug)
);
SELECT fos_apply_tenancy('fos_studio_skills');

CREATE TABLE IF NOT EXISTS fos_studio_skill_versions (
    workspace_id   uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    slug           text NOT NULL,
    version        char(12) NOT NULL,
    body           text NOT NULL DEFAULT '',
    first_seen_at  timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (workspace_id, slug, version)
);
SELECT fos_apply_tenancy('fos_studio_skill_versions');
