-- ============================================
-- FULL DATA WIPE - Fresh Start
-- ============================================
-- Truncates all data tables in correct FK order
-- Preserves schema, indexes, RLS policies, and enums
-- CASCADE handles foreign key constraints

BEGIN;

-- Junction tables first (no dependents)
TRUNCATE TABLE signal_niches CASCADE;
TRUNCATE TABLE bundle_feeds CASCADE;

-- Content tables
TRUNCATE TABLE post_comments CASCADE;
TRUNCATE TABLE content_analysis CASCADE;
TRUNCATE TABLE posts CASCADE;
TRUNCATE TABLE captured_posts CASCADE;
TRUNCATE TABLE scrape_jobs CASCADE;
TRUNCATE TABLE links CASCADE;

-- Entity tables
TRUNCATE TABLE signal_feeds CASCADE;
TRUNCATE TABLE creators CASCADE;
TRUNCATE TABLE signals CASCADE;
TRUNCATE TABLE bundles CASCADE;
TRUNCATE TABLE niches CASCADE;

-- Reports / analytics
TRUNCATE TABLE viral_playbooks CASCADE;
TRUNCATE TABLE daily_reports CASCADE;
TRUNCATE TABLE metrics_snapshots CASCADE;

COMMIT;
