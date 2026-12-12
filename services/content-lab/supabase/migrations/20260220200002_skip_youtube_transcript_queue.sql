-- Skip YouTube posts from transcript_queue since enrich-post handles
-- YouTube transcripts via youtubei.js (free, no API key needed).
--
-- The enrichment_queue + enrich-post pipeline now handles:
--   YouTube: transcript, metrics, comments, thumbnails via youtubei.js
--   Other platforms: metrics via Apify PPR
--
-- This keeps transcript_queue for TikTok and Instagram Reels only,
-- where Apify PPR may not return transcript data.

CREATE OR REPLACE FUNCTION public.fn_queue_video_for_transcript()
RETURNS TRIGGER AS $$
BEGIN
  -- Skip YouTube — handled by enrichment_queue + enrich-post (youtubei.js)
  IF (
    NEW.platform = 'youtube' OR
    (NEW.post_url IS NOT NULL AND (
      NEW.post_url ILIKE '%youtube.com%' OR
      NEW.post_url ILIKE '%youtu.be%'
    ))
  ) THEN
    RETURN NEW;
  END IF;

  -- Queue TikTok and Instagram Reels that still need transcripts
  IF (
    NEW.platform IN ('tiktok', 'instagram') OR
    (NEW.post_url IS NOT NULL AND (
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
