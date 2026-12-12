-- ============================================================================
-- Clear Mock/Test Data
-- Run after signals migration to start fresh with real data
-- ============================================================================

-- Truncate content tables (order matters for FK constraints)
TRUNCATE public.content_analysis CASCADE;
TRUNCATE public.analysis_queue CASCADE;
TRUNCATE public.pipeline_runs CASCADE;
TRUNCATE public.posts CASCADE;

-- Clean mock entries from rss_sources (keep real ones)
DELETE FROM public.rss_sources
WHERE name ILIKE '%test%'
   OR name ILIKE '%mock%'
   OR name ILIKE '%example%'
   OR feed_url ILIKE '%example.com%'
   OR feed_url ILIKE '%localhost%';

-- Clean mock entries from links
DELETE FROM public.links
WHERE url ILIKE '%example.com%'
   OR url ILIKE '%localhost%'
   OR title ILIKE '%test%mock%';

-- Reset scrape_jobs
TRUNCATE public.scrape_jobs CASCADE;

-- Reset transcript_queue if it exists
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'transcript_queue' AND table_schema = 'public') THEN
    EXECUTE 'TRUNCATE public.transcript_queue CASCADE';
  END IF;
END $$;
