-- ============================================================================
-- CINTEL Automated Intelligence Pipeline
-- Creates analysis_queue, pipeline_runs, trigger functions, RPC, and cron jobs
-- ============================================================================

-- pg_net is pre-installed on Supabase
-- No action needed

-- BUG FIX #2: Validate required database configuration for pg_net HTTP calls
-- These must be set via: ALTER DATABASE postgres SET app.settings.supabase_url = 'https://YOUR_PROJECT.supabase.co';
--                         ALTER DATABASE postgres SET app.settings.service_role_key = 'YOUR_SERVICE_ROLE_KEY';
-- Supabase sets these automatically in hosted environments. For local dev, set them manually.
DO $$
BEGIN
  BEGIN
    PERFORM current_setting('app.settings.supabase_url');
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'app.settings.supabase_url is not configured. Pipeline HTTP triggers will fail. Run: ALTER DATABASE postgres SET app.settings.supabase_url = ''your_url'';';
  END;
  BEGIN
    PERFORM current_setting('app.settings.service_role_key');
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'app.settings.service_role_key is not configured. Pipeline HTTP triggers will fail. Run: ALTER DATABASE postgres SET app.settings.service_role_key = ''your_key'';';
  END;
END $$;

-- ===========================================
-- 1. analysis_queue table
-- ===========================================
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

-- Indexes for efficient queue processing
CREATE INDEX idx_analysis_queue_pending
  ON public.analysis_queue (priority DESC, queued_at ASC)
  WHERE status = 'pending';

CREATE INDEX idx_analysis_queue_processing
  ON public.analysis_queue (processing_started_at)
  WHERE status = 'processing';

-- Prevent duplicate queue entries for the same post
CREATE UNIQUE INDEX idx_analysis_queue_post_active
  ON public.analysis_queue (post_id)
  WHERE status IN ('pending', 'processing');

ALTER TABLE public.analysis_queue ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Allow public read access to analysis_queue"
  ON public.analysis_queue FOR SELECT
  USING (true);

-- updated_at trigger
CREATE TRIGGER set_analysis_queue_updated_at
  BEFORE UPDATE ON public.analysis_queue
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- ===========================================
-- 2. pipeline_runs table
-- ===========================================
CREATE TABLE IF NOT EXISTS public.pipeline_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  pipeline_type TEXT NOT NULL
    CHECK (pipeline_type IN (
      'rss_collection', 'apify_collection', 'youtube_collection',
      'analysis_batch', 'intelligence_report', 'daily_report',
      'data_source_sync'
    )),
  trigger_type TEXT NOT NULL DEFAULT 'cron'
    CHECK (trigger_type IN ('cron', 'db_trigger', 'manual', 'threshold')),
  status TEXT NOT NULL DEFAULT 'running'
    CHECK (status IN ('running', 'completed', 'failed', 'partial', 'skipped')),
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at TIMESTAMPTZ,
  items_processed INT DEFAULT 0,
  items_failed INT DEFAULT 0,
  error_message TEXT,
  metadata JSONB DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_pipeline_runs_type_status
  ON public.pipeline_runs (pipeline_type, status);

CREATE INDEX idx_pipeline_runs_latest
  ON public.pipeline_runs (pipeline_type, started_at DESC);

ALTER TABLE public.pipeline_runs ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Allow public read access to pipeline_runs"
  ON public.pipeline_runs FOR SELECT
  USING (true);

CREATE TRIGGER set_pipeline_runs_updated_at
  BEFORE UPDATE ON public.pipeline_runs
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- ===========================================
-- 3. Trigger: auto-queue posts for analysis
-- ===========================================
CREATE OR REPLACE FUNCTION public.fn_queue_post_for_analysis()
RETURNS TRIGGER AS $$
BEGIN
  -- Only queue if the post has meaningful content
  IF (
    (NEW.caption IS NOT NULL AND length(NEW.caption) > 10) OR
    (NEW.transcript IS NOT NULL AND length(NEW.transcript) > 10)
  ) THEN
    -- Insert into queue, skip if already queued (pending/processing)
    INSERT INTO public.analysis_queue (post_id, priority)
    VALUES (NEW.id, COALESCE(NEW.viral_score, 0))
    ON CONFLICT DO NOTHING;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

-- Fire on new posts
CREATE TRIGGER trg_posts_queue_analysis_insert
  AFTER INSERT ON public.posts
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_queue_post_for_analysis();

-- Fire when caption or transcript is updated (e.g. after scraping enrichment)
CREATE TRIGGER trg_posts_queue_analysis_update
  AFTER UPDATE OF caption, transcript ON public.posts
  FOR EACH ROW
  WHEN (
    OLD.caption IS DISTINCT FROM NEW.caption OR
    OLD.transcript IS DISTINCT FROM NEW.transcript
  )
  EXECUTE FUNCTION public.fn_queue_post_for_analysis();

-- ===========================================
-- 4. Trigger: auto-fire analysis batch on threshold
-- ===========================================
CREATE OR REPLACE FUNCTION public.fn_trigger_analysis_batch()
RETURNS TRIGGER AS $$
DECLARE
  pending_count INT;
  processing_count INT;
BEGIN
  -- BUG FIX #5: Advisory lock to prevent race condition / duplicate HTTP requests
  -- pg_try_advisory_xact_lock returns false if lock is already held by another transaction
  IF NOT pg_try_advisory_xact_lock(hashtext('analysis_batch_trigger')) THEN
    -- Another transaction is already evaluating this trigger, skip
    RETURN NEW;
  END IF;

  -- Count pending and processing items
  SELECT count(*) INTO pending_count
  FROM public.analysis_queue
  WHERE status = 'pending';

  SELECT count(*) INTO processing_count
  FROM public.analysis_queue
  WHERE status = 'processing';

  -- Only trigger if 5+ pending and nothing currently processing (debounce)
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
$$ LANGUAGE plpgsql SECURITY DEFINER;

CREATE TRIGGER trg_analysis_queue_batch
  AFTER INSERT ON public.analysis_queue
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_trigger_analysis_batch();

-- ===========================================
-- 5. RPC: atomic queue claim
-- ===========================================
CREATE OR REPLACE FUNCTION public.claim_analysis_queue_items(p_batch_size INT DEFAULT 5)
RETURNS SETOF public.analysis_queue AS $$
BEGIN
  RETURN QUERY
  UPDATE public.analysis_queue
  SET
    status = 'processing',
    processing_started_at = now(),
    attempts = attempts + 1
  WHERE id IN (
    SELECT id
    FROM public.analysis_queue
    WHERE status = 'pending'
      AND attempts < max_attempts
      AND queued_at <= now()
    ORDER BY priority DESC, queued_at ASC
    LIMIT p_batch_size
    FOR UPDATE SKIP LOCKED
  )
  RETURNING *;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

-- ===========================================
-- 6. New pg_cron jobs
-- ===========================================

-- Apify scrape every 6 hours (at :30 to avoid collision with RSS)
SELECT cron.schedule(
  'apify-scrape',
  '30 */6 * * *',
  $$
  SELECT net.http_post(
    url := current_setting('app.settings.supabase_url') || '/functions/v1/scrape-trigger',
    headers := jsonb_build_object(
      'Authorization', 'Bearer ' || current_setting('app.settings.service_role_key'),
      'Content-Type', 'application/json'
    ),
    body := '{"mode": "apify"}'::jsonb
  );
  $$
);

-- Drain analysis queue every 15 minutes
SELECT cron.schedule(
  'drain-analysis-queue',
  '*/15 * * * *',
  $$
  SELECT net.http_post(
    url := current_setting('app.settings.supabase_url') || '/functions/v1/analyze-post',
    headers := jsonb_build_object(
      'Authorization', 'Bearer ' || current_setting('app.settings.service_role_key'),
      'Content-Type', 'application/json'
    ),
    body := '{"from_queue": true, "batch_size": 10}'::jsonb
  );
  $$
);

-- Daily intelligence report at 3:00 PM UTC
SELECT cron.schedule(
  'daily-intelligence-report',
  '0 15 * * *',
  $$
  SELECT net.http_post(
    url := current_setting('app.settings.supabase_url') || '/functions/v1/intelligence-report',
    headers := jsonb_build_object(
      'Authorization', 'Bearer ' || current_setting('app.settings.service_role_key'),
      'Content-Type', 'application/json'
    ),
    body := '{"hours_back": 24}'::jsonb
  );
  $$
);

-- Daily rich report at 6:00 AM UTC
SELECT cron.schedule(
  'daily-rich-report',
  '0 6 * * *',
  $$
  SELECT net.http_post(
    url := current_setting('app.settings.supabase_url') || '/functions/v1/daily-report',
    headers := jsonb_build_object(
      'Authorization', 'Bearer ' || current_setting('app.settings.service_role_key'),
      'Content-Type', 'application/json'
    ),
    body := '{"hours_back": 24, "generate_images": true}'::jsonb
  );
  $$
);

-- Cleanup stale pipeline runs and stuck queue items every hour
SELECT cron.schedule(
  'cleanup-stale-pipelines',
  '0 * * * *',
  $$
  -- Mark pipeline_runs stuck in 'running' for 30+ min as failed
  UPDATE public.pipeline_runs
  SET status = 'failed',
      completed_at = now(),
      error_message = 'Timed out: stuck in running state for 30+ minutes'
  WHERE status = 'running'
    AND started_at < now() - INTERVAL '30 minutes';

  -- Reset analysis_queue items stuck in 'processing' for 20+ min back to pending
  -- BUG FIX: increased from 10min to 20min to avoid premature reset of slow analyses
  UPDATE public.analysis_queue
  SET status = 'pending',
      processing_started_at = NULL
  WHERE status = 'processing'
    AND processing_started_at < now() - INTERVAL '20 minutes';

  -- Mark queue items that exceeded max_attempts as failed
  UPDATE public.analysis_queue
  SET status = 'failed',
      completed_at = now(),
      last_error = 'Exceeded maximum retry attempts'
  WHERE status = 'pending'
    AND attempts >= max_attempts;

  -- Cleanup completed/skipped queue items older than 7 days
  DELETE FROM public.analysis_queue
  WHERE status IN ('completed', 'skipped')
    AND completed_at < now() - INTERVAL '7 days';
  $$
);
