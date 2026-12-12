-- ============================================================================
-- CINTEL Sprint 02: Feed Settings Schema
-- Agent ALPHA | Task 2
-- Add per-feed customization settings to rss_sources table
-- ============================================================================

-- Add settings JSONB column to rss_sources for per-feed configuration
-- Settings shape:
--   num_posts: INT (default 25) — max posts to store per scrape
--   include_images: BOOL (default true) — include image content
--   include_videos: BOOL (default true) — include video embeds
--   limit_title_length: INT|null (default null) — truncate titles at N chars
--   limit_description_length: INT|null (default null) — truncate descriptions at N chars
--   scrape_interval: TEXT (default '2h' for RSS, '6h' for Apify) — fetch frequency
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'rss_sources'
      AND column_name = 'settings'
  ) THEN
    ALTER TABLE public.rss_sources ADD COLUMN settings JSONB NOT NULL DEFAULT '{}'::jsonb;
  END IF;
END $$;

-- Add a CHECK constraint ensuring settings is a valid JSON object
-- (not an array or scalar)
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'rss_sources_settings_is_object'
      AND conrelid = 'public.rss_sources'::regclass
  ) THEN
    ALTER TABLE public.rss_sources
      ADD CONSTRAINT rss_sources_settings_is_object
      CHECK (jsonb_typeof(settings) = 'object');
  END IF;
END $$;

-- Create index for feeds that have a custom scrape_interval
-- Used by get_feeds_due_for_scrape() RPC
CREATE INDEX IF NOT EXISTS idx_rss_sources_scrape_interval
  ON public.rss_sources ((settings->>'scrape_interval'))
  WHERE settings->>'scrape_interval' IS NOT NULL;

-- Create index on last_fetched_at for scheduling queries
CREATE INDEX IF NOT EXISTS idx_rss_sources_last_fetched
  ON public.rss_sources (last_fetched_at ASC NULLS FIRST)
  WHERE is_active = true;

-- Validate scrape_interval values when set
-- NULL means "use default" (2h for RSS, 6h for Apify)
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'rss_sources_settings_scrape_interval_valid'
      AND conrelid = 'public.rss_sources'::regclass
  ) THEN
    ALTER TABLE public.rss_sources
      ADD CONSTRAINT rss_sources_settings_scrape_interval_valid
      CHECK (
        settings->>'scrape_interval' IS NULL OR
        settings->>'scrape_interval' IN ('15min', '30min', '1h', '2h', '4h', '6h', '12h', '24h')
      );
  END IF;
END $$;

-- Grant permissions (following CINTEL pattern from 20260216060002)
GRANT ALL ON public.rss_sources TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.rss_sources TO authenticated;
GRANT SELECT ON public.rss_sources TO anon;
