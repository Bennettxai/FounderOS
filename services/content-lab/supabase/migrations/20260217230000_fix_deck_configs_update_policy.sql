-- Fix: Add WITH CHECK to UPDATE policy to prevent user_id reassignment
DROP POLICY IF EXISTS "Users can update own deck configs" ON public.deck_configs;
CREATE POLICY "Users can update own deck configs"
  ON public.deck_configs FOR UPDATE TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

NOTIFY pgrst, 'reload schema';
