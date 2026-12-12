-- ============================================================================
-- CINTEL Signals & Feeds System
-- Replaces creators with a unified signal→feed model
-- Supports multi-platform tracking per entity
-- ============================================================================

-- ===========================================
-- 1. signals table (replaces creators as top-level entity)
-- ===========================================
CREATE TABLE IF NOT EXISTS public.signals (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  slug TEXT UNIQUE,
  description TEXT,
  logo_url TEXT,
  website_url TEXT,
  is_active BOOLEAN NOT NULL DEFAULT true,
  added_by UUID REFERENCES auth.users(id),
  notes TEXT,
  metadata JSONB DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_signals_slug ON public.signals (slug);
CREATE INDEX idx_signals_is_active ON public.signals (is_active) WHERE is_active = true;
CREATE INDEX idx_signals_added_by ON public.signals (added_by);

ALTER TABLE public.signals ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Allow public read access to signals"
  ON public.signals FOR SELECT
  USING (true);

CREATE POLICY "Allow authenticated insert to signals"
  ON public.signals FOR INSERT
  TO authenticated
  WITH CHECK (true);

CREATE POLICY "Allow authenticated update to signals"
  ON public.signals FOR UPDATE
  TO authenticated
  USING (true)
  WITH CHECK (true);

CREATE TRIGGER set_signals_updated_at
  BEFORE UPDATE ON public.signals
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- ===========================================
-- 2. signal_feeds table (one signal can have many platform feeds)
-- ===========================================
CREATE TABLE IF NOT EXISTS public.signal_feeds (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  signal_id UUID NOT NULL REFERENCES public.signals(id) ON DELETE CASCADE,
  platform public.platform_type NOT NULL,
  handle TEXT NOT NULL,
  profile_url TEXT NOT NULL,
  avatar_url TEXT,
  bio TEXT,
  follower_count INT,
  following_count INT,
  total_posts INT,
  location_country TEXT,
  location_city TEXT,
  latitude NUMERIC,
  longitude NUMERIC,
  feed_url TEXT,
  feed_type TEXT DEFAULT 'apify',
  settings JSONB DEFAULT '{}'::jsonb,
  is_active BOOLEAN NOT NULL DEFAULT true,
  last_scraped_at TIMESTAMPTZ,
  scrape_frequency_hours INT DEFAULT 6,
  scrape_interval TEXT NOT NULL DEFAULT '2h'
    CHECK (scrape_interval IN ('15min', '30min', '1h', '2h', '4h', '6h', '12h', '24h')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(signal_id, platform),
  UNIQUE(handle, platform)
);

CREATE INDEX idx_signal_feeds_signal_id ON public.signal_feeds (signal_id);
CREATE INDEX idx_signal_feeds_platform ON public.signal_feeds (platform);
CREATE INDEX idx_signal_feeds_handle_platform ON public.signal_feeds (handle, platform);
CREATE INDEX idx_signal_feeds_is_active ON public.signal_feeds (is_active) WHERE is_active = true;
CREATE INDEX idx_signal_feeds_feed_url ON public.signal_feeds (feed_url) WHERE feed_url IS NOT NULL;

ALTER TABLE public.signal_feeds ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Allow public read access to signal_feeds"
  ON public.signal_feeds FOR SELECT
  USING (true);

CREATE POLICY "Allow authenticated insert to signal_feeds"
  ON public.signal_feeds FOR INSERT
  TO authenticated
  WITH CHECK (true);

CREATE POLICY "Allow authenticated update to signal_feeds"
  ON public.signal_feeds FOR UPDATE
  TO authenticated
  USING (true)
  WITH CHECK (true);

CREATE TRIGGER set_signal_feeds_updated_at
  BEFORE UPDATE ON public.signal_feeds
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- ===========================================
-- 3. niches table (category taxonomy)
-- ===========================================
CREATE TABLE IF NOT EXISTS public.niches (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL UNIQUE,
  slug TEXT NOT NULL UNIQUE,
  description TEXT,
  color TEXT,
  icon_emoji TEXT,
  parent_id UUID REFERENCES public.niches(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_niches_slug ON public.niches (slug);
CREATE INDEX idx_niches_parent_id ON public.niches (parent_id);

ALTER TABLE public.niches ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Allow public read access to niches"
  ON public.niches FOR SELECT
  USING (true);

CREATE POLICY "Allow authenticated insert to niches"
  ON public.niches FOR INSERT
  TO authenticated
  WITH CHECK (true);

CREATE POLICY "Allow authenticated update to niches"
  ON public.niches FOR UPDATE
  TO authenticated
  USING (true)
  WITH CHECK (true);

CREATE TRIGGER set_niches_updated_at
  BEFORE UPDATE ON public.niches
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- ===========================================
-- 4. signal_niches junction table
-- ===========================================
CREATE TABLE IF NOT EXISTS public.signal_niches (
  signal_id UUID NOT NULL REFERENCES public.signals(id) ON DELETE CASCADE,
  niche_id UUID NOT NULL REFERENCES public.niches(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(signal_id, niche_id)
);

CREATE INDEX idx_signal_niches_signal_id ON public.signal_niches (signal_id);
CREATE INDEX idx_signal_niches_niche_id ON public.signal_niches (niche_id);

ALTER TABLE public.signal_niches ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Allow public read access to signal_niches"
  ON public.signal_niches FOR SELECT
  USING (true);

CREATE POLICY "Allow authenticated insert to signal_niches"
  ON public.signal_niches FOR INSERT
  TO authenticated
  WITH CHECK (true);

CREATE POLICY "Allow authenticated delete to signal_niches"
  ON public.signal_niches FOR DELETE
  TO authenticated
  USING (true);

-- ===========================================
-- 5. bundles table (group feeds for combined viewing)
-- ===========================================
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

CREATE INDEX idx_bundles_slug ON public.bundles (slug);

ALTER TABLE public.bundles ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Allow public read access to bundles"
  ON public.bundles FOR SELECT
  USING (true);

CREATE POLICY "Allow authenticated insert to bundles"
  ON public.bundles FOR INSERT
  TO authenticated
  WITH CHECK (true);

CREATE POLICY "Allow authenticated update to bundles"
  ON public.bundles FOR UPDATE
  TO authenticated
  USING (true)
  WITH CHECK (true);

CREATE TRIGGER set_bundles_updated_at
  BEFORE UPDATE ON public.bundles
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- ===========================================
-- 6. bundle_feeds junction table
-- ===========================================
CREATE TABLE IF NOT EXISTS public.bundle_feeds (
  bundle_id UUID NOT NULL REFERENCES public.bundles(id) ON DELETE CASCADE,
  signal_feed_id UUID NOT NULL REFERENCES public.signal_feeds(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(bundle_id, signal_feed_id)
);

CREATE INDEX idx_bundle_feeds_bundle_id ON public.bundle_feeds (bundle_id);
CREATE INDEX idx_bundle_feeds_signal_feed_id ON public.bundle_feeds (signal_feed_id);

ALTER TABLE public.bundle_feeds ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Allow public read access to bundle_feeds"
  ON public.bundle_feeds FOR SELECT
  USING (true);

CREATE POLICY "Allow authenticated insert to bundle_feeds"
  ON public.bundle_feeds FOR INSERT
  TO authenticated
  WITH CHECK (true);

CREATE POLICY "Allow authenticated delete to bundle_feeds"
  ON public.bundle_feeds FOR DELETE
  TO authenticated
  USING (true);

-- ===========================================
-- 7. Data Migration: creators → signals + signal_feeds
-- ===========================================

-- 7a. Migrate creators to signals
INSERT INTO public.signals (id, name, slug, logo_url, is_active, added_by, notes, metadata, created_at, updated_at)
SELECT
  c.id,
  c.name,
  lower(regexp_replace(regexp_replace(c.name, '[^a-zA-Z0-9\s-]', '', 'g'), '\s+', '-', 'g')),
  c.avatar_url,
  COALESCE(c.is_active, true),
  c.added_by,
  c.notes,
  COALESCE(
    jsonb_build_object('tags', COALESCE(c.tags, '[]'::jsonb), 'category', c.category),
    '{}'::jsonb
  ),
  c.created_at,
  c.updated_at
FROM public.creators c
ON CONFLICT (id) DO NOTHING;

-- 7b. Migrate creators to signal_feeds
INSERT INTO public.signal_feeds (signal_id, platform, handle, profile_url, avatar_url, bio, follower_count, following_count, total_posts, location_country, location_city, latitude, longitude, is_active, created_at, updated_at)
SELECT
  c.id,
  c.platform,
  c.handle,
  c.profile_url,
  c.avatar_url,
  c.bio,
  c.follower_count,
  c.following_count,
  c.total_posts,
  c.location_country,
  c.location_city,
  c.latitude,
  c.longitude,
  COALESCE(c.is_active, true),
  c.created_at,
  c.updated_at
FROM public.creators c
ON CONFLICT (handle, platform) DO NOTHING;

-- 7c. Add signal_feed_id to posts
ALTER TABLE public.posts ADD COLUMN IF NOT EXISTS signal_feed_id UUID;

-- 7d. Populate signal_feed_id from creator_id
UPDATE public.posts p
SET signal_feed_id = sf.id
FROM public.signal_feeds sf
WHERE sf.signal_id = p.creator_id
  AND sf.platform = p.platform
  AND p.signal_feed_id IS NULL;

-- 7e. Add FK constraint
ALTER TABLE public.posts
  ADD CONSTRAINT posts_signal_feed_id_fkey
  FOREIGN KEY (signal_feed_id) REFERENCES public.signal_feeds(id);

-- 7f. Index on signal_feed_id
CREATE INDEX idx_posts_signal_feed_id ON public.posts (signal_feed_id);

-- 7g. Drop old creator_id FK and column from posts
ALTER TABLE public.posts DROP CONSTRAINT IF EXISTS posts_creator_id_fkey;
ALTER TABLE public.posts DROP COLUMN IF EXISTS creator_id;

-- 7h. Update scrape_jobs to reference signal_feeds instead of creators
ALTER TABLE public.scrape_jobs ADD COLUMN IF NOT EXISTS signal_feed_id UUID REFERENCES public.signal_feeds(id);

UPDATE public.scrape_jobs sj
SET signal_feed_id = sf.id
FROM public.signal_feeds sf
JOIN public.creators c ON c.id = sf.signal_id
WHERE sj.creator_id = c.id
  AND sf.platform = sj.platform
  AND sj.signal_feed_id IS NULL;

ALTER TABLE public.scrape_jobs DROP CONSTRAINT IF EXISTS scrape_jobs_creator_id_fkey;
ALTER TABLE public.scrape_jobs DROP COLUMN IF EXISTS creator_id;

-- 7i. Drop creators table
DROP TABLE IF EXISTS public.creators CASCADE;

-- ===========================================
-- 8. Seed Niches
-- ===========================================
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
  ('Entertainment', 'entertainment', 'Entertainment, media, and pop culture', '#EF4444', NULL)
ON CONFLICT (name) DO NOTHING;

-- ===========================================
-- 9. Apply deferred triggers from pipeline_extensions
-- ===========================================
-- The pipeline_extensions migration (Agent 01) creates fn_trigger_initial_scrape()
-- but defers the trigger if signal_feeds doesn't exist yet.
-- Now that signal_feeds exists, apply the trigger if the function exists.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'fn_trigger_initial_scrape') THEN
    IF NOT EXISTS (
      SELECT 1 FROM pg_trigger WHERE tgname = 'trg_signal_feeds_initial_scrape'
    ) THEN
      CREATE TRIGGER trg_signal_feeds_initial_scrape
        AFTER INSERT ON public.signal_feeds
        FOR EACH ROW
        EXECUTE FUNCTION public.fn_trigger_initial_scrape();
    END IF;
  END IF;
END $$;

-- ===========================================
-- 10. Update get_signals_due_for_scrape RPC to use platform column
-- ===========================================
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
