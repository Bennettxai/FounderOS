-- FounderOS 2.1 W07-12 (spec/v2/workstreams/W07-skills.md §9).
-- W07: when each skill first existed and when it was archived, for the
-- "Watch it grow" replay. origin_created_at comes from an import's file
-- times (origin_approx = true); otherwise created_at is used.
ALTER TABLE fos_skills ADD COLUMN IF NOT EXISTS origin_created_at timestamptz;
ALTER TABLE fos_skills ADD COLUMN IF NOT EXISTS origin_approx boolean NOT NULL DEFAULT false;
ALTER TABLE fos_skills ADD COLUMN IF NOT EXISTS archived_at timestamptz;
-- Backfill: archived rows take updated_at, the closest record there is.
UPDATE fos_skills SET archived_at = updated_at WHERE status = 'archived' AND archived_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_fos_skills_appeared
    ON fos_skills (workspace_id, (coalesce(origin_created_at, created_at)));
