-- Fix queue triggers to pass workspace_id from the post
-- Without this, service-role inserts (from scrape-trigger) fail with NOT NULL violation
-- because current_workspace_id() returns NULL when there's no authenticated user context.

-- Fix analysis_queue trigger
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
    INSERT INTO public.analysis_queue (post_id, priority, workspace_id)
    VALUES (NEW.id, COALESCE(NEW.viral_score, 0), NEW.workspace_id)
    ON CONFLICT DO NOTHING;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER
SET search_path = '';

-- Fix transcript_queue trigger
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
    INSERT INTO public.transcript_queue (post_id, workspace_id)
    VALUES (NEW.id, NEW.workspace_id)
    ON CONFLICT DO NOTHING;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER
SET search_path = '';
