-- Enrichment queue: processes posts that need platform-specific data
-- (metrics, transcripts, comments, thumbnails) after RSS discovery
--
-- YouTube: uses youtubei.js (free, no API key)
-- Other platforms: Apify PPR actors (later)

-- 1. Create enrichment_queue table
CREATE TABLE IF NOT EXISTS public.enrichment_queue (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  post_id UUID NOT NULL REFERENCES public.posts(id) ON DELETE CASCADE,
  workspace_id UUID REFERENCES public.workspaces(id) ON DELETE CASCADE,
  platform TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'processing', 'completed', 'failed', 'skipped')),
  attempts INT NOT NULL DEFAULT 0,
  max_attempts INT NOT NULL DEFAULT 3,
  last_error TEXT,
  queued_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  processing_started_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT enrichment_queue_post_id_key UNIQUE (post_id)
);

CREATE INDEX IF NOT EXISTS idx_enrichment_queue_status_queued
  ON public.enrichment_queue (status, queued_at)
  WHERE status = 'pending';

-- RLS: service role only (cron + edge functions)
ALTER TABLE public.enrichment_queue ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Service role full access on enrichment_queue"
  ON public.enrichment_queue
  FOR ALL
  USING (true)
  WITH CHECK (true);

-- Grant access
GRANT ALL ON public.enrichment_queue TO authenticated;
GRANT ALL ON public.enrichment_queue TO service_role;

-- 2. Auto-queue trigger: fires on INSERT to posts when enrichment data is missing
CREATE OR REPLACE FUNCTION public.fn_queue_post_for_enrichment()
RETURNS TRIGGER AS $$
BEGIN
  -- Queue if post has no engagement data (views = 0 and no external_id)
  -- This indicates the post came from RSS and needs platform enrichment
  IF (
    (NEW.views IS NULL OR NEW.views = 0) AND
    (NEW.external_id IS NULL OR NEW.external_id = '')
  ) THEN
    INSERT INTO public.enrichment_queue (post_id, workspace_id, platform)
    VALUES (NEW.id, NEW.workspace_id, NEW.platform)
    ON CONFLICT (post_id) DO NOTHING;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER
SET search_path = '';

CREATE TRIGGER trg_queue_post_for_enrichment
  AFTER INSERT ON public.posts
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_queue_post_for_enrichment();

-- 3. Atomic claim function (same pattern as analysis_queue and transcript_queue)
CREATE OR REPLACE FUNCTION public.claim_enrichment_queue_items(
  p_batch_size INT DEFAULT 10
)
RETURNS SETOF public.enrichment_queue
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  RETURN QUERY
  UPDATE public.enrichment_queue
  SET
    status = 'processing',
    processing_started_at = now(),
    attempts = attempts + 1
  WHERE id IN (
    SELECT eq.id
    FROM public.enrichment_queue eq
    WHERE eq.status = 'pending'
      AND eq.attempts < eq.max_attempts
      AND eq.queued_at <= now()
    ORDER BY eq.queued_at ASC
    LIMIT p_batch_size
    FOR UPDATE SKIP LOCKED
  )
  RETURNING *;
END;
$$;

-- 4. Cron: drain enrichment queue every 10 minutes
SELECT cron.schedule(
  'drain-enrichment-queue',
  '*/10 * * * *',
  $$
  SELECT net.http_post(
    url := current_setting('app.settings.supabase_url') || '/functions/v1/enrich-post',
    headers := jsonb_build_object(
      'Authorization', 'Bearer ' || current_setting('app.settings.service_role_key'),
      'Content-Type', 'application/json'
    ),
    body := '{"from_queue": true, "batch_size": 10}'::jsonb
  );
  $$
);

-- 5. Cron: cleanup stuck/old enrichment items (hourly at :10)
SELECT cron.schedule(
  'cleanup-enrichment-queue',
  '10 * * * *',
  $$
  -- Reset items stuck in processing for 10+ minutes
  UPDATE public.enrichment_queue
  SET status = 'pending', processing_started_at = NULL
  WHERE status = 'processing'
    AND processing_started_at < now() - INTERVAL '10 minutes';

  -- Mark items exceeding max_attempts as failed
  UPDATE public.enrichment_queue
  SET status = 'failed', completed_at = now()
  WHERE status = 'pending'
    AND attempts >= max_attempts;

  -- Delete completed/skipped items older than 7 days
  DELETE FROM public.enrichment_queue
  WHERE status IN ('completed', 'skipped', 'failed')
    AND completed_at < now() - INTERVAL '7 days';
  $$
);
