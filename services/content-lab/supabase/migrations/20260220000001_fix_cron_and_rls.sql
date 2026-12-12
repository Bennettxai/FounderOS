-- Migration: fix_cron_and_rls
-- Fixes:
--   1. Cron schedule collision between daily-intelligence-report and daily-content-drop
--   2. Adds 'feed_coordinator' to pipeline_runs CHECK constraint
--   3. Restricts pipeline_runs RLS (was USING(true), leaked cross-workspace data)
--   4. Hardens record_feed_failure RPC with explicit table name validation
--   5. Hardens record_feed_success RPC with explicit table name validation

-- ─────────────────────────────────────────────────────────────────────────────
-- 1. Fix cron schedule collision: stagger daily-content-drop by 30 minutes
--    daily-intelligence-report fires at 0 15 * * * (3:00 PM)
--    daily-content-drop was also 0 15 * * * — now moved to 3:30 PM
-- ─────────────────────────────────────────────────────────────────────────────
DO $$ BEGIN
  PERFORM cron.unschedule('daily-content-drop');
EXCEPTION WHEN OTHERS THEN
  -- Job doesn't exist yet, nothing to unschedule
  NULL;
END $$;

SELECT cron.schedule(
  'daily-content-drop',
  '30 15 * * *',
  $$
  SELECT net.http_post(
    url := current_setting('app.settings.supabase_url') || '/functions/v1/generate-content-drop',
    headers := jsonb_build_object(
      'Authorization', 'Bearer ' || current_setting('app.settings.service_role_key'),
      'Content-Type', 'application/json'
    ),
    body := '{}'::jsonb
  );
  $$
);

-- ─────────────────────────────────────────────────────────────────────────────
-- 2. Add 'feed_coordinator' to pipeline_runs allowed types
-- ─────────────────────────────────────────────────────────────────────────────
ALTER TABLE public.pipeline_runs DROP CONSTRAINT IF EXISTS pipeline_runs_pipeline_type_check;
ALTER TABLE public.pipeline_runs ADD CONSTRAINT pipeline_runs_pipeline_type_check
  CHECK (pipeline_type IN (
    'rss_collection', 'apify_collection', 'youtube_collection',
    'analysis_batch', 'intelligence_report', 'daily_report',
    'data_source_sync', 'feed_coordinator'
  ));

-- ─────────────────────────────────────────────────────────────────────────────
-- 3. Restrict pipeline_runs RLS to workspace-scoped access
--    Previous policy used USING(true) which leaked cross-workspace data.
-- ─────────────────────────────────────────────────────────────────────────────
DROP POLICY IF EXISTS "Allow public read access to pipeline_runs" ON public.pipeline_runs;

-- Add workspace_id column if not present
DO $$ BEGIN
  ALTER TABLE public.pipeline_runs ADD COLUMN workspace_id UUID REFERENCES public.workspaces(id);
EXCEPTION WHEN duplicate_column THEN NULL;
END $$;

-- Users can read pipeline runs for their own workspaces, plus global cron runs (workspace_id IS NULL)
CREATE POLICY "Users can read own workspace pipeline runs"
  ON public.pipeline_runs FOR SELECT
  USING (
    workspace_id IS NULL  -- Global cron-triggered runs visible to all authenticated users
    OR workspace_id IN (
      SELECT wm.workspace_id FROM public.workspace_members wm
      WHERE wm.user_id = auth.uid()
    )
  );

-- Service role retains full access for background workers and edge functions
CREATE POLICY "Service role full access to pipeline_runs"
  ON public.pipeline_runs FOR ALL
  USING (auth.role() = 'service_role')
  WITH CHECK (auth.role() = 'service_role');

-- ─────────────────────────────────────────────────────────────────────────────
-- 4. Harden record_feed_failure: reject invalid table names explicitly
--    Prevents dynamic SQL injection via the p_table parameter.
-- ─────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.record_feed_failure(
  p_feed_id UUID,
  p_table TEXT,
  p_error TEXT
) RETURNS BOOLEAN AS $$
DECLARE
  v_error_count INT;
  v_was_disabled BOOLEAN := FALSE;
BEGIN
  IF p_table NOT IN ('rss_sources', 'signal_feeds') THEN
    RAISE EXCEPTION 'Invalid table name: %', p_table;
  END IF;

  IF p_table = 'rss_sources' THEN
    UPDATE public.rss_sources
    SET error_count = COALESCE(error_count, 0) + 1,
        last_error = p_error,
        last_error_at = now(),
        updated_at = now()
    WHERE id = p_feed_id
    RETURNING error_count INTO v_error_count;

    IF v_error_count >= 5 THEN
      UPDATE public.rss_sources SET is_active = FALSE WHERE id = p_feed_id;
      v_was_disabled := TRUE;
    END IF;
  ELSIF p_table = 'signal_feeds' THEN
    UPDATE public.signal_feeds
    SET error_count = COALESCE(error_count, 0) + 1,
        last_error = p_error,
        last_error_at = now(),
        updated_at = now()
    WHERE id = p_feed_id
    RETURNING error_count INTO v_error_count;

    IF v_error_count >= 5 THEN
      UPDATE public.signal_feeds SET is_active = FALSE WHERE id = p_feed_id;
      v_was_disabled := TRUE;
    END IF;
  END IF;

  RETURN v_was_disabled;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

-- ─────────────────────────────────────────────────────────────────────────────
-- 5. Harden record_feed_success: reject invalid table names explicitly
-- ─────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.record_feed_success(
  p_feed_id UUID,
  p_table TEXT,
  p_etag TEXT DEFAULT NULL,
  p_last_modified TEXT DEFAULT NULL
) RETURNS VOID AS $$
BEGIN
  IF p_table NOT IN ('rss_sources', 'signal_feeds') THEN
    RAISE EXCEPTION 'Invalid table name: %', p_table;
  END IF;

  IF p_table = 'rss_sources' THEN
    UPDATE public.rss_sources
    SET error_count = 0,
        last_error = NULL,
        last_error_at = NULL,
        last_fetched_at = now(),
        etag = COALESCE(p_etag, etag),
        last_modified_header = COALESCE(p_last_modified, last_modified_header),
        updated_at = now()
    WHERE id = p_feed_id;
  ELSIF p_table = 'signal_feeds' THEN
    UPDATE public.signal_feeds
    SET error_count = 0,
        last_error = NULL,
        last_error_at = NULL,
        last_scraped_at = now(),
        etag = COALESCE(p_etag, etag),
        last_modified_header = COALESCE(p_last_modified, last_modified_header),
        updated_at = now()
    WHERE id = p_feed_id;
  END IF;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;
