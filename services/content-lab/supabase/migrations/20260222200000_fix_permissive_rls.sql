-- =============================================================================
-- Fix permissive RLS policies
--
-- Replaces USING(true) / WITH CHECK(true) policies on workspace-scoped tables
-- with proper workspace_members checks. Fixes anon INSERT/UPDATE/DELETE
-- policies that should be restricted to authenticated workspace members.
--
-- Sprint 05 ECHO audit: CRITICAL findings E-SEC-001, E-SEC-002, E-SEC-003
-- =============================================================================

BEGIN;

-- ── collections ─────────────────────────────────────────────────────────────
DROP POLICY IF EXISTS "Allow all for collections" ON public.collections;

CREATE POLICY "workspace_members_collections" ON public.collections
  FOR ALL TO authenticated
  USING (
    workspace_id IN (
      SELECT workspace_id FROM workspace_members WHERE user_id = auth.uid()
    )
  )
  WITH CHECK (
    workspace_id IN (
      SELECT workspace_id FROM workspace_members WHERE user_id = auth.uid()
    )
  );

-- ── collection_items ────────────────────────────────────────────────────────
DROP POLICY IF EXISTS "Allow all for collection_items" ON public.collection_items;

CREATE POLICY "workspace_members_collection_items" ON public.collection_items
  FOR ALL TO authenticated
  USING (
    collection_id IN (
      SELECT id FROM collections WHERE workspace_id IN (
        SELECT workspace_id FROM workspace_members WHERE user_id = auth.uid()
      )
    )
  )
  WITH CHECK (
    collection_id IN (
      SELECT id FROM collections WHERE workspace_id IN (
        SELECT workspace_id FROM workspace_members WHERE user_id = auth.uid()
      )
    )
  );

-- ── bundles ─────────────────────────────────────────────────────────────────
DROP POLICY IF EXISTS "Allow anon insert to bundles" ON public.bundles;
DROP POLICY IF EXISTS "Allow anon update to bundles" ON public.bundles;

CREATE POLICY "workspace_members_bundles_insert" ON public.bundles
  FOR INSERT TO authenticated
  WITH CHECK (
    workspace_id IN (
      SELECT workspace_id FROM workspace_members WHERE user_id = auth.uid()
    )
  );

CREATE POLICY "workspace_members_bundles_update" ON public.bundles
  FOR UPDATE TO authenticated
  USING (
    workspace_id IN (
      SELECT workspace_id FROM workspace_members WHERE user_id = auth.uid()
    )
  )
  WITH CHECK (
    workspace_id IN (
      SELECT workspace_id FROM workspace_members WHERE user_id = auth.uid()
    )
  );

-- ── bundle_feeds ────────────────────────────────────────────────────────────
DROP POLICY IF EXISTS "Allow anon insert to bundle_feeds" ON public.bundle_feeds;
DROP POLICY IF EXISTS "Allow anon delete to bundle_feeds" ON public.bundle_feeds;

CREATE POLICY "workspace_members_bundle_feeds_insert" ON public.bundle_feeds
  FOR INSERT TO authenticated
  WITH CHECK (
    bundle_id IN (
      SELECT id FROM bundles WHERE workspace_id IN (
        SELECT workspace_id FROM workspace_members WHERE user_id = auth.uid()
      )
    )
  );

CREATE POLICY "workspace_members_bundle_feeds_delete" ON public.bundle_feeds
  FOR DELETE TO authenticated
  USING (
    bundle_id IN (
      SELECT id FROM bundles WHERE workspace_id IN (
        SELECT workspace_id FROM workspace_members WHERE user_id = auth.uid()
      )
    )
  );

-- ── signal_niches ───────────────────────────────────────────────────────────
DROP POLICY IF EXISTS "Allow anon delete to signal_niches" ON public.signal_niches;

CREATE POLICY "workspace_members_signal_niches_delete" ON public.signal_niches
  FOR DELETE TO authenticated
  USING (
    signal_id IN (
      SELECT id FROM signals WHERE workspace_id IN (
        SELECT workspace_id FROM workspace_members WHERE user_id = auth.uid()
      )
    )
  );

-- ── signals ─────────────────────────────────────────────────────────────────
DROP POLICY IF EXISTS "Allow anon update to signals" ON public.signals;
-- Existing authenticated policies remain; we only remove the anon one.

-- ── pipeline_runs ───────────────────────────────────────────────────────────
DROP POLICY IF EXISTS "Allow public read access to pipeline_runs" ON public.pipeline_runs;

CREATE POLICY "workspace_members_pipeline_runs" ON public.pipeline_runs
  FOR SELECT TO authenticated
  USING (
    workspace_id IN (
      SELECT workspace_id FROM workspace_members WHERE user_id = auth.uid()
    )
  );

-- ── analysis_queue ──────────────────────────────────────────────────────────
DROP POLICY IF EXISTS "Allow public read access to analysis_queue" ON public.analysis_queue;

CREATE POLICY "workspace_members_analysis_queue" ON public.analysis_queue
  FOR SELECT TO authenticated
  USING (
    workspace_id IN (
      SELECT workspace_id FROM workspace_members WHERE user_id = auth.uid()
    )
  );

-- ── enrichment_queue ────────────────────────────────────────────────────────
-- Service role bypasses RLS by default, so no explicit policy needed.
-- The USING(true) policy was already partially addressed in
-- 20260221200001_revoke_enrichment_queue_authenticated.sql, but the
-- policy itself is still overly permissive. Drop it.
DROP POLICY IF EXISTS "Service role full access on enrichment_queue" ON public.enrichment_queue;

COMMIT;
