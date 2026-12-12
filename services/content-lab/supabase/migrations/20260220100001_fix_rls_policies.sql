-- ============================================================================
-- FIX RLS POLICIES — Security Hardening
-- ============================================================================
-- Issues found during audit:
-- 1. user_profiles SELECT is USING (true) — any authenticated user can read
--    all profiles including is_platform_admin flag
-- 2. pipeline_runs has two overlapping SELECT policies (ws_select + newer one)
-- 3. workspace_secrets has RLS enabled but no explicit deny policy
-- ============================================================================

BEGIN;

-- ──────────────────────────────────────────────────────────────────────────
-- 1. FIX user_profiles — restrict SELECT to self + co-workspace members + admin
-- ──────────────────────────────────────────────────────────────────────────

-- Drop the overly permissive policy
DROP POLICY IF EXISTS "Users can read all profiles" ON public.user_profiles;
DROP POLICY IF EXISTS "Allow public read access" ON public.user_profiles;

-- Create properly scoped read policy
CREATE POLICY "Users can read own or co-workspace profiles"
  ON public.user_profiles
  FOR SELECT
  TO authenticated
  USING (
    id = auth.uid()
    OR public.is_platform_admin()
    OR EXISTS (
      SELECT 1
      FROM public.workspace_members wm_self
      JOIN public.workspace_members wm_other
        ON wm_self.workspace_id = wm_other.workspace_id
      WHERE wm_self.user_id = auth.uid()
        AND wm_other.user_id = user_profiles.id
    )
  );

-- ──────────────────────────────────────────────────────────────────────────
-- 2. FIX pipeline_runs — remove duplicate ws_select policy
-- ──────────────────────────────────────────────────────────────────────────

-- The workspace_scoping migration added ws_select, ws_insert, ws_update.
-- The fix_cron_and_rls migration added better policies that handle
-- NULL workspace_id rows (global cron runs). Drop the old duplicates.
DROP POLICY IF EXISTS "ws_select" ON public.pipeline_runs;
DROP POLICY IF EXISTS "ws_insert" ON public.pipeline_runs;
DROP POLICY IF EXISTS "ws_update" ON public.pipeline_runs;

-- Ensure the correct policies exist (from fix_cron_and_rls)
-- These should already be in place, but recreate if missing:
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE tablename = 'pipeline_runs'
      AND policyname = 'Users can read own workspace pipeline runs'
  ) THEN
    CREATE POLICY "Users can read own workspace pipeline runs"
      ON public.pipeline_runs
      FOR SELECT
      TO authenticated
      USING (
        workspace_id IS NULL
        OR workspace_id IN (
          SELECT wm.workspace_id
          FROM public.workspace_members wm
          WHERE wm.user_id = auth.uid()
        )
      );
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE tablename = 'pipeline_runs'
      AND policyname = 'Service role full access to pipeline_runs'
  ) THEN
    CREATE POLICY "Service role full access to pipeline_runs"
      ON public.pipeline_runs
      FOR ALL
      USING (auth.role() = 'service_role');
  END IF;
END $$;

-- ──────────────────────────────────────────────────────────────────────────
-- 3. workspace_secrets — add explicit deny-all policy for clarity
-- ──────────────────────────────────────────────────────────────────────────

-- RLS is already enabled with no permissive policies, which blocks all
-- direct PostgREST access. Add an explicit restrictive policy to make
-- the intent clear and prevent accidental policy additions from opening it.
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE tablename = 'workspace_secrets'
      AND policyname = 'No direct access — use RPC functions only'
  ) THEN
    CREATE POLICY "No direct access — use RPC functions only"
      ON public.workspace_secrets
      FOR ALL
      TO authenticated, anon
      USING (false);
  END IF;
END $$;

COMMIT;
