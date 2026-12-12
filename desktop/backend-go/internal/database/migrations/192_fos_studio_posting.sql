-- FounderOS M02 Studio (8 of 9): posts (typed by hand or made by a run),
-- Zernio post runs, and member publishes (spec/modules/M02-studio.md §4, 192).

CREATE TABLE IF NOT EXISTS fos_studio_posts (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id    uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    edit_id         uuid NOT NULL REFERENCES fos_studio_edits(id) ON DELETE CASCADE,
    platform        text NOT NULL CHECK (platform IN ('instagram', 'facebook', 'tiktok', 'youtube', 'linkedin', 'x')),
    account         text NOT NULL DEFAULT '' CHECK (length(account) <= 120),
    post_type       text NOT NULL DEFAULT 'main' CHECK (post_type IN ('main', 'trial', 'story')),
    url             text CHECK (url IS NULL OR url ~ '^https://'),
    posted_on       date NOT NULL,
    views           bigint CHECK (views IS NULL OR views >= 0),
    views_at        timestamptz,
    cta             text CHECK (cta IS NULL OR length(cta) <= 120),
    notes           text CHECK (notes IS NULL OR length(notes) <= 1000),
    source          text NOT NULL CHECK (source IN ('hand', 'post_run', 'member')),
    zernio_post_id  text,
    created_by      text,
    created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_fos_studio_posts ON fos_studio_posts (workspace_id, edit_id, posted_on);
SELECT fos_apply_tenancy('fos_studio_posts');

CREATE TABLE IF NOT EXISTS fos_studio_post_runs (
    id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id      uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    edit_id           uuid NOT NULL REFERENCES fos_studio_edits(id) ON DELETE CASCADE,
    version           integer NOT NULL,
    status            text NOT NULL DEFAULT 'review' CHECK (status IN ('queued', 'review', 'running', 'posted', 'failed', 'cancelled')),
    step              integer NOT NULL DEFAULT 1 CHECK (step BETWEEN 1 AND 4),
    steps             jsonb NOT NULL DEFAULT '[]'::jsonb,
    caption           text NOT NULL CHECK (length(caption) BETWEEN 1 AND 2200),
    keyword           text CHECK (keyword IS NULL OR (length(keyword) <= 40 AND keyword ~ '^[A-Za-z0-9]*$')),
    platforms         text[] NOT NULL CHECK ('instagram' = ANY (platforms) AND platforms <@ ARRAY['instagram', 'facebook']::text[]),
    when_mode         text NOT NULL DEFAULT 'now' CHECK (when_mode IN ('now', 'planned')),
    due_at            timestamptz,
    dry               boolean NOT NULL DEFAULT false,
    approval_id       uuid,
    idempotency_key   text NOT NULL,
    zernio_post_id    text,
    zernio_media_url  text,
    ig_url            text,
    fb_url            text,
    error             text,
    fix_note          text CHECK (fix_note IS NULL OR length(fix_note) <= 1000),
    verify_until      timestamptz,
    created_by        text,
    created_at        timestamptz NOT NULL DEFAULT now(),
    finished_at       timestamptz,
    UNIQUE (workspace_id, idempotency_key)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_fos_studio_post_runs_open ON fos_studio_post_runs (edit_id) WHERE status IN ('queued', 'review', 'running');
SELECT fos_apply_tenancy('fos_studio_post_runs');

CREATE TABLE IF NOT EXISTS fos_studio_member_publishes (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id    uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    edit_id         uuid NOT NULL REFERENCES fos_studio_edits(id) ON DELETE CASCADE,
    platform        text NOT NULL CHECK (platform IN ('instagram', 'facebook')),
    actor_user_id   text NOT NULL,
    status          text NOT NULL DEFAULT 'claimed' CHECK (status IN ('claimed', 'posted', 'failed')),
    zernio_post_id  text,
    url             text,
    error           text,
    caption_sha     char(64) NOT NULL,
    created_at      timestamptz NOT NULL DEFAULT now(),
    finished_at     timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_fos_studio_member_publishes_once ON fos_studio_member_publishes (edit_id, platform)
    WHERE status IN ('claimed', 'posted');
CREATE INDEX IF NOT EXISTS idx_fos_studio_member_publishes ON fos_studio_member_publishes (workspace_id, actor_user_id, created_at);
SELECT fos_apply_tenancy('fos_studio_member_publishes');
