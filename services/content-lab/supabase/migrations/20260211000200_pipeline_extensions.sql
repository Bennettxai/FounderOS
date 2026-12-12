-- ============================================================================
-- CINTEL Pipeline Extensions
-- B3: Transcript queue + pipeline step
-- B1: Initial scrape trigger on signal creation
-- B2: Per-signal scrape scheduling
-- B4: Content drop trigger wiring
-- B5: Deduplication
-- B6: Pipeline metrics & health
-- ============================================================================

-- ============================================================================
-- B3: TRANSCRIPT QUEUE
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

CREATE INDEX idx_transcript_queue_pending
  ON public.transcript_queue (queued_at ASC)
  WHERE status = 'pending';

CREATE INDEX idx_transcript_queue_processing
  ON public.transcript_queue (processing_started_at)
  WHERE status = 'processing';

CREATE UNIQUE INDEX idx_transcript_queue_post_active
  ON public.transcript_queue (post_id)
  WHERE status IN ('pending', 'processing');

ALTER TABLE public.transcript_queue ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Allow public read access to transcript_queue"
  ON public.transcript_queue FOR SELECT
  USING (true);

CREATE TRIGGER set_transcript_queue_updated_at
  BEFORE UPDATE ON public.transcript_queue
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- Trigger: queue video posts for transcript fetching before analysis
CREATE OR REPLACE FUNCTION public.fn_queue_video_for_transcript()
RETURNS TRIGGER AS $$
BEGIN
  -- Check if post is from a video platform or has a video URL
  IF (
    NEW.platform IN ('youtube', 'tiktok') OR
    (NEW.post_url IS NOT NULL AND (
      NEW.post_url ILIKE '%youtube.com%' OR
      NEW.post_url ILIKE '%youtu.be%' OR
      NEW.post_url ILIKE '%tiktok.com%' OR
      NEW.post_url ILIKE '%instagram.com/reel%'
    ))
  ) AND (
    -- Only queue if no transcript exists yet
    NEW.transcript IS NULL OR length(NEW.transcript) < 10
  ) THEN
    INSERT INTO public.transcript_queue (post_id)
    VALUES (NEW.id)
    ON CONFLICT DO NOTHING;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

CREATE TRIGGER trg_posts_queue_transcript
  AFTER INSERT ON public.posts
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_queue_video_for_transcript();

-- RPC: atomic claim for transcript queue
CREATE OR REPLACE FUNCTION public.claim_transcript_queue_items(p_batch_size INT DEFAULT 5)
RETURNS SETOF public.transcript_queue AS $$
BEGIN
  RETURN QUERY
  UPDATE public.transcript_queue
  SET
    status = 'processing',
    processing_started_at = now(),
    attempts = attempts + 1
  WHERE id IN (
    SELECT id
    FROM public.transcript_queue
    WHERE status = 'pending'
      AND attempts < max_attempts
      AND queued_at <= now()
    ORDER BY queued_at ASC
    LIMIT p_batch_size
    FOR UPDATE SKIP LOCKED
  )
  RETURNING *;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

-- Cron: drain transcript queue every 5 minutes
SELECT cron.schedule(
  'drain-transcript-queue',
  '*/5 * * * *',
  $$
  SELECT net.http_post(
    url := current_setting('app.settings.supabase_url') || '/functions/v1/fetch-transcript',
    headers := jsonb_build_object(
      'Authorization', 'Bearer ' || current_setting('app.settings.service_role_key'),
      'Content-Type', 'application/json'
    ),
    body := '{"from_queue": true, "batch_size": 5}'::jsonb
  );
  $$
);

-- Cleanup stuck transcript queue items (part of hourly cleanup)
-- Note: Added to existing cleanup job logic via new cron
SELECT cron.schedule(
  'cleanup-transcript-queue',
  '5 * * * *',
  $$
  -- Reset transcript_queue items stuck in 'processing' for 10+ min
  UPDATE public.transcript_queue
  SET status = 'pending',
      processing_started_at = NULL
  WHERE status = 'processing'
    AND processing_started_at < now() - INTERVAL '10 minutes';

  -- Mark exceeded max_attempts as failed
  UPDATE public.transcript_queue
  SET status = 'failed',
      completed_at = now(),
      last_error = 'Exceeded maximum retry attempts'
  WHERE status = 'pending'
    AND attempts >= max_attempts;

  -- Cleanup completed transcript items older than 7 days
  DELETE FROM public.transcript_queue
  WHERE status IN ('completed', 'skipped')
    AND completed_at < now() - INTERVAL '7 days';
  $$
);

-- ============================================================================
-- B1: INITIAL SCRAPE TRIGGER ON SIGNAL CREATION
-- ============================================================================
-- When a new signal_feed is created, auto-trigger the first scrape
-- This fires when Agent 02's create-signal flow inserts into signal_feeds
CREATE OR REPLACE FUNCTION public.fn_trigger_initial_scrape()
RETURNS TRIGGER AS $$
BEGIN
  -- Fire initial scrape for the new feed's signal
  PERFORM net.http_post(
    url := current_setting('app.settings.supabase_url') || '/functions/v1/scrape-trigger',
    headers := jsonb_build_object(
      'Authorization', 'Bearer ' || current_setting('app.settings.service_role_key'),
      'Content-Type', 'application/json'
    ),
    body := jsonb_build_object(
      'signal_id', NEW.signal_id,
      'mode', 'initial',
      'limit_per_creator', 25
    )
  );

  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

-- This trigger depends on Agent 02 creating the signal_feeds table
-- If signal_feeds doesn't exist yet, this will be applied when it does
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'signal_feeds' AND table_schema = 'public') THEN
    EXECUTE '
      CREATE TRIGGER trg_signal_feeds_initial_scrape
        AFTER INSERT ON public.signal_feeds
        FOR EACH ROW
        EXECUTE FUNCTION public.fn_trigger_initial_scrape();
    ';
  ELSE
    RAISE NOTICE 'signal_feeds table not yet created — initial scrape trigger deferred to Agent 02 migration';
  END IF;
END $$;


-- ============================================================================
-- B2: PER-SIGNAL SCRAPE SCHEDULING
-- ============================================================================
-- Add scrape_interval and last_scraped_at if signal_feeds exists
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'signal_feeds' AND table_schema = 'public') THEN
    -- Add columns if they don't exist
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'signal_feeds' AND column_name = 'scrape_interval') THEN
      EXECUTE 'ALTER TABLE public.signal_feeds ADD COLUMN scrape_interval TEXT NOT NULL DEFAULT ''2h'' CHECK (scrape_interval IN (''15min'', ''30min'', ''1h'', ''2h'', ''4h'', ''6h'', ''12h'', ''24h''))';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'signal_feeds' AND column_name = 'last_scraped_at') THEN
      EXECUTE 'ALTER TABLE public.signal_feeds ADD COLUMN last_scraped_at TIMESTAMPTZ';
    END IF;
  ELSE
    RAISE NOTICE 'signal_feeds table not yet created — scheduling columns deferred to Agent 02 migration';
  END IF;
END $$;

-- RPC: Get signals that are due for scraping
CREATE OR REPLACE FUNCTION public.get_signals_due_for_scrape(p_mode TEXT DEFAULT 'all')
RETURNS TABLE (
  signal_id UUID,
  feed_id UUID,
  feed_url TEXT,
  feed_type TEXT,
  scrape_interval TEXT,
  last_scraped_at TIMESTAMPTZ
) AS $$
BEGIN
  -- If signal_feeds doesn't exist yet, return empty
  IF NOT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'signal_feeds' AND table_schema = 'public') THEN
    RETURN;
  END IF;

  RETURN QUERY EXECUTE '
    SELECT
      sf.signal_id,
      sf.id AS feed_id,
      sf.feed_url,
      sf.feed_type,
      sf.scrape_interval,
      sf.last_scraped_at
    FROM public.signal_feeds sf
    JOIN public.signals s ON s.id = sf.signal_id
    WHERE s.is_active = true
      AND (
        sf.last_scraped_at IS NULL
        OR sf.last_scraped_at + (
          CASE sf.scrape_interval
            WHEN ''15min'' THEN INTERVAL ''15 minutes''
            WHEN ''30min'' THEN INTERVAL ''30 minutes''
            WHEN ''1h''   THEN INTERVAL ''1 hour''
            WHEN ''2h''   THEN INTERVAL ''2 hours''
            WHEN ''4h''   THEN INTERVAL ''4 hours''
            WHEN ''6h''   THEN INTERVAL ''6 hours''
            WHEN ''12h''  THEN INTERVAL ''12 hours''
            WHEN ''24h''  THEN INTERVAL ''24 hours''
            ELSE INTERVAL ''2 hours''
          END
        ) < now()
      )
      AND ($1 = ''all'' OR sf.feed_type = $1)
    ORDER BY sf.last_scraped_at ASC NULLS FIRST
  ' USING p_mode;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;


-- ============================================================================
-- B4: CONTENT DROP TRIGGER WIRING
-- ============================================================================
-- Add 'content_drop' as valid pipeline_type
ALTER TABLE public.pipeline_runs
  DROP CONSTRAINT IF EXISTS pipeline_runs_pipeline_type_check;

ALTER TABLE public.pipeline_runs
  ADD CONSTRAINT pipeline_runs_pipeline_type_check
  CHECK (pipeline_type IN (
    'rss_collection', 'apify_collection', 'youtube_collection',
    'analysis_batch', 'intelligence_report', 'daily_report',
    'data_source_sync', 'content_drop', 'transcript_fetch'
  ));

-- Daily content drop generation at 3 PM UTC
SELECT cron.schedule(
  'daily-content-drop',
  '0 15 * * *',
  $$
  -- Check if a drop already exists for today (idempotency)
  DO $inner$
  DECLARE
    existing_count INT;
  BEGIN
    IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'content_drops' AND table_schema = 'public') THEN
      EXECUTE 'SELECT count(*) FROM public.content_drops WHERE drop_date = CURRENT_DATE' INTO existing_count;
      IF existing_count > 0 THEN
        RAISE NOTICE 'Content drop already exists for today, skipping';
        RETURN;
      END IF;
    END IF;

    PERFORM net.http_post(
      url := current_setting('app.settings.supabase_url') || '/functions/v1/generate-content-drop',
      headers := jsonb_build_object(
        'Authorization', 'Bearer ' || current_setting('app.settings.service_role_key'),
        'Content-Type', 'application/json'
      ),
      body := jsonb_build_object('hours_back', 24)
    );
  END $inner$;
  $$
);

-- Threshold trigger: auto-fire content drop if 50+ posts analyzed in last 4 hours
CREATE OR REPLACE FUNCTION public.fn_check_content_drop_threshold()
RETURNS TRIGGER AS $$
DECLARE
  recent_analyzed INT;
  drop_exists BOOLEAN;
BEGIN
  -- Only check on analysis completion
  IF NEW.status != 'completed' OR OLD.status = 'completed' THEN
    RETURN NEW;
  END IF;

  -- Advisory lock to prevent concurrent checks
  IF NOT pg_try_advisory_xact_lock(hashtext('content_drop_threshold')) THEN
    RETURN NEW;
  END IF;

  -- Count recently analyzed posts
  SELECT count(*) INTO recent_analyzed
  FROM public.analysis_queue
  WHERE status = 'completed'
    AND completed_at > now() - INTERVAL '4 hours';

  -- Check if drop already exists for today
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'content_drops' AND table_schema = 'public') THEN
    EXECUTE 'SELECT EXISTS(SELECT 1 FROM public.content_drops WHERE drop_date = CURRENT_DATE)' INTO drop_exists;
  ELSE
    drop_exists := false;
  END IF;

  -- If threshold met and no drop today, fire
  IF recent_analyzed >= 50 AND NOT drop_exists THEN
    PERFORM net.http_post(
      url := current_setting('app.settings.supabase_url') || '/functions/v1/generate-content-drop',
      headers := jsonb_build_object(
        'Authorization', 'Bearer ' || current_setting('app.settings.service_role_key'),
        'Content-Type', 'application/json'
      ),
      body := jsonb_build_object('hours_back', 4, 'trigger', 'threshold')
    );
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

CREATE TRIGGER trg_analysis_queue_content_drop_threshold
  AFTER UPDATE OF status ON public.analysis_queue
  FOR EACH ROW
  WHEN (NEW.status = 'completed')
  EXECUTE FUNCTION public.fn_check_content_drop_threshold();


-- ============================================================================
-- B5: DEDUPLICATION
-- ============================================================================
-- Ensure UNIQUE on post_url (may already exist via upsert onConflict, but make explicit)
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE tablename = 'posts' AND indexname = 'idx_posts_post_url_unique'
  ) THEN
    -- Check if post_url already has a unique constraint
    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint c
      JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY(c.conkey)
      WHERE c.conrelid = 'public.posts'::regclass
        AND c.contype = 'u'
        AND a.attname = 'post_url'
    ) THEN
      CREATE UNIQUE INDEX idx_posts_post_url_unique ON public.posts (post_url) WHERE post_url IS NOT NULL;
    END IF;
  END IF;
END $$;

-- Content hash column for detecting edits vs true duplicates
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'posts' AND column_name = 'content_hash' AND table_schema = 'public'
  ) THEN
    ALTER TABLE public.posts ADD COLUMN content_hash TEXT;
    CREATE INDEX idx_posts_content_hash ON public.posts (content_hash) WHERE content_hash IS NOT NULL;
  END IF;
END $$;

-- Function to compute content hash
CREATE OR REPLACE FUNCTION public.fn_compute_content_hash()
RETURNS TRIGGER AS $$
BEGIN
  NEW.content_hash := md5(COALESCE(NEW.caption, '') || '|' || COALESCE(NEW.transcript, ''));
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_posts_content_hash
  BEFORE INSERT OR UPDATE OF caption, transcript ON public.posts
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_compute_content_hash();

-- Modify analysis queue trigger to skip posts with existing analysis (unless content changed)
CREATE OR REPLACE FUNCTION public.fn_queue_post_for_analysis()
RETURNS TRIGGER AS $$
BEGIN
  -- Only queue if the post has meaningful content
  IF (
    (NEW.caption IS NOT NULL AND length(NEW.caption) > 10) OR
    (NEW.transcript IS NOT NULL AND length(NEW.transcript) > 10)
  ) THEN
    -- B5: Dedup — skip if already analyzed and content hasn't changed
    IF TG_OP = 'UPDATE' THEN
      IF EXISTS (
        SELECT 1 FROM public.content_analysis ca
        WHERE ca.post_id = NEW.id
      ) AND OLD.content_hash IS NOT DISTINCT FROM NEW.content_hash THEN
        -- Already analyzed with same content, no need to re-queue
        RETURN NEW;
      END IF;
    END IF;

    -- Insert into queue, skip if already queued (pending/processing)
    INSERT INTO public.analysis_queue (post_id, priority)
    VALUES (NEW.id, COALESCE(NEW.viral_score, 0))
    ON CONFLICT DO NOTHING;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;


-- ============================================================================
-- B6: PIPELINE METRICS & HEALTH
-- ============================================================================
-- Add metrics columns to pipeline_runs
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'pipeline_runs' AND column_name = 'duration_ms' AND table_schema = 'public'
  ) THEN
    ALTER TABLE public.pipeline_runs ADD COLUMN duration_ms INT;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'pipeline_runs' AND column_name = 'items_skipped' AND table_schema = 'public'
  ) THEN
    ALTER TABLE public.pipeline_runs ADD COLUMN items_skipped INT DEFAULT 0;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'pipeline_runs' AND column_name = 'error_details' AND table_schema = 'public'
  ) THEN
    ALTER TABLE public.pipeline_runs ADD COLUMN error_details JSONB;
  END IF;
END $$;

-- RPC: Get comprehensive pipeline health metrics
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
  -- Posts scraped last 24h
  SELECT count(*) INTO posts_24h
  FROM public.posts
  WHERE created_at > now() - INTERVAL '24 hours';

  -- Posts analyzed last 24h
  SELECT count(*) INTO analyzed_24h
  FROM public.content_analysis
  WHERE analyzed_at > now() - INTERVAL '24 hours';

  -- Analysis queue depth + oldest item
  SELECT count(*), min(queued_at) INTO queue_depth, oldest_queue_item
  FROM public.analysis_queue
  WHERE status IN ('pending', 'processing');

  -- Transcript queue depth
  SELECT count(*) INTO transcript_depth
  FROM public.transcript_queue
  WHERE status IN ('pending', 'processing');

  -- Failed jobs last 24h
  SELECT count(*) INTO failed_24h
  FROM public.pipeline_runs
  WHERE status = 'failed'
    AND started_at > now() - INTERVAL '24 hours';

  -- Average analysis latency (from pipeline_runs)
  SELECT avg(duration_ms) INTO avg_latency_ms
  FROM public.pipeline_runs
  WHERE pipeline_type = 'analysis_batch'
    AND status IN ('completed', 'partial')
    AND started_at > now() - INTERVAL '24 hours'
    AND duration_ms IS NOT NULL;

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
