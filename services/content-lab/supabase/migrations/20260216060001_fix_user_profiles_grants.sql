-- ============================================================================
-- Fix user_profiles table permissions
-- The table was created without GRANT statements, making it inaccessible
-- through the Supabase PostgREST API.
-- ============================================================================

-- Grant access to PostgREST roles
GRANT SELECT, INSERT, UPDATE ON public.user_profiles TO authenticated;
GRANT SELECT ON public.user_profiles TO anon;
GRANT ALL ON public.user_profiles TO service_role;

-- Ensure Roberto is platform admin (re-run, idempotent)
DO $$
DECLARE
  v_roberto_id UUID;
BEGIN
  SELECT id INTO v_roberto_id
  FROM auth.users
  WHERE email = 'roberto@lunivate.com'
  LIMIT 1;

  IF v_roberto_id IS NOT NULL THEN
    UPDATE public.user_profiles
    SET is_platform_admin = true
    WHERE id = v_roberto_id;

    RAISE NOTICE 'Set is_platform_admin=true for roberto (%)' , v_roberto_id;
  ELSE
    RAISE NOTICE 'roberto@lunivate.com not found in auth.users';
  END IF;
END $$;
