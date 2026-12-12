-- FounderOS M02 Studio (6 of 9): editing rules and their append-only event
-- log, library assets, and chunked uploads (spec/modules/M02-studio.md §4, 190).

CREATE TABLE IF NOT EXISTS fos_studio_rules (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    scope       text NOT NULL CHECK (scope IN ('edit', 'style', 'skill', 'universal')),
    style_id    uuid REFERENCES fos_studio_styles(id) ON DELETE CASCADE,
    edit_id     uuid REFERENCES fos_studio_edits(id) ON DELETE CASCADE,
    skill_slug  text,
    category    text NOT NULL DEFAULT 'other' CHECK (category IN ('cutting', 'captions', 'sfx', 'music', 'overlays', 'motion',
                    'framing', 'colour', 'pacing', 'screen', 'other')),
    kind        text NOT NULL DEFAULT 'prose' CHECK (kind IN ('prose', 'check')),
    hard        boolean NOT NULL DEFAULT false,
    why         text CHECK (why IS NULL OR length(why) <= 300),
    body        text NOT NULL CHECK (length(body) BETWEEN 1 AND 500),
    source      text NOT NULL CHECK (source IN ('note', 'import', 'ban', 'manual', 'reject', 'chat')),
    status      text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suggested', 'dismissed', 'retired')),
    seen_count  integer NOT NULL DEFAULT 0,
    evidence    jsonb NOT NULL DEFAULT '[]'::jsonb,
    created_by  text,
    created_at  timestamptz NOT NULL DEFAULT now(),
    updated_at  timestamptz NOT NULL DEFAULT now(),
    CHECK (scope <> 'style' OR style_id IS NOT NULL),
    CHECK (scope <> 'edit' OR edit_id IS NOT NULL),
    CHECK (scope <> 'skill' OR skill_slug IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_fos_studio_rules ON fos_studio_rules (workspace_id, scope, status);
DROP TRIGGER IF EXISTS fos_studio_rules_touch ON fos_studio_rules;
CREATE TRIGGER fos_studio_rules_touch BEFORE UPDATE ON fos_studio_rules
    FOR EACH ROW EXECUTE FUNCTION fos_touch_updated_at();
SELECT fos_apply_tenancy('fos_studio_rules');

CREATE TABLE IF NOT EXISTS fos_studio_rule_events (
    id            bigserial PRIMARY KEY,
    workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    rule_id       uuid NOT NULL,
    action        text NOT NULL CHECK (action IN ('created', 'promoted', 'dismissed', 'retired', 'edited')),
    actor         text,
    at            timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_fos_studio_rule_events ON fos_studio_rule_events (workspace_id, rule_id, at);
DROP TRIGGER IF EXISTS fos_studio_rule_events_append_only ON fos_studio_rule_events;
CREATE TRIGGER fos_studio_rule_events_append_only BEFORE UPDATE OR DELETE ON fos_studio_rule_events
    FOR EACH ROW EXECUTE FUNCTION fos_studio_append_only();
SELECT fos_apply_tenancy('fos_studio_rule_events', true);

CREATE TABLE IF NOT EXISTS fos_studio_assets (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    kind          text NOT NULL CHECK (kind IN ('music', 'sfx', 'overlay', 'logo', 'font', 'image', 'broll', 'other')),
    name          text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
    tags          text[] NOT NULL DEFAULT '{}' CHECK (cardinality(tags) <= 20),
    storage_key   text NOT NULL,
    size_bytes    bigint NOT NULL DEFAULT 0,
    mime          text,
    banned        boolean NOT NULL DEFAULT false,
    banned_at     timestamptz,
    ban_reason    text CHECK (ban_reason IS NULL OR length(ban_reason) <= 300),
    used_count    integer NOT NULL DEFAULT 0,
    last_used_at  timestamptz,
    created_by    text,
    created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_fos_studio_assets ON fos_studio_assets (workspace_id, kind, banned);
CREATE INDEX IF NOT EXISTS idx_fos_studio_assets_tags ON fos_studio_assets USING gin (tags);
SELECT fos_apply_tenancy('fos_studio_assets');

CREATE TABLE IF NOT EXISTS fos_studio_uploads (
    id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id     uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    purpose          text NOT NULL CHECK (purpose IN ('footage', 'asset', 'style_source', 'worker_output')),
    name             text NOT NULL CHECK (length(name) BETWEEN 1 AND 255),
    size_bytes       bigint NOT NULL CHECK (size_bytes >= 0),
    content_type     text NOT NULL DEFAULT 'application/octet-stream',
    chunk_bytes      integer NOT NULL DEFAULT 52428800,
    parts_total      integer NOT NULL CHECK (parts_total >= 1),
    parts_done       integer NOT NULL DEFAULT 0,
    state            text NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'complete', 'aborted', 'failed')),
    storage_key      text NOT NULL,
    sha256           char(64),
    created_by_kind  text NOT NULL CHECK (created_by_kind IN ('user', 'worker')),
    created_by_id    text,
    expires_at       timestamptz NOT NULL,
    created_at       timestamptz NOT NULL DEFAULT now(),
    CHECK ((purpose = 'footage' AND size_bytes <= 21474836480)
        OR (purpose IN ('asset', 'style_source') AND size_bytes <= 2147483648)
        OR (purpose = 'worker_output' AND size_bytes <= 53687091200))
);
CREATE INDEX IF NOT EXISTS idx_fos_studio_uploads ON fos_studio_uploads (workspace_id, state, expires_at);
SELECT fos_apply_tenancy('fos_studio_uploads');

CREATE TABLE IF NOT EXISTS fos_studio_upload_parts (
    workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    upload_id     uuid NOT NULL REFERENCES fos_studio_uploads(id) ON DELETE CASCADE,
    n             integer NOT NULL CHECK (n >= 1),
    size          integer NOT NULL CHECK (size >= 0),
    etag          text NOT NULL,
    created_at    timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (upload_id, n)
);
CREATE INDEX IF NOT EXISTS idx_fos_studio_upload_parts ON fos_studio_upload_parts (workspace_id, upload_id);
SELECT fos_apply_tenancy('fos_studio_upload_parts');
