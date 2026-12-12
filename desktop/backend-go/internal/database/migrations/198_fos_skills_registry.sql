-- FounderOS M08 Skills tree (1 of 2): the skills registry and its versions
-- (spec/modules/M08-skills.md §4). A skill is a SKILL.md plus optional files
-- and a GROUP file, versioned by content hash; its files sit in storage under
-- the workspace. The slug never changes (a rename is a new skill), so links
-- and run history stay attached to the id. Versions are append-only.

CREATE TABLE IF NOT EXISTS fos_skills (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id    uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    slug            text NOT NULL CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND length(slug) <= 60),
    name            text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 64),
    description     text NOT NULL CHECK (length(btrim(description)) BETWEEN 1 AND 1024),
    domain          text NOT NULL CHECK (length(btrim(domain)) BETWEEN 1 AND 60 AND position('/' IN domain) = 0),
    group_name      text NOT NULL CHECK (length(btrim(group_name)) BETWEEN 1 AND 60 AND position('/' IN group_name) = 0),
    status          text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'live', 'archived')),
    current_sha     char(64) NOT NULL CHECK (current_sha ~ '^[0-9a-f]{64}$'),
    source          text NOT NULL CHECK (source IN ('builder', 'import', 'api')),
    oe_state        text NOT NULL DEFAULT 'pending' CHECK (oe_state IN ('pending', 'indexed', 'failed', 'not_configured')),
    oe_signal_id    text CHECK (oe_signal_id IS NULL OR length(oe_signal_id) <= 200),
    oe_indexed_sha  char(64) CHECK (oe_indexed_sha IS NULL OR oe_indexed_sha ~ '^[0-9a-f]{64}$'),
    oe_error        text CHECK (oe_error IS NULL OR length(oe_error) <= 2000),
    -- The indexing job's retry clock (§6.4: 1, 5 and 30 min, then failed).
    oe_attempts     integer NOT NULL DEFAULT 0 CHECK (oe_attempts >= 0),
    oe_retry_at     timestamptz,
    created_by      text,
    created_at      timestamptz NOT NULL DEFAULT now(),
    updated_at      timestamptz NOT NULL DEFAULT now(),
    UNIQUE (workspace_id, slug),
    CHECK (oe_state <> 'failed' OR oe_error IS NOT NULL),
    CHECK (oe_state <> 'indexed' OR oe_indexed_sha IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_fos_skills_group ON fos_skills (workspace_id, domain, group_name, slug);
CREATE INDEX IF NOT EXISTS idx_fos_skills_status ON fos_skills (workspace_id, status, slug);
CREATE INDEX IF NOT EXISTS idx_fos_skills_index ON fos_skills (workspace_id, oe_retry_at)
    WHERE oe_state IN ('pending', 'failed') AND oe_retry_at IS NOT NULL;
DROP TRIGGER IF EXISTS fos_skills_touch ON fos_skills;
CREATE TRIGGER fos_skills_touch BEFORE UPDATE ON fos_skills
    FOR EACH ROW EXECUTE FUNCTION fos_touch_updated_at();

-- The slug is immutable (§11 Q2).
CREATE OR REPLACE FUNCTION fos_skills_slug_fixed() RETURNS trigger
LANGUAGE plpgsql AS $fn$
BEGIN
    IF NEW.slug IS DISTINCT FROM OLD.slug THEN
        RAISE EXCEPTION 'a skill''s slug can''t change' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END
$fn$;
DROP TRIGGER IF EXISTS fos_skills_slug ON fos_skills;
CREATE TRIGGER fos_skills_slug BEFORE UPDATE OF slug ON fos_skills
    FOR EACH ROW EXECUTE FUNCTION fos_skills_slug_fixed();
SELECT fos_apply_tenancy('fos_skills');

CREATE TABLE IF NOT EXISTS fos_skill_versions (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    skill_id      uuid NOT NULL REFERENCES fos_skills(id) ON DELETE CASCADE,
    sha           char(64) NOT NULL CHECK (sha ~ '^[0-9a-f]{64}$'),
    body          text NOT NULL CHECK (octet_length(body) <= 204800),
    frontmatter   jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(frontmatter) = 'object'),
    files         jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(files) = 'array'),
    created_by    text,
    created_at    timestamptz NOT NULL DEFAULT now(),
    UNIQUE (skill_id, sha)
);
CREATE INDEX IF NOT EXISTS idx_fos_skill_versions_skill ON fos_skill_versions (workspace_id, skill_id, created_at DESC);
SELECT fos_apply_tenancy('fos_skill_versions', true);
