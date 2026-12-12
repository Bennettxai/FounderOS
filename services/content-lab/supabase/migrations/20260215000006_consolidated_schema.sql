-- ============================================================================
-- CINTEL Consolidated Schema Migration
-- Safe to run on existing Lovable/Supabase DB
-- Creates ONLY missing tables, adds missing columns, creates triggers
-- Does NOT drop or destroy any existing data
-- ============================================================================

-- 0. Ensure set_updated_at() exists (dependency for all triggers)
CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- ============================================================================
-- 1. SIGNALS TABLE (top-level entity for tracking)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.signals (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  slug TEXT UNIQUE,
  description TEXT,
  logo_url TEXT,
  website_url TEXT,
  is_active BOOLEAN NOT NULL DEFAULT true,
  added_by UUID,
  notes TEXT,
  metadata JSONB DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_indexes WHERE indexname = 'idx_signals_slug') THEN
    CREATE INDEX idx_signals_slug ON public.signals (slug);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_indexes WHERE indexname = 'idx_signals_is_active') THEN
    CREATE INDEX idx_signals_is_active ON public.signals (is_active) WHERE is_active = true;
  END IF;
END $$;

ALTER TABLE public.signals ENABLE ROW LEVEL SECURITY;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'signals' AND policyname = 'Allow public read access to signals') THEN
    CREATE POLICY "Allow public read access to signals" ON public.signals FOR SELECT USING (true);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'signals' AND policyname = 'Allow anon insert to signals') THEN
    CREATE POLICY "Allow anon insert to signals" ON public.signals FOR INSERT WITH CHECK (true);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'signals' AND policyname = 'Allow anon update to signals') THEN
    CREATE POLICY "Allow anon update to signals" ON public.signals FOR UPDATE USING (true) WITH CHECK (true);
  END IF;
END $$;

DROP TRIGGER IF EXISTS set_signals_updated_at ON public.signals;
CREATE TRIGGER set_signals_updated_at
  BEFORE UPDATE ON public.signals
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ============================================================================
-- 2. SIGNAL_FEEDS — add missing columns if table exists
-- ============================================================================
DO $$ BEGIN
  -- Add signal_id FK to signals if not already present
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'signal_feeds' AND table_schema = 'public') THEN
    -- Add profile_url if missing
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'signal_feeds' AND column_name = 'profile_url') THEN
      ALTER TABLE public.signal_feeds ADD COLUMN profile_url TEXT NOT NULL DEFAULT '';
    END IF;
    -- Add scrape_interval if missing
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'signal_feeds' AND column_name = 'scrape_interval') THEN
      ALTER TABLE public.signal_feeds ADD COLUMN scrape_interval TEXT NOT NULL DEFAULT '2h';
    END IF;
    -- Add last_scraped_at if missing
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'signal_feeds' AND column_name = 'last_scraped_at') THEN
      ALTER TABLE public.signal_feeds ADD COLUMN last_scraped_at TIMESTAMPTZ;
    END IF;
    -- Add feed_url if missing
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'signal_feeds' AND column_name = 'feed_url') THEN
      ALTER TABLE public.signal_feeds ADD COLUMN feed_url TEXT;
    END IF;
    -- Add feed_type if missing
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'signal_feeds' AND column_name = 'feed_type') THEN
      ALTER TABLE public.signal_feeds ADD COLUMN feed_type TEXT DEFAULT 'apify';
    END IF;
    -- Add settings if missing
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'signal_feeds' AND column_name = 'settings') THEN
      ALTER TABLE public.signal_feeds ADD COLUMN settings JSONB DEFAULT '{}'::jsonb;
    END IF;
    -- Add scrape_frequency_hours if missing
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'signal_feeds' AND column_name = 'scrape_frequency_hours') THEN
      ALTER TABLE public.signal_feeds ADD COLUMN scrape_frequency_hours INT DEFAULT 6;
    END IF;
  END IF;
END $$;

-- ============================================================================
-- 3. POSTS — add signal_feed_id if missing
-- ============================================================================
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'posts' AND column_name = 'signal_feed_id') THEN
    ALTER TABLE public.posts ADD COLUMN signal_feed_id UUID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'posts' AND column_name = 'content_hash') THEN
    ALTER TABLE public.posts ADD COLUMN content_hash TEXT;
  END IF;
END $$;

-- ============================================================================
-- 4. PIPELINE_RUNS TABLE
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.pipeline_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  pipeline_type TEXT NOT NULL
    CHECK (pipeline_type IN (
      'rss_collection', 'apify_collection', 'youtube_collection',
      'analysis_batch', 'intelligence_report', 'daily_report',
      'data_source_sync', 'content_drop', 'transcript_fetch'
    )),
  trigger_type TEXT NOT NULL DEFAULT 'cron'
    CHECK (trigger_type IN ('cron', 'db_trigger', 'manual', 'threshold')),
  status TEXT NOT NULL DEFAULT 'running'
    CHECK (status IN ('running', 'completed', 'failed', 'partial', 'skipped')),
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at TIMESTAMPTZ,
  items_processed INT DEFAULT 0,
  items_failed INT DEFAULT 0,
  items_skipped INT DEFAULT 0,
  duration_ms INT,
  error_message TEXT,
  error_details JSONB,
  metadata JSONB DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_indexes WHERE indexname = 'idx_pipeline_runs_type_status') THEN
    CREATE INDEX idx_pipeline_runs_type_status ON public.pipeline_runs (pipeline_type, status);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_indexes WHERE indexname = 'idx_pipeline_runs_latest') THEN
    CREATE INDEX idx_pipeline_runs_latest ON public.pipeline_runs (pipeline_type, started_at DESC);
  END IF;
END $$;

ALTER TABLE public.pipeline_runs ENABLE ROW LEVEL SECURITY;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'pipeline_runs' AND policyname = 'Allow public read access to pipeline_runs') THEN
    CREATE POLICY "Allow public read access to pipeline_runs" ON public.pipeline_runs FOR SELECT USING (true);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'pipeline_runs' AND policyname = 'Allow anon insert to pipeline_runs') THEN
    CREATE POLICY "Allow anon insert to pipeline_runs" ON public.pipeline_runs FOR INSERT WITH CHECK (true);
  END IF;
END $$;

DROP TRIGGER IF EXISTS set_pipeline_runs_updated_at ON public.pipeline_runs;
CREATE TRIGGER set_pipeline_runs_updated_at
  BEFORE UPDATE ON public.pipeline_runs
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ============================================================================
-- 5. ANALYSIS_QUEUE TABLE
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.analysis_queue (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  post_id UUID NOT NULL REFERENCES public.posts(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'processing', 'completed', 'failed', 'skipped')),
  priority INT NOT NULL DEFAULT 0,
  attempts INT NOT NULL DEFAULT 0,
  max_attempts INT NOT NULL DEFAULT 3,
  last_error TEXT,
  queued_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  processing_started_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_indexes WHERE indexname = 'idx_analysis_queue_pending') THEN
    CREATE INDEX idx_analysis_queue_pending ON public.analysis_queue (priority DESC, queued_at ASC) WHERE status = 'pending';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_indexes WHERE indexname = 'idx_analysis_queue_processing') THEN
    CREATE INDEX idx_analysis_queue_processing ON public.analysis_queue (processing_started_at) WHERE status = 'processing';
  END IF;
END $$;

ALTER TABLE public.analysis_queue ENABLE ROW LEVEL SECURITY;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'analysis_queue' AND policyname = 'Allow public read access to analysis_queue') THEN
    CREATE POLICY "Allow public read access to analysis_queue" ON public.analysis_queue FOR SELECT USING (true);
  END IF;
END $$;

DROP TRIGGER IF EXISTS set_analysis_queue_updated_at ON public.analysis_queue;
CREATE TRIGGER set_analysis_queue_updated_at
  BEFORE UPDATE ON public.analysis_queue
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ============================================================================
-- 6. TRANSCRIPT_QUEUE TABLE
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.transcript_queue (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  post_id UUID NOT NULL REFERENCES public.posts(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'processing', 'completed', 'failed', 'skipped')),
  attempts INT NOT NULL DEFAULT 0,
  max_attempts INT NOT NULL DEFAULT 3,
  last_error TEXT,
  queued_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  processing_started_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_indexes WHERE indexname = 'idx_transcript_queue_pending') THEN
    CREATE INDEX idx_transcript_queue_pending ON public.transcript_queue (queued_at ASC) WHERE status = 'pending';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_indexes WHERE indexname = 'idx_transcript_queue_processing') THEN
    CREATE INDEX idx_transcript_queue_processing ON public.transcript_queue (processing_started_at) WHERE status = 'processing';
  END IF;
END $$;

ALTER TABLE public.transcript_queue ENABLE ROW LEVEL SECURITY;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'transcript_queue' AND policyname = 'Allow public read access to transcript_queue') THEN
    CREATE POLICY "Allow public read access to transcript_queue" ON public.transcript_queue FOR SELECT USING (true);
  END IF;
END $$;

DROP TRIGGER IF EXISTS set_transcript_queue_updated_at ON public.transcript_queue;
CREATE TRIGGER set_transcript_queue_updated_at
  BEFORE UPDATE ON public.transcript_queue
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ============================================================================
-- 7. BUNDLES TABLE (group feeds for combined viewing)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.bundles (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL UNIQUE,
  slug TEXT NOT NULL UNIQUE,
  description TEXT,
  icon_emoji TEXT,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.bundles ENABLE ROW LEVEL SECURITY;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'bundles' AND policyname = 'Allow public read access to bundles') THEN
    CREATE POLICY "Allow public read access to bundles" ON public.bundles FOR SELECT USING (true);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'bundles' AND policyname = 'Allow anon insert to bundles') THEN
    CREATE POLICY "Allow anon insert to bundles" ON public.bundles FOR INSERT WITH CHECK (true);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'bundles' AND policyname = 'Allow anon update to bundles') THEN
    CREATE POLICY "Allow anon update to bundles" ON public.bundles FOR UPDATE USING (true) WITH CHECK (true);
  END IF;
END $$;

DROP TRIGGER IF EXISTS set_bundles_updated_at ON public.bundles;
CREATE TRIGGER set_bundles_updated_at
  BEFORE UPDATE ON public.bundles
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ============================================================================
-- 8. BUNDLE_FEEDS JUNCTION TABLE
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.bundle_feeds (
  bundle_id UUID NOT NULL REFERENCES public.bundles(id) ON DELETE CASCADE,
  signal_feed_id UUID NOT NULL REFERENCES public.signal_feeds(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(bundle_id, signal_feed_id)
);

ALTER TABLE public.bundle_feeds ENABLE ROW LEVEL SECURITY;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'bundle_feeds' AND policyname = 'Allow public read access to bundle_feeds') THEN
    CREATE POLICY "Allow public read access to bundle_feeds" ON public.bundle_feeds FOR SELECT USING (true);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'bundle_feeds' AND policyname = 'Allow anon insert to bundle_feeds') THEN
    CREATE POLICY "Allow anon insert to bundle_feeds" ON public.bundle_feeds FOR INSERT WITH CHECK (true);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'bundle_feeds' AND policyname = 'Allow anon delete to bundle_feeds') THEN
    CREATE POLICY "Allow anon delete to bundle_feeds" ON public.bundle_feeds FOR DELETE USING (true);
  END IF;
END $$;

-- ============================================================================
-- 9. SIGNAL_NICHES — ensure FK references signals (not creators)
-- ============================================================================
-- signal_niches already exists but may reference creators.id instead of signals.id
-- Since both tables share UUIDs (sync trigger), the FK will work either way
-- Just ensure the table has proper RLS
ALTER TABLE public.signal_niches ENABLE ROW LEVEL SECURITY;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'signal_niches' AND policyname = 'Allow public read access to signal_niches') THEN
    CREATE POLICY "Allow public read access to signal_niches" ON public.signal_niches FOR SELECT USING (true);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'signal_niches' AND policyname = 'Allow anon insert to signal_niches') THEN
    CREATE POLICY "Allow anon insert to signal_niches" ON public.signal_niches FOR INSERT WITH CHECK (true);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'signal_niches' AND policyname = 'Allow anon delete to signal_niches') THEN
    CREATE POLICY "Allow anon delete to signal_niches" ON public.signal_niches FOR DELETE USING (true);
  END IF;
END $$;

-- ============================================================================
-- 10. CREATOR → SIGNAL SYNC TRIGGER
-- ============================================================================
CREATE OR REPLACE FUNCTION public.fn_sync_creator_to_signal()
RETURNS TRIGGER AS $$
BEGIN
  INSERT INTO public.signals (id, name, slug, logo_url, is_active, added_by, notes, metadata, created_at, updated_at)
  VALUES (
    NEW.id,
    NEW.name,
    lower(regexp_replace(NEW.handle, '[^a-zA-Z0-9-]', '', 'g')) || '-' || NEW.platform::TEXT,
    NEW.avatar_url,
    COALESCE(NEW.is_active, true),
    NEW.added_by,
    NEW.notes,
    jsonb_build_object('tags', COALESCE(NEW.tags, '[]'::jsonb), 'category', NEW.category),
    NEW.created_at,
    NEW.updated_at
  )
  ON CONFLICT (id) DO UPDATE SET
    name = EXCLUDED.name,
    logo_url = EXCLUDED.logo_url,
    is_active = EXCLUDED.is_active,
    notes = EXCLUDED.notes,
    metadata = EXCLUDED.metadata,
    updated_at = EXCLUDED.updated_at;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_sync_creator_to_signal ON public.creators;
CREATE TRIGGER trg_sync_creator_to_signal
  AFTER INSERT OR UPDATE ON public.creators
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_sync_creator_to_signal();

-- Backfill existing creators → signals
INSERT INTO public.signals (id, name, slug, logo_url, is_active, added_by, notes, metadata, created_at, updated_at)
SELECT
  c.id, c.name,
  lower(regexp_replace(c.handle, '[^a-zA-Z0-9-]', '', 'g')) || '-' || c.platform::TEXT,
  c.avatar_url, COALESCE(c.is_active, true), c.added_by, c.notes,
  jsonb_build_object('tags', COALESCE(c.tags, '[]'::jsonb), 'category', c.category),
  c.created_at, c.updated_at
FROM public.creators c
WHERE NOT EXISTS (SELECT 1 FROM public.signals s WHERE s.id = c.id)
ON CONFLICT (id) DO NOTHING;

-- ============================================================================
-- 11. CONTENT HASH TRIGGER
-- ============================================================================
CREATE OR REPLACE FUNCTION public.fn_compute_content_hash()
RETURNS TRIGGER AS $$
BEGIN
  NEW.content_hash := md5(COALESCE(NEW.caption, '') || '|' || COALESCE(NEW.transcript, ''));
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_posts_content_hash ON public.posts;
CREATE TRIGGER trg_posts_content_hash
  BEFORE INSERT OR UPDATE OF caption, transcript ON public.posts
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_compute_content_hash();

-- ============================================================================
-- 12. AUTO-QUEUE POSTS FOR ANALYSIS
-- ============================================================================
CREATE OR REPLACE FUNCTION public.fn_queue_post_for_analysis()
RETURNS TRIGGER AS $$
BEGIN
  IF (
    (NEW.caption IS NOT NULL AND length(NEW.caption) > 10) OR
    (NEW.transcript IS NOT NULL AND length(NEW.transcript) > 10)
  ) THEN
    IF TG_OP = 'UPDATE' THEN
      IF EXISTS (
        SELECT 1 FROM public.content_analysis ca WHERE ca.post_id = NEW.id
      ) AND OLD.content_hash IS NOT DISTINCT FROM NEW.content_hash THEN
        RETURN NEW;
      END IF;
    END IF;
    INSERT INTO public.analysis_queue (post_id, priority)
    VALUES (NEW.id, COALESCE(NEW.viral_score, 0))
    ON CONFLICT DO NOTHING;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

DROP TRIGGER IF EXISTS trg_posts_queue_analysis_insert ON public.posts;
CREATE TRIGGER trg_posts_queue_analysis_insert
  AFTER INSERT ON public.posts
  FOR EACH ROW EXECUTE FUNCTION public.fn_queue_post_for_analysis();

DROP TRIGGER IF EXISTS trg_posts_queue_analysis_update ON public.posts;
CREATE TRIGGER trg_posts_queue_analysis_update
  AFTER UPDATE OF caption, transcript ON public.posts
  FOR EACH ROW
  WHEN (OLD.caption IS DISTINCT FROM NEW.caption OR OLD.transcript IS DISTINCT FROM NEW.transcript)
  EXECUTE FUNCTION public.fn_queue_post_for_analysis();

-- ============================================================================
-- 13. AUTO-QUEUE VIDEO POSTS FOR TRANSCRIPT
-- ============================================================================
CREATE OR REPLACE FUNCTION public.fn_queue_video_for_transcript()
RETURNS TRIGGER AS $$
BEGIN
  IF (
    NEW.platform IN ('youtube', 'tiktok') OR
    (NEW.post_url IS NOT NULL AND (
      NEW.post_url ILIKE '%youtube.com%' OR
      NEW.post_url ILIKE '%youtu.be%' OR
      NEW.post_url ILIKE '%tiktok.com%' OR
      NEW.post_url ILIKE '%instagram.com/reel%'
    ))
  ) AND (
    NEW.transcript IS NULL OR length(NEW.transcript) < 10
  ) THEN
    INSERT INTO public.transcript_queue (post_id)
    VALUES (NEW.id)
    ON CONFLICT DO NOTHING;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

DROP TRIGGER IF EXISTS trg_posts_queue_transcript ON public.posts;
CREATE TRIGGER trg_posts_queue_transcript
  AFTER INSERT ON public.posts
  FOR EACH ROW EXECUTE FUNCTION public.fn_queue_video_for_transcript();

-- ============================================================================
-- 14. RPC: ATOMIC QUEUE CLAIM
-- ============================================================================
CREATE OR REPLACE FUNCTION public.claim_analysis_queue_items(p_batch_size INT DEFAULT 5)
RETURNS SETOF public.analysis_queue AS $$
BEGIN
  RETURN QUERY
  UPDATE public.analysis_queue
  SET status = 'processing', processing_started_at = now(), attempts = attempts + 1
  WHERE id IN (
    SELECT id FROM public.analysis_queue
    WHERE status = 'pending' AND attempts < max_attempts AND queued_at <= now()
    ORDER BY priority DESC, queued_at ASC
    LIMIT p_batch_size
    FOR UPDATE SKIP LOCKED
  )
  RETURNING *;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

CREATE OR REPLACE FUNCTION public.claim_transcript_queue_items(p_batch_size INT DEFAULT 5)
RETURNS SETOF public.transcript_queue AS $$
BEGIN
  RETURN QUERY
  UPDATE public.transcript_queue
  SET status = 'processing', processing_started_at = now(), attempts = attempts + 1
  WHERE id IN (
    SELECT id FROM public.transcript_queue
    WHERE status = 'pending' AND attempts < max_attempts AND queued_at <= now()
    ORDER BY queued_at ASC
    LIMIT p_batch_size
    FOR UPDATE SKIP LOCKED
  )
  RETURNING *;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

-- ============================================================================
-- 15. RPC: GET SIGNALS DUE FOR SCRAPE
-- ============================================================================
CREATE OR REPLACE FUNCTION public.get_signals_due_for_scrape(p_mode TEXT DEFAULT 'all')
RETURNS TABLE (
  signal_id UUID,
  feed_id UUID,
  platform TEXT,
  feed_url TEXT,
  scrape_interval TEXT,
  last_scraped_at TIMESTAMPTZ
) AS $$
BEGIN
  RETURN QUERY
  SELECT
    sf.signal_id,
    sf.id AS feed_id,
    sf.platform::TEXT,
    sf.feed_url,
    sf.scrape_interval,
    sf.last_scraped_at
  FROM public.signal_feeds sf
  JOIN public.signals s ON s.id = sf.signal_id
  WHERE s.is_active = true
    AND sf.is_active = true
    AND (
      sf.last_scraped_at IS NULL
      OR sf.last_scraped_at + (
        CASE sf.scrape_interval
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
    AND (p_mode = 'all' OR sf.platform::TEXT = p_mode)
  ORDER BY sf.last_scraped_at ASC NULLS FIRST;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

-- ============================================================================
-- 16. RPC: PIPELINE HEALTH METRICS
-- ============================================================================
CREATE OR REPLACE FUNCTION public.get_pipeline_health()
RETURNS JSONB AS $$
DECLARE
  result JSONB;
  posts_24h INT;
  analyzed_24h INT;
  queue_depth INT;
  oldest_queue_item TIMESTAMPTZ;
  transcript_depth INT;
  failed_24h INT;
  avg_latency_ms NUMERIC;
BEGIN
  SELECT count(*) INTO posts_24h FROM public.posts WHERE created_at > now() - INTERVAL '24 hours';
  SELECT count(*) INTO analyzed_24h FROM public.content_analysis WHERE created_at > now() - INTERVAL '24 hours';
  SELECT count(*), min(queued_at) INTO queue_depth, oldest_queue_item FROM public.analysis_queue WHERE status IN ('pending', 'processing');
  SELECT count(*) INTO transcript_depth FROM public.transcript_queue WHERE status IN ('pending', 'processing');
  SELECT count(*) INTO failed_24h FROM public.pipeline_runs WHERE status = 'failed' AND started_at > now() - INTERVAL '24 hours';
  SELECT avg(duration_ms) INTO avg_latency_ms FROM public.pipeline_runs WHERE pipeline_type = 'analysis_batch' AND status IN ('completed', 'partial') AND started_at > now() - INTERVAL '24 hours' AND duration_ms IS NOT NULL;

  result := jsonb_build_object(
    'posts_scraped_24h', COALESCE(posts_24h, 0),
    'posts_analyzed_24h', COALESCE(analyzed_24h, 0),
    'analysis_queue_depth', COALESCE(queue_depth, 0),
    'oldest_queue_item', oldest_queue_item,
    'transcript_queue_depth', COALESCE(transcript_depth, 0),
    'failed_jobs_24h', COALESCE(failed_24h, 0),
    'avg_analysis_latency_ms', COALESCE(avg_latency_ms, 0),
    'checked_at', now()
  );
  RETURN result;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

-- ============================================================================
-- 17. SEED NICHES (if empty)
-- ============================================================================
-- Ensure niches has needed columns
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'niches' AND column_name = 'icon_emoji') THEN
    ALTER TABLE public.niches ADD COLUMN icon_emoji TEXT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'niches' AND column_name = 'color') THEN
    ALTER TABLE public.niches ADD COLUMN color TEXT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'niches' AND column_name = 'slug') THEN
    ALTER TABLE public.niches ADD COLUMN slug TEXT UNIQUE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'niches' AND column_name = 'description') THEN
    ALTER TABLE public.niches ADD COLUMN description TEXT;
  END IF;
END $$;

-- Ensure unique constraint on name for ON CONFLICT
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'niches_name_key' AND conrelid = 'public.niches'::regclass
  ) THEN
    ALTER TABLE public.niches ADD CONSTRAINT niches_name_key UNIQUE (name);
  END IF;
END $$;

INSERT INTO public.niches (name, slug, description, color, icon_emoji) VALUES
  ('AI Agents', 'ai-agents', 'AI agent builders, frameworks, and autonomous systems', '#8B5CF6', NULL),
  ('AI Influencers', 'ai-influencers', 'AI thought leaders, educators, and content creators', '#06B6D4', NULL),
  ('Social Media Marketing', 'social-media-marketing', 'SMM strategies, growth hacking, and audience building', '#F59E0B', NULL),
  ('SaaS Builders', 'saas-builders', 'SaaS founders, indie hackers, and product builders', '#10B981', NULL),
  ('Content Creation', 'content-creation', 'Content strategy, production, and distribution', '#EC4899', NULL),
  ('Tech News', 'tech-news', 'Technology news, trends, and analysis', '#3B82F6', NULL),
  ('Finance', 'finance', 'Financial markets, investing, and fintech', '#14B8A6', NULL),
  ('Lifestyle', 'lifestyle', 'Lifestyle, wellness, and personal development', '#F97316', NULL),
  ('Education', 'education', 'Online education, courses, and learning platforms', '#A855F7', NULL),
  ('Entertainment', 'entertainment', 'Entertainment, media, and pop culture', '#EF4444', NULL),
  ('AI Research', 'ai-research', 'Academic AI research, papers, and breakthroughs', '#6366F1', NULL),
  ('Tech VCs', 'tech-vcs', 'Venture capital, startup funding, and investor insights', '#0EA5E9', NULL),
  ('AI Tools', 'ai-tools', 'AI products, SaaS tools, and developer platforms', '#D946EF', NULL),
  ('Tech Journalism', 'tech-journalism', 'Technology reporting, analysis, and commentary', '#64748B', NULL)
ON CONFLICT (name) DO NOTHING;

-- ============================================================================
-- 18. USER_PROFILES TABLE (needed by workspace system)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.user_profiles (
  id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'creator_lead'
    CHECK (role IN ('architect', 'creator_lead', 'admin')),
  focus_niches TEXT[] DEFAULT '{}',
  avatar_url TEXT,
  preferences JSONB DEFAULT '{
    "default_view": "home",
    "notifications": {
      "new_posts": true,
      "analysis_complete": true,
      "content_drops": true,
      "scrape_failures": true
    },
    "theme": "dark"
  }'::jsonb,
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now()
);

ALTER TABLE public.user_profiles ENABLE ROW LEVEL SECURITY;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'Users can read all profiles' AND tablename = 'user_profiles') THEN
    CREATE POLICY "Users can read all profiles" ON public.user_profiles FOR SELECT TO authenticated USING (true);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'Users can update own profile' AND tablename = 'user_profiles') THEN
    CREATE POLICY "Users can update own profile" ON public.user_profiles FOR UPDATE TO authenticated USING (id = auth.uid()) WITH CHECK (id = auth.uid());
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'Users can insert own profile' AND tablename = 'user_profiles') THEN
    CREATE POLICY "Users can insert own profile" ON public.user_profiles FOR INSERT TO authenticated WITH CHECK (id = auth.uid());
  END IF;
END $$;

-- Auto-create profile on auth.users insert
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  INSERT INTO public.user_profiles (id, name, role)
  VALUES (NEW.id, COALESCE(NEW.raw_user_meta_data->>'name', NEW.email), 'creator_lead')
  ON CONFLICT (id) DO NOTHING;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

-- ============================================================================
-- 19. ENABLE REALTIME PUBLICATIONS
-- ============================================================================
DO $$ BEGIN
  -- Enable realtime for key tables
  BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE public.posts; EXCEPTION WHEN duplicate_object THEN NULL; END;
  BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE public.creators; EXCEPTION WHEN duplicate_object THEN NULL; END;
  BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE public.signals; EXCEPTION WHEN duplicate_object THEN NULL; END;
  BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE public.signal_feeds; EXCEPTION WHEN duplicate_object THEN NULL; END;
  BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE public.pipeline_runs; EXCEPTION WHEN duplicate_object THEN NULL; END;
  BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE public.analysis_queue; EXCEPTION WHEN duplicate_object THEN NULL; END;
  BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE public.transcript_queue; EXCEPTION WHEN duplicate_object THEN NULL; END;
  BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE public.content_analysis; EXCEPTION WHEN duplicate_object THEN NULL; END;
END $$;

-- ============================================================================
-- 19. EXTEND platform_type ENUM FOR SEED DATA
-- Must be in separate transaction from INSERT usage (PostgreSQL requirement)
-- ============================================================================
DO $$ BEGIN
  ALTER TYPE public.platform_type ADD VALUE IF NOT EXISTS 'blog';
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TYPE public.platform_type ADD VALUE IF NOT EXISTS 'reddit';
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TYPE public.platform_type ADD VALUE IF NOT EXISTS 'substack';
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TYPE public.platform_type ADD VALUE IF NOT EXISTS 'bluesky';
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TYPE public.platform_type ADD VALUE IF NOT EXISTS 'threads';
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TYPE public.platform_type ADD VALUE IF NOT EXISTS 'podcast';
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TYPE public.platform_type ADD VALUE IF NOT EXISTS 'github';
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TYPE public.platform_type ADD VALUE IF NOT EXISTS 'facebook';
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- ============================================================================
-- DONE! All missing schema created safely.
-- ============================================================================
