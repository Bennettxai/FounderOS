-- ============================================================================
-- CINTEL Platform Expansion & Content Signal Profile Integration
-- Adds new platforms: reddit, bluesky, substack, threads, podcast, blog, github, other
-- Extends signals table with CINTEL Content Signal Profile JSONB fields
-- Removes UNIQUE(signal_id, platform) constraint to allow multiple feeds per platform
-- ============================================================================

-- ===========================================
-- 1. Expand platform_type enum
-- ===========================================
ALTER TYPE public.platform_type ADD VALUE IF NOT EXISTS 'reddit';
ALTER TYPE public.platform_type ADD VALUE IF NOT EXISTS 'bluesky';
ALTER TYPE public.platform_type ADD VALUE IF NOT EXISTS 'substack';
ALTER TYPE public.platform_type ADD VALUE IF NOT EXISTS 'threads';
ALTER TYPE public.platform_type ADD VALUE IF NOT EXISTS 'podcast';
ALTER TYPE public.platform_type ADD VALUE IF NOT EXISTS 'blog';
ALTER TYPE public.platform_type ADD VALUE IF NOT EXISTS 'github';
ALTER TYPE public.platform_type ADD VALUE IF NOT EXISTS 'other';

-- ===========================================
-- 2. Extend signals table with CINTEL profile fields
-- ===========================================

-- Content style DNA (voice, writing patterns, posting rhythm)
ALTER TABLE public.signals ADD COLUMN IF NOT EXISTS style_dna JSONB DEFAULT '{}'::jsonb;

-- Messaging frameworks (mental models, rhetorical devices, narrative structures)
ALTER TABLE public.signals ADD COLUMN IF NOT EXISTS frameworks JSONB DEFAULT '{}'::jsonb;

-- Messaging architecture (core narratives, talking points, positioning)
ALTER TABLE public.signals ADD COLUMN IF NOT EXISTS messaging JSONB DEFAULT '{}'::jsonb;

-- Content evolution tracking (phases, shifts, contradictions)
ALTER TABLE public.signals ADD COLUMN IF NOT EXISTS content_evolution JSONB DEFAULT '{}'::jsonb;

-- Content intel scoring (volume, quality, reach, predictive value)
ALTER TABLE public.signals ADD COLUMN IF NOT EXISTS cintel_content_score JSONB DEFAULT '{}'::jsonb;

-- Feed configuration for contentintel.app ingestion
ALTER TABLE public.signals ADD COLUMN IF NOT EXISTS feed_config JSONB DEFAULT '{}'::jsonb;

-- Content influence network (amplifiers, alliances, rivals)
ALTER TABLE public.signals ADD COLUMN IF NOT EXISTS content_influence JSONB DEFAULT '{}'::jsonb;

-- Media appearances log (podcasts, interviews, talks)
ALTER TABLE public.signals ADD COLUMN IF NOT EXISTS media_appearances JSONB DEFAULT '[]'::jsonb;

-- Content role classification
ALTER TABLE public.signals ADD COLUMN IF NOT EXISTS content_role TEXT;

-- Content tier (mega, macro, mid, micro, nano, stealth)
ALTER TABLE public.signals ADD COLUMN IF NOT EXISTS content_tier TEXT;

-- Bio tagline - the identity they project
ALTER TABLE public.signals ADD COLUMN IF NOT EXISTS bio_tagline TEXT;

-- Aliases (handles, pen names, brand names)
ALTER TABLE public.signals ADD COLUMN IF NOT EXISTS aliases JSONB DEFAULT '[]'::jsonb;

-- Tags for cross-cutting queries
ALTER TABLE public.signals ADD COLUMN IF NOT EXISTS tags JSONB DEFAULT '[]'::jsonb;

-- SINTEL cross-reference (links to SINTEL profile if exists)
ALTER TABLE public.signals ADD COLUMN IF NOT EXISTS sintel_profile_id TEXT;

-- Assessment confidence
ALTER TABLE public.signals ADD COLUMN IF NOT EXISTS assessment_confidence TEXT DEFAULT 'speculative';

-- Watchlist IDs
ALTER TABLE public.signals ADD COLUMN IF NOT EXISTS watchlist_ids JSONB DEFAULT '[]'::jsonb;

-- ===========================================
-- 3. Drop UNIQUE(signal_id, platform) to allow multiple feeds per platform
--    e.g., a person might have multiple YouTube channels or multiple blogs
-- ===========================================
ALTER TABLE public.signal_feeds DROP CONSTRAINT IF EXISTS signal_feeds_signal_id_platform_key;

-- ===========================================
-- 4. Add content_type enum expansion for new platforms
-- ===========================================
ALTER TYPE public.content_type ADD VALUE IF NOT EXISTS 'article';
ALTER TYPE public.content_type ADD VALUE IF NOT EXISTS 'newsletter';
ALTER TYPE public.content_type ADD VALUE IF NOT EXISTS 'podcast_episode';
ALTER TYPE public.content_type ADD VALUE IF NOT EXISTS 'thread';
ALTER TYPE public.content_type ADD VALUE IF NOT EXISTS 'code_commit';
ALTER TYPE public.content_type ADD VALUE IF NOT EXISTS 'livestream';
ALTER TYPE public.content_type ADD VALUE IF NOT EXISTS 'comment';

-- ===========================================
-- 5. Indexes for new JSONB columns (GIN for querying)
-- ===========================================
CREATE INDEX IF NOT EXISTS idx_signals_tags ON public.signals USING GIN (tags);
CREATE INDEX IF NOT EXISTS idx_signals_content_role ON public.signals (content_role) WHERE content_role IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_signals_content_tier ON public.signals (content_tier) WHERE content_tier IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_signals_sintel_profile_id ON public.signals (sintel_profile_id) WHERE sintel_profile_id IS NOT NULL;

-- ===========================================
-- 6. Add new niches for expanded platform coverage
-- ===========================================
INSERT INTO public.niches (name, slug, description, color, icon_emoji) VALUES
  ('Open Source', 'open-source', 'Open source projects, maintainers, and communities', '#22C55E', NULL),
  ('Crypto & Web3', 'crypto-web3', 'Cryptocurrency, blockchain, and Web3 ecosystem', '#F59E0B', NULL),
  ('Politics & Policy', 'politics-policy', 'Political commentary, policy analysis, and regulation', '#DC2626', NULL),
  ('Science', 'science', 'Scientific research, breakthroughs, and discourse', '#06B6D4', NULL),
  ('Gaming', 'gaming', 'Gaming industry, streamers, and esports', '#8B5CF6', NULL),
  ('Startups', 'startups', 'Startup founders, accelerators, and venture ecosystem', '#10B981', NULL)
ON CONFLICT (name) DO NOTHING;

-- ===========================================
-- 7. Update get_signals_due_for_scrape to handle new platforms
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
