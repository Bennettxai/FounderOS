-- FounderOS M02 Studio (2 of 9): the Footage library (spec/modules/M02-studio.md
-- §4, 186): sources, shoots, clips (videos and photos), shots, photos,
-- transcripts, dump plans, the OE ingest ledger, and the search indexes.

CREATE TABLE IF NOT EXISTS fos_studio_sources (
    id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id     uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    kind             text NOT NULL CHECK (kind IN ('drive_folder', 'dump_folder', 'upload')),
    name             text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
    drive_folder_id  text CHECK (drive_folder_id IS NULL OR drive_folder_id ~ '^[A-Za-z0-9_-]{10,80}$'),
    state            text NOT NULL DEFAULT 'active' CHECK (state IN ('active', 'paused', 'error')),
    scan_cursor      text,
    last_scan_at     timestamptz,
    error            text CHECK (error IS NULL OR length(error) <= 1000),
    created_by       text,
    created_at       timestamptz NOT NULL DEFAULT now(),
    CHECK (kind = 'upload' OR drive_folder_id IS NOT NULL),
    UNIQUE (workspace_id, kind, drive_folder_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_fos_studio_sources_upload ON fos_studio_sources (workspace_id) WHERE kind = 'upload';
SELECT fos_apply_tenancy('fos_studio_sources');

CREATE TABLE IF NOT EXISTS fos_studio_shoots (
    id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id      uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    title             text NOT NULL CHECK (length(title) BETWEEN 1 AND 160),
    shot_on           date,
    source_id         uuid REFERENCES fos_studio_sources(id) ON DELETE SET NULL,
    poster_key        text,
    camera            text CHECK (camera IS NULL OR length(camera) <= 60),
    graded            boolean,
    ignored           boolean NOT NULL DEFAULT false,
    assignee_user_id  text,
    pillar            text CHECK (pillar IS NULL OR length(pillar) <= 80),
    brief             text CHECK (brief IS NULL OR length(brief) <= 4000),
    dump_plan_id      uuid,
    created_at        timestamptz NOT NULL DEFAULT now(),
    updated_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_fos_studio_shoots_ws ON fos_studio_shoots (workspace_id, shot_on DESC);
CREATE INDEX IF NOT EXISTS idx_fos_studio_shoots_title ON fos_studio_shoots USING gin (title gin_trgm_ops);
DROP TRIGGER IF EXISTS fos_studio_shoots_touch ON fos_studio_shoots;
CREATE TRIGGER fos_studio_shoots_touch BEFORE UPDATE ON fos_studio_shoots
    FOR EACH ROW EXECUTE FUNCTION fos_touch_updated_at();
SELECT fos_apply_tenancy('fos_studio_shoots');

CREATE TABLE IF NOT EXISTS fos_studio_clips (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id    uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    source_id       uuid NOT NULL REFERENCES fos_studio_sources(id) ON DELETE CASCADE,
    shoot_id        uuid REFERENCES fos_studio_shoots(id) ON DELETE SET NULL,
    media           text NOT NULL DEFAULT 'video' CHECK (media IN ('video', 'photo')),
    origin          text NOT NULL CHECK (origin IN ('drive', 'upload')),
    drive_file_id   text,
    storage_key     text,
    filename        text NOT NULL CHECK (length(filename) BETWEEN 1 AND 255),
    path            text NOT NULL DEFAULT '' CHECK (length(path) <= 600 AND position('..' IN path) = 0),
    size_bytes      bigint NOT NULL DEFAULT 0 CHECK (size_bytes >= 0),
    md5             char(32),
    sha256          char(64),
    mime            text,
    duration_ms     integer CHECK (duration_ms IS NULL OR duration_ms >= 0),
    width           integer,
    height          integer,
    fps             numeric,
    vcodec          text,
    has_audio       boolean,
    camera          text,
    captured_at     timestamptz,
    captured_time   text CHECK (captured_time IS NULL OR captured_time IN ('exact', 'guessed')),
    stable_at       timestamptz,
    dump_state      text CHECK (dump_state IS NULL OR dump_state IN ('waiting', 'planned', 'organized', 'duplicate', 'ignored', 'gone')),
    index_state     text NOT NULL DEFAULT 'pending' CHECK (index_state IN ('pending', 'probing', 'indexed', 'tagged', 'failed')),
    index_error     text CHECK (index_error IS NULL OR length(index_error) <= 1000),
    ignored         boolean NOT NULL DEFAULT false,
    position        integer NOT NULL DEFAULT 0,
    first_seen_at   timestamptz NOT NULL DEFAULT now(),
    created_at      timestamptz NOT NULL DEFAULT now(),
    updated_at      timestamptz NOT NULL DEFAULT now(),
    CHECK ((drive_file_id IS NULL) <> (storage_key IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_fos_studio_clips_drive ON fos_studio_clips (workspace_id, drive_file_id) WHERE drive_file_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_fos_studio_clips_shoot ON fos_studio_clips (workspace_id, shoot_id, position);
CREATE INDEX IF NOT EXISTS idx_fos_studio_clips_dump ON fos_studio_clips (workspace_id, source_id, dump_state);
DROP TRIGGER IF EXISTS fos_studio_clips_touch ON fos_studio_clips;
CREATE TRIGGER fos_studio_clips_touch BEFORE UPDATE ON fos_studio_clips
    FOR EACH ROW EXECUTE FUNCTION fos_touch_updated_at();
SELECT fos_apply_tenancy('fos_studio_clips');

CREATE TABLE IF NOT EXISTS fos_studio_shots (
    id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id   uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    clip_id        uuid NOT NULL REFERENCES fos_studio_clips(id) ON DELETE CASCADE,
    t_in_ms        integer NOT NULL CHECK (t_in_ms >= 0),
    t_out_ms       integer NOT NULL,
    keyframe_keys  text[] NOT NULL DEFAULT '{}' CHECK (cardinality(keyframe_keys) <= 3),
    thumb_key      text,
    caption        text CHECK (caption IS NULL OR length(caption) <= 200),
    time_of_day    text,
    setting        text,
    energy         text,
    people_count   integer,
    activity       text[] NOT NULL DEFAULT '{}',
    shot_type      text[] NOT NULL DEFAULT '{}',
    quality        text[] NOT NULL DEFAULT '{}',
    orientation    text CHECK (orientation IS NULL OR orientation IN ('portrait', 'landscape', 'square')),
    tags           jsonb NOT NULL DEFAULT '{}'::jsonb,
    tag_sources    jsonb NOT NULL DEFAULT '{}'::jsonb,
    suggested      text[] NOT NULL DEFAULT '{}',
    transcript     text,
    search_text    text,
    search         tsvector GENERATED ALWAYS AS (to_tsvector('english', coalesce(search_text, ''))) STORED,
    tagged_at      timestamptz,
    CHECK (t_out_ms > t_in_ms AND t_out_ms - t_in_ms <= 20000),
    UNIQUE (clip_id, t_in_ms)
);
CREATE INDEX IF NOT EXISTS idx_fos_studio_shots_ws ON fos_studio_shots (workspace_id, clip_id, t_in_ms);
CREATE INDEX IF NOT EXISTS idx_fos_studio_shots_search ON fos_studio_shots USING gin (search);
CREATE INDEX IF NOT EXISTS idx_fos_studio_shots_facets ON fos_studio_shots (workspace_id, time_of_day, setting, energy);
CREATE INDEX IF NOT EXISTS idx_fos_studio_shots_activity ON fos_studio_shots USING gin (activity);
CREATE INDEX IF NOT EXISTS idx_fos_studio_shots_type ON fos_studio_shots USING gin (shot_type);
CREATE INDEX IF NOT EXISTS idx_fos_studio_shots_tags ON fos_studio_shots USING gin (tags);
SELECT fos_apply_tenancy('fos_studio_shots');

CREATE TABLE IF NOT EXISTS fos_studio_photos (
    id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id   uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    clip_id        uuid NOT NULL UNIQUE REFERENCES fos_studio_clips(id) ON DELETE CASCADE,
    thumb_key      text,
    caption        text CHECK (caption IS NULL OR length(caption) <= 200),
    time_of_day    text,
    setting        text,
    energy         text,
    people_count   integer,
    activity       text[] NOT NULL DEFAULT '{}',
    shot_type      text[] NOT NULL DEFAULT '{}',
    quality        text[] NOT NULL DEFAULT '{}',
    orientation    text CHECK (orientation IS NULL OR orientation IN ('portrait', 'landscape', 'square')),
    tags           jsonb NOT NULL DEFAULT '{}'::jsonb,
    tag_sources    jsonb NOT NULL DEFAULT '{}'::jsonb,
    suggested      text[] NOT NULL DEFAULT '{}',
    search_text    text,
    search         tsvector GENERATED ALWAYS AS (to_tsvector('english', coalesce(search_text, ''))) STORED,
    tagged_at      timestamptz
);
CREATE INDEX IF NOT EXISTS idx_fos_studio_photos_search ON fos_studio_photos USING gin (search);
CREATE INDEX IF NOT EXISTS idx_fos_studio_photos_facets ON fos_studio_photos (workspace_id, time_of_day, setting, energy);
CREATE INDEX IF NOT EXISTS idx_fos_studio_photos_activity ON fos_studio_photos USING gin (activity);
CREATE INDEX IF NOT EXISTS idx_fos_studio_photos_type ON fos_studio_photos USING gin (shot_type);
CREATE INDEX IF NOT EXISTS idx_fos_studio_photos_tags ON fos_studio_photos USING gin (tags);
SELECT fos_apply_tenancy('fos_studio_photos');

CREATE TABLE IF NOT EXISTS fos_studio_transcripts (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    clip_id       uuid NOT NULL REFERENCES fos_studio_clips(id) ON DELETE CASCADE,
    t_in_ms       integer NOT NULL CHECK (t_in_ms >= 0),
    t_out_ms      integer NOT NULL,
    text          text NOT NULL CHECK (length(text) <= 4000),
    CHECK (t_out_ms >= t_in_ms)
);
CREATE INDEX IF NOT EXISTS idx_fos_studio_transcripts ON fos_studio_transcripts (workspace_id, clip_id, t_in_ms);
SELECT fos_apply_tenancy('fos_studio_transcripts');

CREATE TABLE IF NOT EXISTS fos_studio_dump_plans (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    source_id     uuid NOT NULL REFERENCES fos_studio_sources(id) ON DELETE CASCADE,
    status        text NOT NULL CHECK (status IN ('building', 'proposed', 'applying', 'applied', 'failed', 'discarded', 'undone')),
    body          jsonb NOT NULL DEFAULT '{"groups": [], "duplicates": {}, "left_in_dump": []}'::jsonb,
    applied_at    timestamptz,
    undo_until    timestamptz,
    error         text,
    reason        text CHECK (reason IS NULL OR length(reason) <= 400),
    created_by    text,
    created_at    timestamptz NOT NULL DEFAULT now(),
    CHECK (jsonb_array_length(coalesce(body->'groups', '[]'::jsonb)) <= 500)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_fos_studio_dump_plans_open ON fos_studio_dump_plans (workspace_id, source_id)
    WHERE status IN ('building', 'proposed', 'applying');
SELECT fos_apply_tenancy('fos_studio_dump_plans');

CREATE TABLE IF NOT EXISTS fos_studio_oe_docs (
    workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    clip_id       uuid NOT NULL REFERENCES fos_studio_clips(id) ON DELETE CASCADE,
    oe_signal_id  text,
    content_sha   char(64) NOT NULL,
    state         text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'ingested', 'failed')),
    error         text,
    ingested_at   timestamptz,
    PRIMARY KEY (workspace_id, clip_id)
);
SELECT fos_apply_tenancy('fos_studio_oe_docs');
