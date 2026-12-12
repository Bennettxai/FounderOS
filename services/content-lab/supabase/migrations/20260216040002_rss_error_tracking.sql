-- ============================================================================
-- RSS Error Tracking & Conditional Fetch Support
-- Adds error_count, last_error, etag, last_modified to feed tables
-- Auto-disables feeds after 5 consecutive failures
-- ============================================================================

-- Add columns to rss_sources
ALTER TABLE public.rss_sources
  ADD COLUMN IF NOT EXISTS error_count INT DEFAULT 0,
  ADD COLUMN IF NOT EXISTS last_error TEXT,
  ADD COLUMN IF NOT EXISTS last_error_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS etag TEXT,
  ADD COLUMN IF NOT EXISTS last_modified_header TEXT,
  ADD COLUMN IF NOT EXISTS workspace_id UUID REFERENCES public.workspaces(id) ON DELETE SET NULL;

-- Add columns to signal_feeds
ALTER TABLE public.signal_feeds
  ADD COLUMN IF NOT EXISTS error_count INT DEFAULT 0,
  ADD COLUMN IF NOT EXISTS last_error TEXT,
  ADD COLUMN IF NOT EXISTS last_error_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS etag TEXT,
  ADD COLUMN IF NOT EXISTS last_modified_header TEXT,
  ADD COLUMN IF NOT EXISTS priority INT DEFAULT 0;

-- Add content_hash to posts for dedup
ALTER TABLE public.posts
  ADD COLUMN IF NOT EXISTS content_hash TEXT;

CREATE INDEX IF NOT EXISTS idx_posts_content_hash ON public.posts(content_hash) WHERE content_hash IS NOT NULL;

-- Index for finding feeds due for refresh
CREATE INDEX IF NOT EXISTS idx_signal_feeds_refresh
  ON public.signal_feeds(last_scraped_at NULLS FIRST)
  WHERE is_active = true;

CREATE INDEX IF NOT EXISTS idx_rss_sources_refresh
  ON public.rss_sources(last_fetched_at NULLS FIRST)
  WHERE is_active = true;

-- Index for error tracking
CREATE INDEX IF NOT EXISTS idx_signal_feeds_errors
  ON public.signal_feeds(error_count DESC)
  WHERE error_count > 0;

-- ============================================================================
-- RPC: Record feed fetch success (resets error count)
-- ============================================================================
CREATE OR REPLACE FUNCTION public.record_feed_success(
  p_feed_id UUID,
  p_table TEXT,
  p_etag TEXT DEFAULT NULL,
  p_last_modified TEXT DEFAULT NULL
)
RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF p_table = 'rss_sources' THEN
    UPDATE public.rss_sources SET
      error_count = 0,
      last_error = NULL,
      last_error_at = NULL,
      etag = COALESCE(p_etag, etag),
      last_modified_header = COALESCE(p_last_modified, last_modified_header),
      last_fetched_at = now()
    WHERE id = p_feed_id;
  ELSIF p_table = 'signal_feeds' THEN
    UPDATE public.signal_feeds SET
      error_count = 0,
      last_error = NULL,
      last_error_at = NULL,
      etag = COALESCE(p_etag, etag),
      last_modified_header = COALESCE(p_last_modified, last_modified_header),
      last_scraped_at = now()
    WHERE id = p_feed_id;
  END IF;
END;
$$;

-- ============================================================================
-- RPC: Record feed fetch failure (increments error count, auto-disables at 5)
-- ============================================================================
CREATE OR REPLACE FUNCTION public.record_feed_failure(
  p_feed_id UUID,
  p_table TEXT,
  p_error TEXT
)
RETURNS BOOLEAN -- returns true if feed was auto-disabled
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_new_count INT;
  v_disabled BOOLEAN := false;
BEGIN
  IF p_table = 'rss_sources' THEN
    UPDATE public.rss_sources SET
      error_count = error_count + 1,
      last_error = p_error,
      last_error_at = now()
    WHERE id = p_feed_id
    RETURNING error_count INTO v_new_count;

    IF v_new_count >= 5 THEN
      UPDATE public.rss_sources SET is_active = false WHERE id = p_feed_id;
      v_disabled := true;
    END IF;
  ELSIF p_table = 'signal_feeds' THEN
    UPDATE public.signal_feeds SET
      error_count = error_count + 1,
      last_error = p_error,
      last_error_at = now()
    WHERE id = p_feed_id
    RETURNING error_count INTO v_new_count;

    IF v_new_count >= 5 THEN
      UPDATE public.signal_feeds SET is_active = false WHERE id = p_feed_id;
      v_disabled := true;
    END IF;
  END IF;

  RETURN v_disabled;
END;
$$;
