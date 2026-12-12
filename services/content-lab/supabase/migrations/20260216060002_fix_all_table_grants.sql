-- ============================================================================
-- Fix missing GRANT statements for ALL public tables
--
-- Root cause: Migrations created tables with RLS policies but never GRANT'd
-- access to PostgREST roles (anon, authenticated, service_role).
-- Without GRANTs, the Supabase JS client gets "permission denied" on every query.
-- RLS policies still control row-level access after the GRANT.
-- ============================================================================

-- Service role needs full access to all tables (bypasses RLS)
DO $$
DECLARE
  tbl TEXT;
BEGIN
  FOR tbl IN
    SELECT tablename FROM pg_tables WHERE schemaname = 'public'
  LOOP
    EXECUTE format('GRANT ALL ON public.%I TO service_role', tbl);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO authenticated', tbl);
    EXECUTE format('GRANT SELECT ON public.%I TO anon', tbl);
  END LOOP;
END $$;

-- Also grant usage on all sequences (needed for INSERT with serial/identity columns)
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

-- Grant execute on all functions in public schema
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO authenticated;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO service_role;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO anon;

-- Ensure default privileges for future tables
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO anon;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO service_role;
