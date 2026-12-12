-- ============================================================================
-- Database Optimization: Indexes, Partitioning Prep, Archive Strategy
-- ============================================================================

-- ============================================================================
-- 1. COMPOSITE INDEXES for common query patterns
-- ============================================================================

-- Posts: workspace + posted_at (main feed view)
CREATE INDEX IF NOT EXISTS idx_posts_workspace_posted
  ON public.posts(workspace_id, posted_at DESC);

-- Posts: signal_feed + posted_at (signal profile view)
CREATE INDEX IF NOT EXISTS idx_posts_signal_feed_posted
  ON public.posts(signal_feed_id, posted_at DESC);

-- Posts: viral score filter (only high-scoring posts)
CREATE INDEX IF NOT EXISTS idx_posts_viral_workspace
  ON public.posts(workspace_id, viral_score DESC)
  WHERE viral_score > 50;

-- Posts: unanalyzed posts (analysis pipeline)
CREATE INDEX IF NOT EXISTS idx_posts_unanalyzed
  ON public.posts(scraped_at DESC)
  WHERE viral_score IS NULL;

-- Posts: post_url for dedup lookups
CREATE INDEX IF NOT EXISTS idx_posts_post_url
  ON public.posts(post_url);

-- Content analysis: post lookup
CREATE INDEX IF NOT EXISTS idx_content_analysis_post
  ON public.content_analysis(post_id);

-- Content analysis: content type classification (column may not exist in all envs)
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'content_analysis' AND column_name = 'content_type_classification' AND table_schema = 'public') THEN
    CREATE INDEX IF NOT EXISTS idx_content_analysis_type ON public.content_analysis(content_type_classification);
  END IF;
END $$;

-- Analysis queue: pending items ordered by priority
CREATE INDEX IF NOT EXISTS idx_analysis_queue_pending
  ON public.analysis_queue(queued_at ASC)
  WHERE status = 'pending';

-- Links: workspace + published (news feed)
CREATE INDEX IF NOT EXISTS idx_links_workspace_published
  ON public.links(workspace_id, published_at DESC);

-- Signal feeds: workspace + active
CREATE INDEX IF NOT EXISTS idx_signal_feeds_workspace_active
  ON public.signal_feeds(workspace_id)
  WHERE is_active = true;

-- Signals: workspace lookup
CREATE INDEX IF NOT EXISTS idx_signals_workspace
  ON public.signals(workspace_id);

-- ============================================================================
-- 2. POSTS ARCHIVAL FUNCTION
-- Moves posts older than retention_days to posts_archive
-- ============================================================================

-- Create archive table (same schema as posts)
CREATE TABLE IF NOT EXISTS public.posts_archive (
  LIKE public.posts INCLUDING ALL
);

-- Disable RLS on archive (internal only)
ALTER TABLE public.posts_archive ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Service role only" ON public.posts_archive
  FOR ALL USING (false);

-- Archive function
CREATE OR REPLACE FUNCTION public.archive_old_posts(p_retention_days INT DEFAULT 90)
RETURNS TABLE (archived_count BIGINT, deleted_count BIGINT)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_cutoff TIMESTAMPTZ;
  v_archived BIGINT;
  v_deleted BIGINT;
BEGIN
  v_cutoff := now() - (p_retention_days || ' days')::INTERVAL;

  -- Copy old posts to archive (skip if already archived)
  WITH to_archive AS (
    SELECT p.*
    FROM public.posts p
    WHERE p.posted_at < v_cutoff
      AND p.posted_at IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM public.posts_archive pa WHERE pa.id = p.id)
    LIMIT 10000 -- Process in batches to avoid long locks
  ),
  inserted AS (
    INSERT INTO public.posts_archive
    SELECT * FROM to_archive
    RETURNING id
  )
  SELECT COUNT(*) INTO v_archived FROM inserted;

  -- Delete archived posts from main table
  WITH to_delete AS (
    SELECT p.id
    FROM public.posts p
    WHERE p.posted_at < v_cutoff
      AND p.posted_at IS NOT NULL
      AND EXISTS (SELECT 1 FROM public.posts_archive pa WHERE pa.id = p.id)
    LIMIT 10000
  )
  DELETE FROM public.posts
  WHERE id IN (SELECT id FROM to_delete);

  GET DIAGNOSTICS v_deleted = ROW_COUNT;

  RETURN QUERY SELECT v_archived, v_deleted;
END;
$$;

-- ============================================================================
-- 3. PIPELINE HEALTH VIEW (v2)
-- Replaces JSONB version with richer TABLE return type
-- ============================================================================
DROP FUNCTION IF EXISTS public.get_pipeline_health();
CREATE OR REPLACE FUNCTION public.get_pipeline_health()
RETURNS TABLE (
  total_feeds BIGINT,
  active_feeds BIGINT,
  errored_feeds BIGINT,
  disabled_feeds BIGINT,
  queue_depth BIGINT,
  queue_processing BIGINT,
  queue_failed BIGINT,
  posts_today BIGINT,
  posts_analyzed_today BIGINT,
  avg_analysis_time_seconds NUMERIC,
  feed_failure_rate NUMERIC
)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = ''
AS $$
  WITH feed_stats AS (
    SELECT
      COUNT(*) AS total,
      COUNT(*) FILTER (WHERE is_active = true AND error_count = 0) AS active,
      COUNT(*) FILTER (WHERE error_count > 0 AND is_active = true) AS errored,
      COUNT(*) FILTER (WHERE is_active = false) AS disabled
    FROM public.signal_feeds
  ),
  queue_stats AS (
    SELECT
      COUNT(*) FILTER (WHERE status = 'pending') AS depth,
      COUNT(*) FILTER (WHERE status = 'processing') AS processing,
      COUNT(*) FILTER (WHERE status = 'failed') AS failed
    FROM public.analysis_queue
  ),
  post_stats AS (
    SELECT
      COUNT(*) FILTER (WHERE scraped_at >= CURRENT_DATE) AS today,
      COUNT(*) FILTER (
        WHERE scraped_at >= CURRENT_DATE
        AND id IN (SELECT post_id FROM public.content_analysis WHERE analyzed_at >= CURRENT_DATE)
      ) AS analyzed_today
    FROM public.posts
  ),
  perf_stats AS (
    SELECT
      AVG(EXTRACT(EPOCH FROM (completed_at - created_at))) AS avg_time
    FROM public.pipeline_runs
    WHERE pipeline_type = 'analysis_batch'
      AND status = 'completed'
      AND created_at >= now() - INTERVAL '24 hours'
  )
  SELECT
    fs.total,
    fs.active,
    fs.errored,
    fs.disabled,
    qs.depth,
    qs.processing,
    qs.failed,
    ps.today,
    ps.analyzed_today,
    COALESCE(pf.avg_time, 0),
    CASE WHEN fs.total > 0 THEN ROUND((fs.errored::NUMERIC / fs.total) * 100, 1) ELSE 0 END
  FROM feed_stats fs, queue_stats qs, post_stats ps, perf_stats pf;
$$;

-- ============================================================================
-- 4. VACUUM/ANALYZE scheduling hints
-- (Supabase handles autovacuum, but we can help with analyze)
-- ============================================================================
ANALYZE public.posts;
ANALYZE public.signal_feeds;
ANALYZE public.content_analysis;
ANALYZE public.links;
