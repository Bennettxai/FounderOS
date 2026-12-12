-- FounderOS 2.1 W09-35 (spec/v2/workstreams/W09-studio.md §6.1, 247).
-- Each style version keeps its own card media, the skill version it was
-- trained with, and when it was rejected or approved (research 02 §3.2).

ALTER TABLE fos_studio_style_versions ADD COLUMN IF NOT EXISTS poster_key text;
ALTER TABLE fos_studio_style_versions ADD COLUMN IF NOT EXISTS loop_key text;
ALTER TABLE fos_studio_style_versions ADD COLUMN IF NOT EXISTS picker_key text;
ALTER TABLE fos_studio_style_versions ADD COLUMN IF NOT EXISTS skill_version char(12) CHECK (skill_version IS NULL OR skill_version ~ '^[0-9a-f]{12}$');
ALTER TABLE fos_studio_style_versions ADD COLUMN IF NOT EXISTS rejected_at timestamptz;
ALTER TABLE fos_studio_style_versions ADD COLUMN IF NOT EXISTS approved_at timestamptz;
