-- Fix captured_posts: restrict SELECT to only the user's own captured posts
-- First drop the existing overly-permissive SELECT policy if any
DO $$
BEGIN
  -- Drop any existing SELECT policies on captured_posts
  IF EXISTS (
    SELECT 1 FROM pg_policies WHERE tablename = 'captured_posts' AND schemaname = 'public' AND cmd = 'SELECT'
  ) THEN
    EXECUTE (
      SELECT string_agg('DROP POLICY IF EXISTS ' || quote_ident(policyname) || ' ON public.captured_posts;', ' ')
      FROM pg_policies WHERE tablename = 'captured_posts' AND schemaname = 'public' AND cmd = 'SELECT'
    );
  END IF;
END $$;

-- Create restrictive SELECT policy: users can only see their own captured posts
CREATE POLICY "Users can view their own captured posts"
ON public.captured_posts
FOR SELECT
TO authenticated
USING (auth.uid() = captured_by);

-- Also allow anon/public to see posts with no captured_by (unclaimed posts)
CREATE POLICY "Anyone can view unclaimed captured posts"
ON public.captured_posts
FOR SELECT
USING (captured_by IS NULL);