-- Staged AI Analysis: 3-stage pipeline (content → audience → synthesis)
-- Each stage consumes 1 credit. Free plan gets full analysis (no tier gating).
-- Stage 1: Content analysis (caption + transcript) — existing behavior, now universal
-- Stage 2: Audience analysis (top comments) — NEW
-- Stage 3: Synthesis (combine Stage 1 + Stage 2) — NEW

-- 1. Add top_comments JSONB to posts (stores fetched comment data for analysis)
ALTER TABLE public.posts
  ADD COLUMN IF NOT EXISTS top_comments JSONB DEFAULT NULL;

COMMENT ON COLUMN public.posts.top_comments IS 'Top comments fetched during enrichment, used for Stage 2 audience analysis';

-- 2. Add Stage 2 (audience) columns to content_analysis
ALTER TABLE public.content_analysis
  ADD COLUMN IF NOT EXISTS audience_sentiment TEXT DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS audience_themes TEXT[] DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS audience_pain_points TEXT[] DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS audience_questions TEXT[] DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS notable_quotes JSONB DEFAULT NULL;

COMMENT ON COLUMN public.content_analysis.audience_sentiment IS 'Stage 2: Overall audience sentiment from comments';
COMMENT ON COLUMN public.content_analysis.audience_themes IS 'Stage 2: Recurring themes in comments';
COMMENT ON COLUMN public.content_analysis.audience_pain_points IS 'Stage 2: Pain points expressed by audience';
COMMENT ON COLUMN public.content_analysis.audience_questions IS 'Stage 2: Questions asked by audience';
COMMENT ON COLUMN public.content_analysis.notable_quotes IS 'Stage 2: Notable/high-engagement quotes from comments';

-- 3. Add Stage 3 (synthesis) columns to content_analysis
ALTER TABLE public.content_analysis
  ADD COLUMN IF NOT EXISTS synthesis_summary TEXT DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS performance_factors TEXT[] DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS actionable_takeaways TEXT[] DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS content_audience_fit TEXT DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS analysis_stages_completed INTEGER DEFAULT 0;

COMMENT ON COLUMN public.content_analysis.synthesis_summary IS 'Stage 3: Combined analysis of content + audience data';
COMMENT ON COLUMN public.content_analysis.performance_factors IS 'Stage 3: Factors explaining why this content performed';
COMMENT ON COLUMN public.content_analysis.actionable_takeaways IS 'Stage 3: Concrete actionable insights for content creators';
COMMENT ON COLUMN public.content_analysis.content_audience_fit IS 'Stage 3: How well content matched audience expectations';
COMMENT ON COLUMN public.content_analysis.analysis_stages_completed IS 'Bitmask: 1=content, 2=audience, 4=synthesis (7=all)';

-- 4. Update analysis queue trigger to also fire on top_comments changes
-- Drop all known trigger name variants (consolidated schema used different names)
DROP TRIGGER IF EXISTS trg_queue_post_for_analysis ON public.posts;
DROP TRIGGER IF EXISTS trg_queue_post_for_analysis_insert ON public.posts;
DROP TRIGGER IF EXISTS trg_queue_post_for_analysis_update ON public.posts;
DROP TRIGGER IF EXISTS trg_posts_queue_analysis_insert ON public.posts;
DROP TRIGGER IF EXISTS trg_posts_queue_analysis_update ON public.posts;

-- Rebuild trigger function: now includes top_comments in re-analysis check
CREATE OR REPLACE FUNCTION public.fn_queue_post_for_analysis()
RETURNS TRIGGER AS $$
BEGIN
  -- Require meaningful content: caption or transcript must exist
  IF (
    (NEW.caption IS NOT NULL AND length(NEW.caption) > 10) OR
    (NEW.transcript IS NOT NULL AND length(NEW.transcript) > 10)
  ) THEN
    -- On UPDATE, skip if content hasn't changed (dedup via content_hash)
    IF TG_OP = 'UPDATE' THEN
      IF EXISTS (
        SELECT 1 FROM public.content_analysis ca WHERE ca.post_id = NEW.id
      ) AND OLD.content_hash IS NOT DISTINCT FROM NEW.content_hash
        AND OLD.top_comments IS NOT DISTINCT FROM NEW.top_comments THEN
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

-- Re-create triggers: INSERT + UPDATE OF caption, transcript, top_comments
CREATE TRIGGER trg_queue_post_for_analysis_insert
  AFTER INSERT ON public.posts
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_queue_post_for_analysis();

CREATE TRIGGER trg_queue_post_for_analysis_update
  AFTER UPDATE OF caption, transcript, top_comments ON public.posts
  FOR EACH ROW
  WHEN (
    OLD.caption IS DISTINCT FROM NEW.caption OR
    OLD.transcript IS DISTINCT FROM NEW.transcript OR
    OLD.top_comments IS DISTINCT FROM NEW.top_comments
  )
  EXECUTE FUNCTION public.fn_queue_post_for_analysis();
