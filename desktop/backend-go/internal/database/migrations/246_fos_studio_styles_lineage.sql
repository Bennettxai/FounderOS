-- FounderOS 2.1 W09-34 (spec/v2/workstreams/W09-studio.md §6.1, 246).
-- Style families and lettered variants, the fork source, the trained skill's
-- pipeline branch, promotion and the archive time, so imported GladOS styles
-- keep their lineage (research 02 §3.1). The skills mirror records where it
-- came from: the worker sync or a one-time import (D22).

ALTER TABLE fos_studio_styles ADD COLUMN IF NOT EXISTS family text CHECK (family IS NULL OR length(family) BETWEEN 1 AND 48);
ALTER TABLE fos_studio_styles ADD COLUMN IF NOT EXISTS variant text CHECK (variant IS NULL OR variant ~ '^[A-Z]$');
ALTER TABLE fos_studio_styles ADD COLUMN IF NOT EXISTS forked_from jsonb;
ALTER TABLE fos_studio_styles ADD COLUMN IF NOT EXISTS skill_branch text CHECK (skill_branch IS NULL OR length(skill_branch) <= 120);
ALTER TABLE fos_studio_styles ADD COLUMN IF NOT EXISTS promoted_at timestamptz;
ALTER TABLE fos_studio_styles ADD COLUMN IF NOT EXISTS promote_note text CHECK (promote_note IS NULL OR length(promote_note) <= 300);
ALTER TABLE fos_studio_styles ADD COLUMN IF NOT EXISTS archived_at timestamptz;
CREATE INDEX IF NOT EXISTS idx_fos_studio_styles_family ON fos_studio_styles (workspace_id, family);
-- Archived rows take updated_at, the closest record there is.
UPDATE fos_studio_styles SET archived_at = updated_at WHERE status = 'archived' AND archived_at IS NULL;

ALTER TABLE fos_studio_skills ADD COLUMN IF NOT EXISTS origin text NOT NULL DEFAULT 'worker' CHECK (origin IN ('worker', 'import'));
