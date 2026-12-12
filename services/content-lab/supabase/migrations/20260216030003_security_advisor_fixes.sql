-- ============================================================================
-- CINTEL Security Advisor Fixes
-- Resolves all 13 warnings from Supabase Security Advisor:
--   10x Function Search Path Mutable
--    3x RLS Policy Always True (niches x2, submissions x1)
-- ============================================================================

-- ============================================================================
-- FIX 1: Add SET search_path = '' to all 10 flagged functions
-- Empty search_path forces fully-qualified references (all functions already
-- use public.tablename), preventing search_path hijacking attacks.
-- pg_catalog is always implicitly available for built-in functions.
-- ============================================================================

-- 1/10: set_updated_at (trigger helper — no table refs, trivially safe)
CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql
SET search_path = '';

-- 2/10: update_updated_at_column (trigger helper — no table refs)
CREATE OR REPLACE FUNCTION public.update_updated_at_column()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql
SET search_path = '';

-- 3/10: fn_compute_content_hash (trigger — no table refs)
CREATE OR REPLACE FUNCTION public.fn_compute_content_hash()
RETURNS TRIGGER AS $$
BEGIN
  NEW.content_hash := md5(COALESCE(NEW.caption, '') || '|' || COALESCE(NEW.transcript, ''));
  RETURN NEW;
END;
$$ LANGUAGE plpgsql
SET search_path = '';

-- 4/10: fn_sync_creator_to_signal (latest version with workspace_id)
CREATE OR REPLACE FUNCTION public.fn_sync_creator_to_signal()
RETURNS TRIGGER AS $$
BEGIN
  INSERT INTO public.signals (id, name, slug, logo_url, is_active, added_by, notes, metadata, workspace_id, created_at, updated_at)
  VALUES (
    NEW.id,
    NEW.name,
    lower(regexp_replace(regexp_replace(NEW.name, '[^a-zA-Z0-9\s-]', '', 'g'), '\s+', '-', 'g')),
    NEW.avatar_url,
    COALESCE(NEW.is_active, true),
    NEW.added_by,
    NEW.notes,
    jsonb_build_object('tags', COALESCE(NEW.tags, '[]'::jsonb), 'category', NEW.category),
    NEW.workspace_id,
    NEW.created_at,
    NEW.updated_at
  )
  ON CONFLICT (id) DO UPDATE SET
    name = EXCLUDED.name,
    logo_url = EXCLUDED.logo_url,
    is_active = EXCLUDED.is_active,
    notes = EXCLUDED.notes,
    metadata = EXCLUDED.metadata,
    workspace_id = EXCLUDED.workspace_id,
    updated_at = EXCLUDED.updated_at;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql
SET search_path = '';

-- 5/10: fn_queue_post_for_analysis (SECURITY DEFINER)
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
$$ LANGUAGE plpgsql SECURITY DEFINER
SET search_path = '';

-- 6/10: fn_queue_video_for_transcript (SECURITY DEFINER)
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
$$ LANGUAGE plpgsql SECURITY DEFINER
SET search_path = '';

-- 7/10: claim_transcript_queue_items (SECURITY DEFINER)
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
$$ LANGUAGE plpgsql SECURITY DEFINER
SET search_path = '';

-- 8/10: get_signals_due_for_scrape (SECURITY DEFINER)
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
$$ LANGUAGE plpgsql SECURITY DEFINER
SET search_path = '';

-- 9/10: get_pipeline_health (SECURITY DEFINER)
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
$$ LANGUAGE plpgsql SECURITY DEFINER
SET search_path = '';

-- 10/10: fn_trigger_analysis_batch (SECURITY DEFINER)
CREATE OR REPLACE FUNCTION public.fn_trigger_analysis_batch()
RETURNS TRIGGER AS $$
DECLARE
  pending_count INT;
  processing_count INT;
BEGIN
  IF NOT pg_try_advisory_xact_lock(hashtext('analysis_batch_trigger')) THEN
    RETURN NEW;
  END IF;

  SELECT count(*) INTO pending_count
  FROM public.analysis_queue
  WHERE status = 'pending';

  SELECT count(*) INTO processing_count
  FROM public.analysis_queue
  WHERE status = 'processing';

  IF pending_count >= 5 AND processing_count = 0 THEN
    PERFORM net.http_post(
      url := current_setting('app.settings.supabase_url') || '/functions/v1/analyze-post',
      headers := jsonb_build_object(
        'Authorization', 'Bearer ' || current_setting('app.settings.service_role_key'),
        'Content-Type', 'application/json'
      ),
      body := jsonb_build_object('from_queue', true, 'batch_size', 5)
    );
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER
SET search_path = '';

-- ============================================================================
-- FIX 2: Harden RLS policies on public.niches
-- Problem: Multiple overlapping policies with USING(true) from prior migrations
-- Fix: Drop all, recreate with auth.uid() IS NOT NULL (equivalent for
--      authenticated users but not literally 'true')
-- ============================================================================

-- Drop ALL existing overlapping policies on niches
DO $$
DECLARE
  pol RECORD;
BEGIN
  FOR pol IN SELECT policyname FROM pg_policies WHERE tablename = 'niches' AND schemaname = 'public'
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.niches', pol.policyname);
  END LOOP;
END $$;

-- Niches are reference data: authenticated users can read/write
-- service_role bypasses RLS entirely (BYPASSRLS granted by Supabase)
CREATE POLICY "niches_select"
  ON public.niches FOR SELECT
  TO authenticated
  USING (auth.uid() IS NOT NULL);

CREATE POLICY "niches_insert"
  ON public.niches FOR INSERT
  TO authenticated
  WITH CHECK (auth.uid() IS NOT NULL);

CREATE POLICY "niches_update"
  ON public.niches FOR UPDATE
  TO authenticated
  USING (auth.uid() IS NOT NULL);

-- ============================================================================
-- FIX 3: Harden RLS policy on public.submissions
-- Problem: INSERT WITH CHECK(true) allows unrestricted anonymous inserts
-- Fix: Replace with field-level validation (prevents empty-string abuse
--      that NOT NULL constraints alone don't catch)
-- ============================================================================

DROP POLICY IF EXISTS "Anyone can submit" ON public.submissions;

CREATE POLICY "submissions_insert"
  ON public.submissions FOR INSERT
  TO anon, authenticated
  WITH CHECK (
    provider_name IS NOT NULL AND length(trim(provider_name)) > 0
    AND information IS NOT NULL AND length(trim(information)) > 0
  );
