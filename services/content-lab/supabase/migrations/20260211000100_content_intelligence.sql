-- ============================================================================
-- CINTEL Content Intelligence Schema (Agent 05)
-- Task 1: Content type classification
-- Task 2: Framework extraction
-- Task 4: Content drops system
-- Task 5: Signal scoring
-- ============================================================================

-- ============================================================================
-- TASK 1: CONTENT TYPE CLASSIFICATION
-- ============================================================================

-- Add content purpose classification to content_analysis
-- This is distinct from posts.content_type (which is media format: video/image/etc)
-- This classifies the PURPOSE of the content
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'content_analysis'
      AND column_name = 'content_type_classification'
      AND table_schema = 'public'
  ) THEN
    ALTER TABLE public.content_analysis
      ADD COLUMN content_type_classification TEXT
      CHECK (content_type_classification IN (
        'news', 'alert', 'tool', 'tutorial', 'authority',
        'case_study', 'comparison', 'listicle', 'story',
        'engagement_bait', 'promotion'
      ));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_content_analysis_classification
  ON public.content_analysis (content_type_classification)
  WHERE content_type_classification IS NOT NULL;

-- ============================================================================
-- TASK 2: FRAMEWORK EXTRACTION
-- ============================================================================

-- Add framework JSONB column to content_analysis
-- Stores the reverse-engineered content framework
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'content_analysis'
      AND column_name = 'framework'
      AND table_schema = 'public'
  ) THEN
    ALTER TABLE public.content_analysis
      ADD COLUMN framework JSONB;
  END IF;
END $$;

-- ============================================================================
-- TASK 4: CONTENT DROPS TABLE
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.content_drops (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  drop_date DATE NOT NULL,
  niche TEXT,
  ideas JSONB NOT NULL DEFAULT '[]'::jsonb,
  trending_topics JSONB DEFAULT '[]'::jsonb,
  content_gaps JSONB DEFAULT '[]'::jsonb,
  generated_by TEXT NOT NULL DEFAULT 'system',
  source_post_count INT DEFAULT 0,
  hours_back INT DEFAULT 24,
  ai_model TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- One drop per niche per day (NULL niche = global drop)
CREATE UNIQUE INDEX IF NOT EXISTS idx_content_drops_date_niche
  ON public.content_drops (drop_date, niche)
  WHERE niche IS NOT NULL;

-- One global drop (NULL niche) per day
CREATE UNIQUE INDEX IF NOT EXISTS idx_content_drops_date_global
  ON public.content_drops (drop_date)
  WHERE niche IS NULL;

CREATE INDEX IF NOT EXISTS idx_content_drops_date
  ON public.content_drops (drop_date DESC);

ALTER TABLE public.content_drops ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Allow public read access to content_drops"
  ON public.content_drops FOR SELECT
  USING (true);

CREATE POLICY "Allow service role write to content_drops"
  ON public.content_drops FOR ALL
  USING (true)
  WITH CHECK (true);

-- updated_at trigger
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'set_updated_at') THEN
    CREATE TRIGGER set_content_drops_updated_at
      BEFORE UPDATE ON public.content_drops
      FOR EACH ROW
      EXECUTE FUNCTION public.set_updated_at();
  END IF;
EXCEPTION WHEN duplicate_object THEN
  NULL;
END $$;

-- ============================================================================
-- TASK 5: SIGNAL SCORES TABLE
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.signal_scores (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  creator_id UUID NOT NULL REFERENCES public.creators(id) ON DELETE CASCADE,
  avg_viral_score DECIMAL(5,2) DEFAULT 0,
  posting_frequency DECIMAL(5,2) DEFAULT 0,
  engagement_trend TEXT DEFAULT 'stable'
    CHECK (engagement_trend IN ('rising', 'stable', 'declining')),
  content_quality_score DECIMAL(5,2) DEFAULT 0,
  framework_diversity_score DECIMAL(5,2) DEFAULT 0,
  overall_rating DECIMAL(5,2) DEFAULT 0,
  total_posts_analyzed INT DEFAULT 0,
  last_calculated_at TIMESTAMPTZ DEFAULT now(),
  score_history JSONB DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_signal_scores_creator
  ON public.signal_scores (creator_id);

CREATE INDEX IF NOT EXISTS idx_signal_scores_rating
  ON public.signal_scores (overall_rating DESC);

ALTER TABLE public.signal_scores ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Allow public read access to signal_scores"
  ON public.signal_scores FOR SELECT
  USING (true);

CREATE POLICY "Allow service role write to signal_scores"
  ON public.signal_scores FOR ALL
  USING (true)
  WITH CHECK (true);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'set_updated_at') THEN
    CREATE TRIGGER set_signal_scores_updated_at
      BEFORE UPDATE ON public.signal_scores
      FOR EACH ROW
      EXECUTE FUNCTION public.set_updated_at();
  END IF;
EXCEPTION WHEN duplicate_object THEN
  NULL;
END $$;

-- ============================================================================
-- TASK 5: SIGNAL SCORES CRON JOB
-- ============================================================================

-- Calculate signal scores every 12 hours
SELECT cron.schedule(
  'calculate-signal-scores',
  '0 */12 * * *',
  $$
  SELECT net.http_post(
    url := current_setting('app.settings.supabase_url') || '/functions/v1/calculate-signal-scores',
    headers := jsonb_build_object(
      'Authorization', 'Bearer ' || current_setting('app.settings.service_role_key'),
      'Content-Type', 'application/json'
    ),
    body := '{}'::jsonb
  );
  $$
);

-- ============================================================================
-- TASK 6: BEST PERFORMING POSTS ALGORITHM
-- ============================================================================

-- Add performance_score column to posts (computed weighted score)
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'posts'
      AND column_name = 'performance_score'
      AND table_schema = 'public'
  ) THEN
    ALTER TABLE public.posts ADD COLUMN performance_score DECIMAL(10,2) DEFAULT 0;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_posts_performance_score
  ON public.posts (performance_score DESC)
  WHERE performance_score > 0;

CREATE INDEX IF NOT EXISTS idx_posts_creator_performance
  ON public.posts (creator_id, performance_score DESC);

-- Function: Calculate performance score for a post
-- Weighted formula: engagement_weighted × viral_score × reach_estimate
CREATE OR REPLACE FUNCTION public.calculate_post_performance_score(
  p_views INT,
  p_likes INT,
  p_comments INT,
  p_shares INT,
  p_saves INT,
  p_viral_score INT
) RETURNS DECIMAL(10,2) AS $$
DECLARE
  engagement_weighted DECIMAL;
  reach_estimate DECIMAL;
  score DECIMAL;
BEGIN
  IF p_views = 0 OR p_viral_score = 0 THEN
    RETURN 0;
  END IF;

  -- Weighted engagement: comments and shares worth more than likes
  engagement_weighted := (
    COALESCE(p_likes, 0) * 1.0 +
    COALESCE(p_comments, 0) * 3.0 +
    COALESCE(p_shares, 0) * 5.0 +
    COALESCE(p_saves, 0) * 2.0
  );

  -- Reach estimate: views normalized to 0-1 scale (log scale for fairness)
  reach_estimate := LEAST(ln(GREATEST(p_views, 1)) / ln(10000000), 1.0);

  -- Final score: engagement × viral × reach (all contributing)
  score := engagement_weighted * (p_viral_score / 100.0) * (0.3 + reach_estimate * 0.7);

  RETURN ROUND(score, 2);
END;
$$ LANGUAGE plpgsql IMMUTABLE;

-- Trigger: auto-calculate performance_score when viral_score is updated
CREATE OR REPLACE FUNCTION public.fn_update_performance_score()
RETURNS TRIGGER AS $$
BEGIN
  NEW.performance_score := public.calculate_post_performance_score(
    COALESCE(NEW.views, 0),
    COALESCE(NEW.likes, 0),
    COALESCE(NEW.comments, 0),
    COALESCE(NEW.shares, 0),
    COALESCE(NEW.saves, 0),
    COALESCE(NEW.viral_score, 0)
  );
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- Fire when engagement metrics or viral_score change
DROP TRIGGER IF EXISTS trg_posts_performance_score ON public.posts;
CREATE TRIGGER trg_posts_performance_score
  BEFORE INSERT OR UPDATE OF views, likes, comments, shares, saves, viral_score
  ON public.posts
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_update_performance_score();

-- Backfill: calculate performance_score for existing posts
UPDATE public.posts
SET performance_score = public.calculate_post_performance_score(
  COALESCE(views, 0), COALESCE(likes, 0), COALESCE(comments, 0),
  COALESCE(shares, 0), COALESCE(saves, 0), COALESCE(viral_score, 0)
)
WHERE viral_score > 0 AND (performance_score IS NULL OR performance_score = 0);

-- RPC: Get best performing posts for a creator (all-time ranking)
CREATE OR REPLACE FUNCTION public.get_best_posts_for_creator(
  p_creator_id UUID,
  p_limit INT DEFAULT 20,
  p_platform TEXT DEFAULT NULL,
  p_content_type TEXT DEFAULT NULL
)
RETURNS TABLE (
  post_id UUID,
  platform TEXT,
  post_url TEXT,
  caption TEXT,
  views INT,
  likes INT,
  comments INT,
  shares INT,
  saves INT,
  viral_score INT,
  performance_score DECIMAL,
  content_type_classification TEXT,
  framework_type TEXT,
  posted_at TIMESTAMPTZ,
  rank BIGINT
) AS $$
BEGIN
  RETURN QUERY
  SELECT
    p.id AS post_id,
    p.platform::TEXT,
    p.post_url,
    LEFT(p.caption, 300) AS caption,
    COALESCE(p.views, 0) AS views,
    COALESCE(p.likes, 0) AS likes,
    COALESCE(p.comments, 0) AS comments,
    COALESCE(p.shares, 0) AS shares,
    COALESCE(p.saves, 0) AS saves,
    COALESCE(p.viral_score, 0) AS viral_score,
    COALESCE(p.performance_score, 0) AS performance_score,
    ca.content_type_classification,
    ca.framework->>'type' AS framework_type,
    p.posted_at,
    ROW_NUMBER() OVER (ORDER BY p.performance_score DESC NULLS LAST) AS rank
  FROM public.posts p
  LEFT JOIN public.content_analysis ca ON ca.post_id = p.id
  WHERE p.creator_id = p_creator_id
    AND (p_platform IS NULL OR p.platform::TEXT = p_platform)
    AND (p_content_type IS NULL OR ca.content_type_classification = p_content_type)
  ORDER BY p.performance_score DESC NULLS LAST
  LIMIT p_limit;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

-- RPC: Get global best performing posts across all creators
CREATE OR REPLACE FUNCTION public.get_best_posts_global(
  p_limit INT DEFAULT 50,
  p_platform TEXT DEFAULT NULL,
  p_hours_back INT DEFAULT NULL
)
RETURNS TABLE (
  post_id UUID,
  platform TEXT,
  post_url TEXT,
  caption TEXT,
  creator_id UUID,
  creator_name TEXT,
  creator_handle TEXT,
  views INT,
  likes INT,
  comments INT,
  shares INT,
  viral_score INT,
  performance_score DECIMAL,
  content_type_classification TEXT,
  framework_type TEXT,
  posted_at TIMESTAMPTZ,
  rank BIGINT
) AS $$
BEGIN
  RETURN QUERY
  SELECT
    p.id AS post_id,
    p.platform::TEXT,
    p.post_url,
    LEFT(p.caption, 300) AS caption,
    p.creator_id,
    c.name AS creator_name,
    c.handle AS creator_handle,
    COALESCE(p.views, 0) AS views,
    COALESCE(p.likes, 0) AS likes,
    COALESCE(p.comments, 0) AS comments,
    COALESCE(p.shares, 0) AS shares,
    COALESCE(p.viral_score, 0) AS viral_score,
    COALESCE(p.performance_score, 0) AS performance_score,
    ca.content_type_classification,
    ca.framework->>'type' AS framework_type,
    p.posted_at,
    ROW_NUMBER() OVER (ORDER BY p.performance_score DESC NULLS LAST) AS rank
  FROM public.posts p
  JOIN public.creators c ON c.id = p.creator_id
  LEFT JOIN public.content_analysis ca ON ca.post_id = p.id
  WHERE (p_platform IS NULL OR p.platform::TEXT = p_platform)
    AND (p_hours_back IS NULL OR p.created_at > now() - (p_hours_back || ' hours')::INTERVAL)
  ORDER BY p.performance_score DESC NULLS LAST
  LIMIT p_limit;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

-- RPC: Get per-platform rankings for a creator
CREATE OR REPLACE FUNCTION public.get_creator_platform_rankings(
  p_creator_id UUID
)
RETURNS TABLE (
  platform TEXT,
  total_posts BIGINT,
  avg_performance_score DECIMAL,
  avg_viral_score DECIMAL,
  best_post_id UUID,
  best_post_score DECIMAL,
  best_post_caption TEXT
) AS $$
BEGIN
  RETURN QUERY
  WITH platform_stats AS (
    SELECT
      p.platform::TEXT AS plat,
      count(*) AS post_count,
      ROUND(avg(p.performance_score)::DECIMAL, 2) AS avg_perf,
      ROUND(avg(p.viral_score)::DECIMAL, 2) AS avg_viral
    FROM public.posts p
    WHERE p.creator_id = p_creator_id
    GROUP BY p.platform
  ),
  best_per_platform AS (
    SELECT DISTINCT ON (p.platform)
      p.platform::TEXT AS plat,
      p.id AS best_id,
      p.performance_score AS best_score,
      LEFT(p.caption, 200) AS best_caption
    FROM public.posts p
    WHERE p.creator_id = p_creator_id
    ORDER BY p.platform, p.performance_score DESC NULLS LAST
  )
  SELECT
    ps.plat AS platform,
    ps.post_count AS total_posts,
    ps.avg_perf AS avg_performance_score,
    ps.avg_viral AS avg_viral_score,
    bp.best_id AS best_post_id,
    bp.best_score AS best_post_score,
    bp.best_caption AS best_post_caption
  FROM platform_stats ps
  LEFT JOIN best_per_platform bp ON bp.plat = ps.plat
  ORDER BY ps.avg_perf DESC;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;
