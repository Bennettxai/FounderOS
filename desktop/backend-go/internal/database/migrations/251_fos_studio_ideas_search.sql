-- FounderOS 2.1 W09-11 (spec/v2/workstreams/W09-studio.md §6.1, §6.2, 251).
-- Ideas storage (research 02 §5.2): free tags, provenance as data, full-text
-- search that always works, a trigram index on the title, an exact-duplicate
-- fingerprint, merges that keep history, reuse ranking, an archive time and
-- an 8,000-character body.
--
-- search_text and fingerprint are derived here, in one place, so every
-- writer (the routes, Send to Studio, chat tools, the GladOS import) gets
-- the same values: search_text is title, hook, body, notes, tags, pillar and
-- format; fingerprint is sha256 of the normalized title, a newline and the
-- normalized hook, where normalized means lowercase, everything that isn't a
-- letter, a digit or a space removed, and runs of spaces collapsed to one.

CREATE OR REPLACE FUNCTION fos_studio_tags_ok(tags text[]) RETURNS boolean
LANGUAGE sql IMMUTABLE AS $fn$
    SELECT cardinality(tags) <= 20
       AND NOT EXISTS (SELECT 1 FROM unnest(tags) AS t WHERE t IS NULL OR length(t) NOT BETWEEN 1 AND 40 OR t <> lower(t))
$fn$;

CREATE OR REPLACE FUNCTION fos_studio_idea_norm(s text) RETURNS text
LANGUAGE sql IMMUTABLE AS $fn$
    SELECT btrim(regexp_replace(regexp_replace(lower(coalesce(s, '')), '[^[:alnum:][:space:]]+', '', 'g'), '[[:space:]]+', ' ', 'g'))
$fn$;

CREATE OR REPLACE FUNCTION fos_studio_idea_fingerprint(title text, hook text) RETURNS char(64)
LANGUAGE sql IMMUTABLE AS $fn$
    SELECT encode(sha256(convert_to(fos_studio_idea_norm(title) || E'\n' || fos_studio_idea_norm(hook), 'UTF8')), 'hex')
$fn$;

ALTER TABLE fos_studio_ideas ADD COLUMN IF NOT EXISTS tags text[] NOT NULL DEFAULT '{}';
ALTER TABLE fos_studio_ideas DROP CONSTRAINT IF EXISTS fos_studio_ideas_tags_check;
ALTER TABLE fos_studio_ideas ADD CONSTRAINT fos_studio_ideas_tags_check CHECK (fos_studio_tags_ok(tags));
ALTER TABLE fos_studio_ideas ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'manual'
    CHECK (source IN ('manual', 'chat', 'content_lab', 'angle', 'call', 'voice', 'import'));
ALTER TABLE fos_studio_ideas ADD COLUMN IF NOT EXISTS captured_from jsonb;
ALTER TABLE fos_studio_ideas ADD COLUMN IF NOT EXISTS search_text text NOT NULL DEFAULT '';
ALTER TABLE fos_studio_ideas ADD COLUMN IF NOT EXISTS search tsvector
    GENERATED ALWAYS AS (to_tsvector('english', coalesce(search_text, ''))) STORED;
ALTER TABLE fos_studio_ideas ADD COLUMN IF NOT EXISTS fingerprint char(64);
ALTER TABLE fos_studio_ideas ADD COLUMN IF NOT EXISTS merged_into uuid REFERENCES fos_studio_ideas(id) ON DELETE SET NULL;
ALTER TABLE fos_studio_ideas ADD COLUMN IF NOT EXISTS used_count integer NOT NULL DEFAULT 0 CHECK (used_count >= 0);
ALTER TABLE fos_studio_ideas ADD COLUMN IF NOT EXISTS last_used_at timestamptz;
ALTER TABLE fos_studio_ideas ADD COLUMN IF NOT EXISTS archived_at timestamptz;

ALTER TABLE fos_studio_ideas DROP CONSTRAINT IF EXISTS fos_studio_ideas_body_check;
ALTER TABLE fos_studio_ideas ADD CONSTRAINT fos_studio_ideas_body_check CHECK (length(body) <= 8000);

-- Backfill without stamping updated_at.
ALTER TABLE fos_studio_ideas DISABLE TRIGGER fos_studio_ideas_touch;
UPDATE fos_studio_ideas SET
    search_text = concat_ws(' ', title, hook, body, notes, array_to_string(tags, ' '), pillar, format),
    fingerprint = fos_studio_idea_fingerprint(title, hook),
    archived_at = CASE WHEN archived AND archived_at IS NULL THEN updated_at ELSE archived_at END;
ALTER TABLE fos_studio_ideas ENABLE TRIGGER fos_studio_ideas_touch;

CREATE OR REPLACE FUNCTION fos_studio_ideas_derive() RETURNS trigger
LANGUAGE plpgsql AS $fn$
BEGIN
    NEW.search_text := concat_ws(' ', NEW.title, NEW.hook, NEW.body, NEW.notes, array_to_string(NEW.tags, ' '), NEW.pillar, NEW.format);
    NEW.fingerprint := fos_studio_idea_fingerprint(NEW.title, NEW.hook);
    RETURN NEW;
END
$fn$;
DROP TRIGGER IF EXISTS fos_studio_ideas_derive ON fos_studio_ideas;
CREATE TRIGGER fos_studio_ideas_derive BEFORE INSERT OR UPDATE ON fos_studio_ideas
    FOR EACH ROW EXECUTE FUNCTION fos_studio_ideas_derive();

CREATE INDEX IF NOT EXISTS idx_fos_studio_ideas_tags ON fos_studio_ideas USING gin (tags);
CREATE INDEX IF NOT EXISTS idx_fos_studio_ideas_search ON fos_studio_ideas USING gin (search);
CREATE INDEX IF NOT EXISTS idx_fos_studio_ideas_title_trgm ON fos_studio_ideas USING gin (title gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_fos_studio_ideas_fingerprint ON fos_studio_ideas (workspace_id, fingerprint)
    WHERE NOT archived AND merged_into IS NULL;
CREATE INDEX IF NOT EXISTS idx_fos_studio_ideas_used ON fos_studio_ideas (workspace_id, used_count DESC, last_used_at DESC);
