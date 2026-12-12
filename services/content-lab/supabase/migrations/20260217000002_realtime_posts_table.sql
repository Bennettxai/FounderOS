-- ============================================================================
-- CINTEL Sprint 02: Add posts to Realtime Publication
-- Agent ALPHA | Task 4
-- Enable Supabase Realtime on posts table for live feed updates
-- ============================================================================

-- Add posts table to the supabase_realtime publication
-- This enables live UI updates in FeedView when new posts arrive
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND tablename = 'posts'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.posts;
  END IF;
END $$;
