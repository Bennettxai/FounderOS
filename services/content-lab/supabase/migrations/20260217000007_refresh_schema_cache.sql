-- Force PostgREST to reload its schema cache.
-- This ensures newly created tables (workspaces, workspace_members, etc.)
-- are available via the REST API even if they were created after PostgREST started.
NOTIFY pgrst, 'reload schema';

-- Re-grant permissions to be absolutely sure (idempotent)
DO $$
DECLARE
  tbl TEXT;
BEGIN
  FOR tbl IN
    SELECT tablename FROM pg_tables WHERE schemaname = 'public'
  LOOP
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO authenticated', tbl);
    EXECUTE format('GRANT SELECT ON public.%I TO anon', tbl);
    EXECUTE format('GRANT ALL ON public.%I TO service_role', tbl);
  END LOOP;
END $$;

-- Grant sequences too
DO $$
DECLARE
  seq TEXT;
BEGIN
  FOR seq IN
    SELECT sequence_name FROM information_schema.sequences WHERE sequence_schema = 'public'
  LOOP
    EXECUTE format('GRANT USAGE, SELECT ON SEQUENCE public.%I TO authenticated', seq);
    EXECUTE format('GRANT USAGE, SELECT ON SEQUENCE public.%I TO service_role', seq);
  END LOOP;
END $$;

GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO authenticated;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO service_role;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO anon;
