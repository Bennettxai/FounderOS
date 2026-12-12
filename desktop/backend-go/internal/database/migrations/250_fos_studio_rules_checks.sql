-- FounderOS 2.1 W09-38 (spec/v2/workstreams/W09-studio.md §6.1, 250).
-- A check rule keeps its check, how often it fired, where a suggestion would
-- go and which style version a reject-born rule came from. Rule events keep
-- the before and after (still append-only). Notes keep their category, the
-- note they repeat and the rule they made (research 02 §3.6, §3.7).
-- "check" is a reserved word, so the column is always quoted. A check rule
-- made through the API must carry one (the service refuses it otherwise);
-- imported rows without one are reported by the importer.

ALTER TABLE fos_studio_rules ADD COLUMN IF NOT EXISTS "check" jsonb;
ALTER TABLE fos_studio_rules ADD COLUMN IF NOT EXISTS fired_count integer NOT NULL DEFAULT 0 CHECK (fired_count >= 0);
ALTER TABLE fos_studio_rules ADD COLUMN IF NOT EXISTS suggested jsonb;
ALTER TABLE fos_studio_rules ADD COLUMN IF NOT EXISTS origin jsonb;

ALTER TABLE fos_studio_rule_events ADD COLUMN IF NOT EXISTS before jsonb;
ALTER TABLE fos_studio_rule_events ADD COLUMN IF NOT EXISTS after jsonb;

ALTER TABLE fos_studio_notes ADD COLUMN IF NOT EXISTS category text CHECK (category IS NULL OR category IN ('cutting', 'captions', 'sfx', 'music',
    'overlays', 'motion', 'framing', 'colour', 'pacing', 'screen', 'other'));
ALTER TABLE fos_studio_notes ADD COLUMN IF NOT EXISTS same_as uuid;
ALTER TABLE fos_studio_notes ADD COLUMN IF NOT EXISTS rule_id uuid;
