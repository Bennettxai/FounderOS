-- Create the claim_analysis_queue_items function used by analyze-post edge function
CREATE OR REPLACE FUNCTION public.claim_analysis_queue_items(p_batch_size integer DEFAULT 5)
RETURNS SETOF public.analysis_queue
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  RETURN QUERY
  UPDATE public.analysis_queue
  SET
    status = 'processing',
    processing_started_at = now(),
    attempts = attempts + 1
  WHERE id IN (
    SELECT aq.id
    FROM public.analysis_queue aq
    WHERE aq.status = 'pending'
      AND aq.attempts < aq.max_attempts
      AND aq.queued_at <= now()
    ORDER BY aq.priority DESC, aq.queued_at ASC
    FOR UPDATE SKIP LOCKED
    LIMIT p_batch_size
  )
  RETURNING *;
END;
$$;