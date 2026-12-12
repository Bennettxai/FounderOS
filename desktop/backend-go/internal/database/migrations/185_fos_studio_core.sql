-- FounderOS M02 Studio (1 of 9): settings, the Studio profile of an M06
-- machine (R1: identity, token and liveness stay in fos_computers), and
-- custom worker presets (spec/modules/M02-studio.md §4, 185).

CREATE TABLE IF NOT EXISTS fos_studio_settings (
    workspace_id           uuid PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
    queue_paused           boolean NOT NULL DEFAULT false,
    auto_wake              boolean NOT NULL DEFAULT true,
    member_link_hosts      text[] NOT NULL DEFAULT '{instagram.com,youtube.com,youtu.be}'
                           CHECK (cardinality(member_link_hosts) <= 30),
    member_posts_per_hour  integer NOT NULL DEFAULT 6 CHECK (member_posts_per_hour BETWEEN 1 AND 60),
    member_posts_per_day   integer NOT NULL DEFAULT 20 CHECK (member_posts_per_day BETWEEN 1 AND 200),
    default_platforms      text[] NOT NULL DEFAULT '{instagram,facebook}'
                           CHECK (default_platforms <@ ARRAY['instagram', 'facebook', 'tiktok', 'youtube', 'linkedin', 'x']::text[]),
    timezone               text NOT NULL DEFAULT 'UTC' CHECK (length(timezone) BETWEEN 1 AND 64),
    export_drive_folder_id text CHECK (export_drive_folder_id IS NULL OR export_drive_folder_id ~ '^[A-Za-z0-9_-]{10,80}$'),
    index_footage          boolean NOT NULL DEFAULT true,
    session_started_at     timestamptz,
    updated_by             text,
    updated_at             timestamptz NOT NULL DEFAULT now()
);
SELECT fos_apply_tenancy('fos_studio_settings');

CREATE TABLE IF NOT EXISTS fos_studio_workers (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id    uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    computer_id     uuid NOT NULL UNIQUE REFERENCES fos_computers(id) ON DELETE CASCADE,
    kind            text NOT NULL CHECK (kind IN ('mac', 'cloud')),
    enabled         boolean NOT NULL DEFAULT true,
    paused          boolean NOT NULL DEFAULT false,
    takes_work      boolean NOT NULL DEFAULT true,
    can_grade       boolean NOT NULL DEFAULT false,
    caps            text[] NOT NULL DEFAULT '{}'
                    CHECK (caps <@ ARRAY['edit', 'train', 'render', 'grade', 'post']::text[]),
    self_check      jsonb,
    bundle_version  text CHECK (bundle_version IS NULL OR length(bundle_version) <= 80),
    ready_at        timestamptz,
    current_job_id  uuid,
    idle_stop_min   integer NOT NULL DEFAULT 15 CHECK (idle_stop_min BETWEEN 5 AND 240),
    idle_since      timestamptz,
    auto_off_since  timestamptz,
    wake            jsonb,
    setup_step      integer NOT NULL DEFAULT 0 CHECK (setup_step BETWEEN 0 AND 7),
    boot_log        text CHECK (boot_log IS NULL OR length(boot_log) <= 16384),
    preset_id       text,
    size            text CHECK (size IS NULL OR size IN ('xs', 'small', 'medium', 'large', 'xl')),
    fake            boolean NOT NULL DEFAULT false,
    created_by      text,
    created_at      timestamptz NOT NULL DEFAULT now(),
    updated_at      timestamptz NOT NULL DEFAULT now(),
    CHECK (can_grade = false OR kind = 'mac')
);
CREATE INDEX IF NOT EXISTS idx_fos_studio_workers_ws ON fos_studio_workers (workspace_id, kind);
DROP TRIGGER IF EXISTS fos_studio_workers_touch ON fos_studio_workers;
CREATE TRIGGER fos_studio_workers_touch BEFORE UPDATE ON fos_studio_workers
    FOR EACH ROW EXECUTE FUNCTION fos_touch_updated_at();
SELECT fos_apply_tenancy('fos_studio_workers');

CREATE TABLE IF NOT EXISTS fos_studio_worker_presets (
    id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id   uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    name           text NOT NULL CHECK (length(name) BETWEEN 1 AND 40),
    size           text NOT NULL CHECK (size IN ('xs', 'small', 'medium', 'large', 'xl')),
    idle_stop_min  integer NOT NULL DEFAULT 15 CHECK (idle_stop_min BETWEEN 5 AND 240),
    created_by     text,
    created_at     timestamptz NOT NULL DEFAULT now(),
    UNIQUE (workspace_id, name)
);
SELECT fos_apply_tenancy('fos_studio_worker_presets');
