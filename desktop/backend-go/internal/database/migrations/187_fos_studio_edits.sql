-- FounderOS M02 Studio (3 of 9): edits, their shoots, versions, notes, and the
-- append-only handoff log (spec/modules/M02-studio.md §4, 187).

CREATE TABLE IF NOT EXISTS fos_studio_edits (
    id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id      uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    kind              text NOT NULL DEFAULT 'video' CHECK (kind IN ('video', 'style_demo')),
    name              text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
    name_state        text NOT NULL DEFAULT 'provisional' CHECK (name_state IN ('provisional', 'final')),
    format            text NOT NULL CHECK (format IN ('short-form', 'long-form', 'ad-16x9')),
    stage             text NOT NULL DEFAULT 'in_edit' CHECK (stage IN ('in_edit', 'review', 'approved', 'posted')),
    progress          numeric CHECK (progress IS NULL OR progress BETWEEN 0 AND 1),
    stage_changed_at  timestamptz NOT NULL DEFAULT now(),
    idea_id           uuid,
    style_id          uuid,
    due_on            date,
    owner_user_id     text NOT NULL,
    handoff           text NOT NULL DEFAULT 'owner_only' CHECK (handoff IN ('team', 'reviewer', 'owner_only')),
    handoff_user_id   text,
    handoff_at        timestamptz,
    set_aside         boolean NOT NULL DEFAULT false,
    pillar            text CHECK (pillar IS NULL OR length(pillar) <= 80),
    approved_version  integer,
    approved_at       timestamptz,
    approved_by       text,
    created_by        text,
    created_at        timestamptz NOT NULL DEFAULT now(),
    updated_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_fos_studio_edits_ws ON fos_studio_edits (workspace_id, stage, stage_changed_at);
CREATE INDEX IF NOT EXISTS idx_fos_studio_edits_name ON fos_studio_edits USING gin (name gin_trgm_ops);
DROP TRIGGER IF EXISTS fos_studio_edits_touch ON fos_studio_edits;
CREATE TRIGGER fos_studio_edits_touch BEFORE UPDATE ON fos_studio_edits
    FOR EACH ROW EXECUTE FUNCTION fos_touch_updated_at();
SELECT fos_apply_tenancy('fos_studio_edits');

CREATE TABLE IF NOT EXISTS fos_studio_edit_shoots (
    workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    edit_id       uuid NOT NULL REFERENCES fos_studio_edits(id) ON DELETE CASCADE,
    shoot_id      uuid NOT NULL REFERENCES fos_studio_shoots(id) ON DELETE CASCADE,
    position      integer NOT NULL DEFAULT 0,
    PRIMARY KEY (edit_id, shoot_id)
);
CREATE INDEX IF NOT EXISTS idx_fos_studio_edit_shoots ON fos_studio_edit_shoots (workspace_id, shoot_id);
SELECT fos_apply_tenancy('fos_studio_edit_shoots');

CREATE TABLE IF NOT EXISTS fos_studio_versions (
    workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    edit_id       uuid NOT NULL REFERENCES fos_studio_edits(id) ON DELETE CASCADE,
    number        integer NOT NULL CHECK (number >= 1),
    video_key     text NOT NULL,
    poster_key    text,
    preview_key   text,
    duration_s    numeric NOT NULL CHECK (duration_s > 0 AND duration_s <= 86400),
    segments      jsonb CHECK (segments IS NULL OR jsonb_array_length(segments) <= 400),
    job_id        uuid,
    seen_at       timestamptz,
    created_at    timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (edit_id, number)
);
CREATE INDEX IF NOT EXISTS idx_fos_studio_versions_ws ON fos_studio_versions (workspace_id, edit_id, number DESC);
SELECT fos_apply_tenancy('fos_studio_versions');

CREATE TABLE IF NOT EXISTS fos_studio_notes (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id    uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    edit_id         uuid NOT NULL REFERENCES fos_studio_edits(id) ON DELETE CASCADE,
    version         integer NOT NULL CHECK (version >= 1),
    at_ms           integer CHECK (at_ms IS NULL OR at_ms BETWEEN 0 AND 86400000),
    body            text NOT NULL CHECK (length(body) BETWEEN 1 AND 1000),
    status          text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'sent', 'fixing', 'fixed', 'cant_do', 'resolved')),
    reason          text CHECK (reason IS NULL OR length(reason) <= 200),
    job_id          uuid,
    lesson          text CHECK (lesson IS NULL OR length(lesson) <= 300),
    scope           text CHECK (scope IS NULL OR scope IN ('edit', 'style', 'universal')),
    author_kind     text NOT NULL DEFAULT 'user' CHECK (author_kind IN ('user', 'agent')),
    author_user_id  text,
    resolved_by     text,
    resolved_at     timestamptz,
    created_at      timestamptz NOT NULL DEFAULT now(),
    updated_at      timestamptz NOT NULL DEFAULT now(),
    CHECK (status <> 'cant_do' OR length(trim(coalesce(reason, ''))) > 0)
);
CREATE INDEX IF NOT EXISTS idx_fos_studio_notes ON fos_studio_notes (workspace_id, edit_id, at_ms);
DROP TRIGGER IF EXISTS fos_studio_notes_touch ON fos_studio_notes;
CREATE TRIGGER fos_studio_notes_touch BEFORE UPDATE ON fos_studio_notes
    FOR EACH ROW EXECUTE FUNCTION fos_touch_updated_at();
SELECT fos_apply_tenancy('fos_studio_notes');

-- The handoff log is append-only: SELECT and INSERT for fos_app, and a
-- trigger that refuses UPDATE and DELETE for everyone.
CREATE TABLE IF NOT EXISTS fos_studio_handoffs (
    id             bigserial PRIMARY KEY,
    workspace_id   uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    edit_id        uuid,
    shoot_id       uuid,
    action         text NOT NULL CHECK (action IN ('passed', 'kept', 'started', 'sent_for_approval', 'approved',
                       'sent_back', 'taken_over', 'released', 'posted')),
    actor_user_id  text,
    version        integer,
    note           text CHECK (note IS NULL OR length(note) <= 1000),
    created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_fos_studio_handoffs ON fos_studio_handoffs (workspace_id, created_at DESC);

CREATE OR REPLACE FUNCTION fos_studio_append_only() RETURNS trigger
LANGUAGE plpgsql AS $fn$
BEGIN
    RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE = 'insufficient_privilege';
END
$fn$;
DROP TRIGGER IF EXISTS fos_studio_handoffs_append_only ON fos_studio_handoffs;
CREATE TRIGGER fos_studio_handoffs_append_only BEFORE UPDATE OR DELETE ON fos_studio_handoffs
    FOR EACH ROW EXECUTE FUNCTION fos_studio_append_only();
SELECT fos_apply_tenancy('fos_studio_handoffs', true);
