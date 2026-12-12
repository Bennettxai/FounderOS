-- Fix fn_trigger_analysis_batch to handle missing app.settings gracefully
-- Without this fix, post inserts fail when analysis_queue reaches 5 pending items
-- because current_setting('app.settings.supabase_url') raises an error.

CREATE OR REPLACE FUNCTION public.fn_trigger_analysis_batch()
RETURNS TRIGGER AS $$
DECLARE
  pending_count INT;
  processing_count INT;
  v_url TEXT;
  v_key TEXT;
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
    -- Use current_setting with missing_ok=true to avoid errors
    v_url := current_setting('app.settings.supabase_url', true);
    v_key := current_setting('app.settings.service_role_key', true);

    IF v_url IS NOT NULL AND v_key IS NOT NULL THEN
      PERFORM net.http_post(
        url := v_url || '/functions/v1/analyze-post',
        headers := jsonb_build_object(
          'Authorization', 'Bearer ' || v_key,
          'Content-Type', 'application/json'
        ),
        body := jsonb_build_object('from_queue', true, 'batch_size', 5)
      );
    END IF;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER
SET search_path = '';
