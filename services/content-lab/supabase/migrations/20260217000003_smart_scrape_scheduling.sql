-- ============================================================================
-- CINTEL Sprint 02: Smart Scrape Scheduling
-- Agent ALPHA | Task 5
-- Per-signal scheduling using rss_sources.settings->>'scrape_interval'
-- ============================================================================

-- RPC: Get RSS feeds due for scraping based on per-feed scrape_interval
-- Used by feed-coordinator to replace "scrape everything" approach
CREATE OR REPLACE FUNCTION public.get_feeds_due_for_scrape()
RETURNS SETOF public.rss_sources AS $$
  SELECT *
  FROM public.rss_sources
  WHERE is_active = true
    AND (
      last_fetched_at IS NULL
      OR last_fetched_at + (
        CASE COALESCE(settings->>'scrape_interval', '2h')
          WHEN '15min' THEN INTERVAL '15 minutes'
          WHEN '30min' THEN INTERVAL '30 minutes'
          WHEN '1h'   THEN INTERVAL '1 hour'
          WHEN '2h'   THEN INTERVAL '2 hours'
          WHEN '4h'   THEN INTERVAL '4 hours'
          WHEN '6h'   THEN INTERVAL '6 hours'
          WHEN '12h'  THEN INTERVAL '12 hours'
          WHEN '24h'  THEN INTERVAL '24 hours'
          ELSE INTERVAL '2 hours'
        END
      ) < now()
    )
  ORDER BY last_fetched_at ASC NULLS FIRST;
$$ LANGUAGE sql SECURITY DEFINER;

-- Grant execute to service role and authenticated (admin dashboard access)
GRANT EXECUTE ON FUNCTION public.get_feeds_due_for_scrape() TO service_role;
GRANT EXECUTE ON FUNCTION public.get_feeds_due_for_scrape() TO authenticated;

-- Update pipeline_runs constraint to include 'feed_coordinator'
-- Drop and recreate unconditionally (idempotent — DROP IF EXISTS + re-ADD)
ALTER TABLE public.pipeline_runs
  DROP CONSTRAINT IF EXISTS pipeline_runs_pipeline_type_check;

ALTER TABLE public.pipeline_runs
  ADD CONSTRAINT pipeline_runs_pipeline_type_check
  CHECK (pipeline_type IN (
    'rss_collection', 'apify_collection', 'youtube_collection',
    'analysis_batch', 'intelligence_report', 'daily_report',
    'data_source_sync', 'content_drop', 'transcript_fetch',
    'feed_coordinator'
  ));
