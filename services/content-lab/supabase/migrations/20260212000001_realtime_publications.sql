-- ============================================================================
-- CINTEL Realtime Publications
-- Add tables to supabase_realtime publication for live UI updates
-- ============================================================================

-- Add new tables to the supabase_realtime publication
-- (posts, creators, scrape_jobs are likely already published)
DO $$
BEGIN
  -- content_drops: live content drop notifications
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND tablename = 'content_drops'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.content_drops;
  END IF;

  -- signal_scores: live score updates
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND tablename = 'signal_scores'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.signal_scores;
  END IF;

  -- signals: live signal list updates
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND tablename = 'signals'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.signals;
  END IF;

  -- content_analysis: live analysis badge updates
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND tablename = 'content_analysis'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.content_analysis;
  END IF;

  -- pipeline_runs: pipeline status bar updates
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND tablename = 'pipeline_runs'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.pipeline_runs;
  END IF;

  -- analysis_queue: queue depth counter
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND tablename = 'analysis_queue'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.analysis_queue;
  END IF;

  -- transcript_queue: transcript processing status
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND tablename = 'transcript_queue'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.transcript_queue;
  END IF;
END $$;
