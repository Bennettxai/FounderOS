-- Fix captured_posts privacy: remove public SELECT and restrict reads to owner only
DO $$
DECLARE
  pol record;
BEGIN
  FOR pol IN
    SELECT policyname
    FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'captured_posts'
      AND cmd = 'SELECT'
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.captured_posts;', pol.policyname);
  END LOOP;
END $$;

ALTER TABLE public.captured_posts ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Users can view their own captured posts"
ON public.captured_posts
FOR SELECT
TO authenticated
USING (auth.uid() = captured_by);
