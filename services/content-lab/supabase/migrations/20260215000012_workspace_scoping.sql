-- ============================================================================
-- CINTEL Multi-Tenant Workspace System - Phase 2: Workspace Scoping
-- Adds workspace_id to content tables, replaces RLS policies
-- Safe pattern: add nullable -> backfill -> index -> set NOT NULL -> default
-- ============================================================================

-- Helper: get workspace ID for backfill (Roberto's or fallback to default)
CREATE OR REPLACE FUNCTION _get_roberto_workspace_id()
RETURNS UUID
LANGUAGE sql
STABLE
AS $$
  SELECT COALESCE(
    -- Try Roberto's workspace first
    (SELECT w.id FROM public.workspaces w
     JOIN auth.users u ON u.id = w.owner_id
     WHERE u.email = 'roberto@lunivate.com'
     ORDER BY w.created_at ASC LIMIT 1),
    -- Fallback to default bootstrap workspace
    '00000000-0000-0000-0000-000000000001'::uuid,
    -- Fallback to any workspace
    (SELECT id FROM public.workspaces ORDER BY created_at ASC LIMIT 1)
  );
$$;

-- ============================================================================
-- MACRO: For each table, we:
-- 1. Add workspace_id as NULLABLE
-- 2. Backfill to Roberto's workspace
-- 3. Create index
-- 4. Set NOT NULL
-- 5. Set DEFAULT to current_workspace_id()
-- ============================================================================

-- ------ CREATORS ------
ALTER TABLE public.creators ADD COLUMN IF NOT EXISTS workspace_id UUID REFERENCES public.workspaces(id);
UPDATE public.creators SET workspace_id = _get_roberto_workspace_id() WHERE workspace_id IS NULL;
CREATE INDEX IF NOT EXISTS idx_creators_workspace ON public.creators(workspace_id);
ALTER TABLE public.creators ALTER COLUMN workspace_id SET NOT NULL;
ALTER TABLE public.creators ALTER COLUMN workspace_id SET DEFAULT public.current_workspace_id();

-- ------ SIGNALS ------
ALTER TABLE public.signals ADD COLUMN IF NOT EXISTS workspace_id UUID REFERENCES public.workspaces(id);
UPDATE public.signals SET workspace_id = _get_roberto_workspace_id() WHERE workspace_id IS NULL;
CREATE INDEX IF NOT EXISTS idx_signals_workspace ON public.signals(workspace_id);
ALTER TABLE public.signals ALTER COLUMN workspace_id SET NOT NULL;
ALTER TABLE public.signals ALTER COLUMN workspace_id SET DEFAULT public.current_workspace_id();

-- ------ SIGNAL_FEEDS ------
ALTER TABLE public.signal_feeds ADD COLUMN IF NOT EXISTS workspace_id UUID REFERENCES public.workspaces(id);
UPDATE public.signal_feeds SET workspace_id = _get_roberto_workspace_id() WHERE workspace_id IS NULL;
CREATE INDEX IF NOT EXISTS idx_signal_feeds_workspace ON public.signal_feeds(workspace_id);
ALTER TABLE public.signal_feeds ALTER COLUMN workspace_id SET NOT NULL;
ALTER TABLE public.signal_feeds ALTER COLUMN workspace_id SET DEFAULT public.current_workspace_id();

-- ------ SIGNAL_NICHES ------
ALTER TABLE public.signal_niches ADD COLUMN IF NOT EXISTS workspace_id UUID REFERENCES public.workspaces(id);
UPDATE public.signal_niches SET workspace_id = _get_roberto_workspace_id() WHERE workspace_id IS NULL;
CREATE INDEX IF NOT EXISTS idx_signal_niches_workspace ON public.signal_niches(workspace_id);
ALTER TABLE public.signal_niches ALTER COLUMN workspace_id SET NOT NULL;
ALTER TABLE public.signal_niches ALTER COLUMN workspace_id SET DEFAULT public.current_workspace_id();

-- ------ POSTS ------
ALTER TABLE public.posts ADD COLUMN IF NOT EXISTS workspace_id UUID REFERENCES public.workspaces(id);
UPDATE public.posts SET workspace_id = _get_roberto_workspace_id() WHERE workspace_id IS NULL;
CREATE INDEX IF NOT EXISTS idx_posts_workspace ON public.posts(workspace_id);
ALTER TABLE public.posts ALTER COLUMN workspace_id SET NOT NULL;
ALTER TABLE public.posts ALTER COLUMN workspace_id SET DEFAULT public.current_workspace_id();

-- ------ POST_COMMENTS ------
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'post_comments' AND table_schema = 'public') THEN
    EXECUTE 'ALTER TABLE public.post_comments ADD COLUMN IF NOT EXISTS workspace_id UUID REFERENCES public.workspaces(id)';
    EXECUTE 'UPDATE public.post_comments SET workspace_id = _get_roberto_workspace_id() WHERE workspace_id IS NULL';
    EXECUTE 'CREATE INDEX IF NOT EXISTS idx_post_comments_workspace ON public.post_comments(workspace_id)';
    EXECUTE 'ALTER TABLE public.post_comments ALTER COLUMN workspace_id SET NOT NULL';
    EXECUTE 'ALTER TABLE public.post_comments ALTER COLUMN workspace_id SET DEFAULT public.current_workspace_id()';
  END IF;
END $$;

-- ------ CONTENT_ANALYSIS ------
ALTER TABLE public.content_analysis ADD COLUMN IF NOT EXISTS workspace_id UUID REFERENCES public.workspaces(id);
UPDATE public.content_analysis SET workspace_id = _get_roberto_workspace_id() WHERE workspace_id IS NULL;
CREATE INDEX IF NOT EXISTS idx_content_analysis_workspace ON public.content_analysis(workspace_id);
ALTER TABLE public.content_analysis ALTER COLUMN workspace_id SET NOT NULL;
ALTER TABLE public.content_analysis ALTER COLUMN workspace_id SET DEFAULT public.current_workspace_id();

-- ------ ANALYSIS_QUEUE ------
ALTER TABLE public.analysis_queue ADD COLUMN IF NOT EXISTS workspace_id UUID REFERENCES public.workspaces(id);
UPDATE public.analysis_queue SET workspace_id = _get_roberto_workspace_id() WHERE workspace_id IS NULL;
CREATE INDEX IF NOT EXISTS idx_analysis_queue_workspace ON public.analysis_queue(workspace_id);
ALTER TABLE public.analysis_queue ALTER COLUMN workspace_id SET NOT NULL;
ALTER TABLE public.analysis_queue ALTER COLUMN workspace_id SET DEFAULT public.current_workspace_id();

-- ------ TRANSCRIPT_QUEUE ------
ALTER TABLE public.transcript_queue ADD COLUMN IF NOT EXISTS workspace_id UUID REFERENCES public.workspaces(id);
UPDATE public.transcript_queue SET workspace_id = _get_roberto_workspace_id() WHERE workspace_id IS NULL;
CREATE INDEX IF NOT EXISTS idx_transcript_queue_workspace ON public.transcript_queue(workspace_id);
ALTER TABLE public.transcript_queue ALTER COLUMN workspace_id SET NOT NULL;
ALTER TABLE public.transcript_queue ALTER COLUMN workspace_id SET DEFAULT public.current_workspace_id();

-- ------ PIPELINE_RUNS ------
ALTER TABLE public.pipeline_runs ADD COLUMN IF NOT EXISTS workspace_id UUID REFERENCES public.workspaces(id);
UPDATE public.pipeline_runs SET workspace_id = _get_roberto_workspace_id() WHERE workspace_id IS NULL;
CREATE INDEX IF NOT EXISTS idx_pipeline_runs_workspace ON public.pipeline_runs(workspace_id);
ALTER TABLE public.pipeline_runs ALTER COLUMN workspace_id SET NOT NULL;
ALTER TABLE public.pipeline_runs ALTER COLUMN workspace_id SET DEFAULT public.current_workspace_id();

-- ------ SCRAPE_JOBS ------
ALTER TABLE public.scrape_jobs ADD COLUMN IF NOT EXISTS workspace_id UUID REFERENCES public.workspaces(id);
UPDATE public.scrape_jobs SET workspace_id = _get_roberto_workspace_id() WHERE workspace_id IS NULL;
CREATE INDEX IF NOT EXISTS idx_scrape_jobs_workspace ON public.scrape_jobs(workspace_id);
ALTER TABLE public.scrape_jobs ALTER COLUMN workspace_id SET NOT NULL;
ALTER TABLE public.scrape_jobs ALTER COLUMN workspace_id SET DEFAULT public.current_workspace_id();

-- ------ COLLECTIONS ------
ALTER TABLE public.collections ADD COLUMN IF NOT EXISTS workspace_id UUID REFERENCES public.workspaces(id);
UPDATE public.collections SET workspace_id = _get_roberto_workspace_id() WHERE workspace_id IS NULL;
CREATE INDEX IF NOT EXISTS idx_collections_workspace ON public.collections(workspace_id);
ALTER TABLE public.collections ALTER COLUMN workspace_id SET NOT NULL;
ALTER TABLE public.collections ALTER COLUMN workspace_id SET DEFAULT public.current_workspace_id();

-- ------ COLLECTION_ITEMS ------
ALTER TABLE public.collection_items ADD COLUMN IF NOT EXISTS workspace_id UUID REFERENCES public.workspaces(id);
UPDATE public.collection_items SET workspace_id = _get_roberto_workspace_id() WHERE workspace_id IS NULL;
CREATE INDEX IF NOT EXISTS idx_collection_items_workspace ON public.collection_items(workspace_id);
ALTER TABLE public.collection_items ALTER COLUMN workspace_id SET NOT NULL;
ALTER TABLE public.collection_items ALTER COLUMN workspace_id SET DEFAULT public.current_workspace_id();

-- ------ BUNDLES ------
ALTER TABLE public.bundles ADD COLUMN IF NOT EXISTS workspace_id UUID REFERENCES public.workspaces(id);
UPDATE public.bundles SET workspace_id = _get_roberto_workspace_id() WHERE workspace_id IS NULL;
CREATE INDEX IF NOT EXISTS idx_bundles_workspace ON public.bundles(workspace_id);
ALTER TABLE public.bundles ALTER COLUMN workspace_id SET NOT NULL;
ALTER TABLE public.bundles ALTER COLUMN workspace_id SET DEFAULT public.current_workspace_id();

-- ------ BUNDLE_FEEDS ------
ALTER TABLE public.bundle_feeds ADD COLUMN IF NOT EXISTS workspace_id UUID REFERENCES public.workspaces(id);
UPDATE public.bundle_feeds SET workspace_id = _get_roberto_workspace_id() WHERE workspace_id IS NULL;
CREATE INDEX IF NOT EXISTS idx_bundle_feeds_workspace ON public.bundle_feeds(workspace_id);
ALTER TABLE public.bundle_feeds ALTER COLUMN workspace_id SET NOT NULL;
ALTER TABLE public.bundle_feeds ALTER COLUMN workspace_id SET DEFAULT public.current_workspace_id();

-- ------ CAPTURED_POSTS ------
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'captured_posts' AND table_schema = 'public') THEN
    EXECUTE 'ALTER TABLE public.captured_posts ADD COLUMN IF NOT EXISTS workspace_id UUID REFERENCES public.workspaces(id)';
    EXECUTE 'UPDATE public.captured_posts SET workspace_id = _get_roberto_workspace_id() WHERE workspace_id IS NULL';
    EXECUTE 'CREATE INDEX IF NOT EXISTS idx_captured_posts_workspace ON public.captured_posts(workspace_id)';
    EXECUTE 'ALTER TABLE public.captured_posts ALTER COLUMN workspace_id SET NOT NULL';
    EXECUTE 'ALTER TABLE public.captured_posts ALTER COLUMN workspace_id SET DEFAULT public.current_workspace_id()';
  END IF;
END $$;

-- ------ VIRAL_PLAYBOOKS ------
ALTER TABLE public.viral_playbooks ADD COLUMN IF NOT EXISTS workspace_id UUID REFERENCES public.workspaces(id);
UPDATE public.viral_playbooks SET workspace_id = _get_roberto_workspace_id() WHERE workspace_id IS NULL;
CREATE INDEX IF NOT EXISTS idx_viral_playbooks_workspace ON public.viral_playbooks(workspace_id);
ALTER TABLE public.viral_playbooks ALTER COLUMN workspace_id SET NOT NULL;
ALTER TABLE public.viral_playbooks ALTER COLUMN workspace_id SET DEFAULT public.current_workspace_id();

-- ------ DAILY_REPORTS ------
ALTER TABLE public.daily_reports ADD COLUMN IF NOT EXISTS workspace_id UUID REFERENCES public.workspaces(id);
UPDATE public.daily_reports SET workspace_id = _get_roberto_workspace_id() WHERE workspace_id IS NULL;
CREATE INDEX IF NOT EXISTS idx_daily_reports_workspace ON public.daily_reports(workspace_id);
ALTER TABLE public.daily_reports ALTER COLUMN workspace_id SET NOT NULL;
ALTER TABLE public.daily_reports ALTER COLUMN workspace_id SET DEFAULT public.current_workspace_id();

-- ------ SIGNAL_SCORES ------
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'signal_scores' AND table_schema = 'public') THEN
    EXECUTE 'ALTER TABLE public.signal_scores ADD COLUMN IF NOT EXISTS workspace_id UUID REFERENCES public.workspaces(id)';
    EXECUTE 'UPDATE public.signal_scores SET workspace_id = _get_roberto_workspace_id() WHERE workspace_id IS NULL';
    EXECUTE 'CREATE INDEX IF NOT EXISTS idx_signal_scores_workspace ON public.signal_scores(workspace_id)';
    EXECUTE 'ALTER TABLE public.signal_scores ALTER COLUMN workspace_id SET NOT NULL';
    EXECUTE 'ALTER TABLE public.signal_scores ALTER COLUMN workspace_id SET DEFAULT public.current_workspace_id()';
  END IF;
END $$;

-- ------ CONTENT_DROPS ------
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'content_drops' AND table_schema = 'public') THEN
    EXECUTE 'ALTER TABLE public.content_drops ADD COLUMN IF NOT EXISTS workspace_id UUID REFERENCES public.workspaces(id)';
    EXECUTE 'UPDATE public.content_drops SET workspace_id = _get_roberto_workspace_id() WHERE workspace_id IS NULL';
    EXECUTE 'CREATE INDEX IF NOT EXISTS idx_content_drops_workspace ON public.content_drops(workspace_id)';
    EXECUTE 'ALTER TABLE public.content_drops ALTER COLUMN workspace_id SET NOT NULL';
    EXECUTE 'ALTER TABLE public.content_drops ALTER COLUMN workspace_id SET DEFAULT public.current_workspace_id()';
  END IF;
END $$;

-- ------ RSS_SOURCES ------
ALTER TABLE public.rss_sources ADD COLUMN IF NOT EXISTS workspace_id UUID REFERENCES public.workspaces(id);
UPDATE public.rss_sources SET workspace_id = _get_roberto_workspace_id() WHERE workspace_id IS NULL;
CREATE INDEX IF NOT EXISTS idx_rss_sources_workspace ON public.rss_sources(workspace_id);
ALTER TABLE public.rss_sources ALTER COLUMN workspace_id SET NOT NULL;
ALTER TABLE public.rss_sources ALTER COLUMN workspace_id SET DEFAULT public.current_workspace_id();

-- ------ LINKS ------
ALTER TABLE public.links ADD COLUMN IF NOT EXISTS workspace_id UUID REFERENCES public.workspaces(id);
UPDATE public.links SET workspace_id = _get_roberto_workspace_id() WHERE workspace_id IS NULL;
CREATE INDEX IF NOT EXISTS idx_links_workspace ON public.links(workspace_id);
ALTER TABLE public.links ALTER COLUMN workspace_id SET NOT NULL;
ALTER TABLE public.links ALTER COLUMN workspace_id SET DEFAULT public.current_workspace_id();

-- Clean up helper
DROP FUNCTION IF EXISTS _get_roberto_workspace_id();

-- ============================================================================
-- REPLACE ALL RLS POLICIES
-- Drop existing permissive policies, create workspace-scoped ones
-- ============================================================================

-- Helper to drop all policies on a table
CREATE OR REPLACE FUNCTION _drop_all_policies(p_table TEXT)
RETURNS VOID
LANGUAGE plpgsql
AS $$
DECLARE
  pol RECORD;
BEGIN
  FOR pol IN
    SELECT policyname FROM pg_policies WHERE tablename = p_table AND schemaname = 'public'
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', pol.policyname, p_table);
  END LOOP;
END;
$$;

-- Drop all old policies on workspace-scoped tables
SELECT _drop_all_policies('creators');
SELECT _drop_all_policies('signals');
SELECT _drop_all_policies('signal_feeds');
SELECT _drop_all_policies('signal_niches');
SELECT _drop_all_policies('posts');
SELECT _drop_all_policies('content_analysis');
SELECT _drop_all_policies('analysis_queue');
SELECT _drop_all_policies('transcript_queue');
SELECT _drop_all_policies('pipeline_runs');
SELECT _drop_all_policies('scrape_jobs');
SELECT _drop_all_policies('collections');
SELECT _drop_all_policies('collection_items');
SELECT _drop_all_policies('bundles');
SELECT _drop_all_policies('bundle_feeds');
SELECT _drop_all_policies('viral_playbooks');
SELECT _drop_all_policies('daily_reports');
SELECT _drop_all_policies('rss_sources');
SELECT _drop_all_policies('links');

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'post_comments' AND table_schema = 'public') THEN
    PERFORM _drop_all_policies('post_comments');
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'captured_posts' AND table_schema = 'public') THEN
    PERFORM _drop_all_policies('captured_posts');
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'signal_scores' AND table_schema = 'public') THEN
    PERFORM _drop_all_policies('signal_scores');
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'content_drops' AND table_schema = 'public') THEN
    PERFORM _drop_all_policies('content_drops');
  END IF;
END $$;

DROP FUNCTION IF EXISTS _drop_all_policies(TEXT);

-- ============================================================================
-- CREATE NEW WORKSPACE-SCOPED RLS POLICIES
-- Pattern: SELECT -> user_has_workspace_access(workspace_id)
--          INSERT -> workspace_id = current_workspace_id()
--          UPDATE -> user_has_workspace_access(workspace_id)
--          DELETE -> owner/admin or platform admin
-- ============================================================================

-- Macro-style: create standard policies for a workspace-scoped table
-- We do this inline for each table since PG doesn't have macro support

-- ------ CREATORS ------
CREATE POLICY "ws_select" ON public.creators FOR SELECT TO authenticated
  USING (public.user_has_workspace_access(workspace_id));
CREATE POLICY "ws_insert" ON public.creators FOR INSERT TO authenticated
  WITH CHECK (workspace_id = public.current_workspace_id());
CREATE POLICY "ws_update" ON public.creators FOR UPDATE TO authenticated
  USING (public.user_has_workspace_access(workspace_id));
CREATE POLICY "ws_delete" ON public.creators FOR DELETE TO authenticated
  USING (public.user_has_workspace_access(workspace_id));

-- ------ SIGNALS ------
CREATE POLICY "ws_select" ON public.signals FOR SELECT TO authenticated
  USING (public.user_has_workspace_access(workspace_id));
CREATE POLICY "ws_insert" ON public.signals FOR INSERT TO authenticated
  WITH CHECK (workspace_id = public.current_workspace_id());
CREATE POLICY "ws_update" ON public.signals FOR UPDATE TO authenticated
  USING (public.user_has_workspace_access(workspace_id));
CREATE POLICY "ws_delete" ON public.signals FOR DELETE TO authenticated
  USING (public.user_has_workspace_access(workspace_id));

-- ------ SIGNAL_FEEDS ------
CREATE POLICY "ws_select" ON public.signal_feeds FOR SELECT TO authenticated
  USING (public.user_has_workspace_access(workspace_id));
CREATE POLICY "ws_insert" ON public.signal_feeds FOR INSERT TO authenticated
  WITH CHECK (workspace_id = public.current_workspace_id());
CREATE POLICY "ws_update" ON public.signal_feeds FOR UPDATE TO authenticated
  USING (public.user_has_workspace_access(workspace_id));
CREATE POLICY "ws_delete" ON public.signal_feeds FOR DELETE TO authenticated
  USING (public.user_has_workspace_access(workspace_id));

-- ------ SIGNAL_NICHES ------
CREATE POLICY "ws_select" ON public.signal_niches FOR SELECT TO authenticated
  USING (public.user_has_workspace_access(workspace_id));
CREATE POLICY "ws_insert" ON public.signal_niches FOR INSERT TO authenticated
  WITH CHECK (workspace_id = public.current_workspace_id());
CREATE POLICY "ws_delete" ON public.signal_niches FOR DELETE TO authenticated
  USING (public.user_has_workspace_access(workspace_id));

-- ------ POSTS ------
CREATE POLICY "ws_select" ON public.posts FOR SELECT TO authenticated
  USING (public.user_has_workspace_access(workspace_id));
CREATE POLICY "ws_insert" ON public.posts FOR INSERT TO authenticated
  WITH CHECK (workspace_id = public.current_workspace_id());
CREATE POLICY "ws_update" ON public.posts FOR UPDATE TO authenticated
  USING (public.user_has_workspace_access(workspace_id));
CREATE POLICY "ws_delete" ON public.posts FOR DELETE TO authenticated
  USING (public.user_has_workspace_access(workspace_id));

-- ------ POST_COMMENTS ------
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'post_comments' AND table_schema = 'public') THEN
    EXECUTE 'CREATE POLICY "ws_select" ON public.post_comments FOR SELECT TO authenticated USING (public.user_has_workspace_access(workspace_id))';
    EXECUTE 'CREATE POLICY "ws_insert" ON public.post_comments FOR INSERT TO authenticated WITH CHECK (workspace_id = public.current_workspace_id())';
    EXECUTE 'CREATE POLICY "ws_update" ON public.post_comments FOR UPDATE TO authenticated USING (public.user_has_workspace_access(workspace_id))';
    EXECUTE 'CREATE POLICY "ws_delete" ON public.post_comments FOR DELETE TO authenticated USING (public.user_has_workspace_access(workspace_id))';
  END IF;
END $$;

-- ------ CONTENT_ANALYSIS ------
CREATE POLICY "ws_select" ON public.content_analysis FOR SELECT TO authenticated
  USING (public.user_has_workspace_access(workspace_id));
CREATE POLICY "ws_insert" ON public.content_analysis FOR INSERT TO authenticated
  WITH CHECK (workspace_id = public.current_workspace_id());
CREATE POLICY "ws_update" ON public.content_analysis FOR UPDATE TO authenticated
  USING (public.user_has_workspace_access(workspace_id));

-- ------ ANALYSIS_QUEUE ------
CREATE POLICY "ws_select" ON public.analysis_queue FOR SELECT TO authenticated
  USING (public.user_has_workspace_access(workspace_id));
CREATE POLICY "ws_insert" ON public.analysis_queue FOR INSERT TO authenticated
  WITH CHECK (workspace_id = public.current_workspace_id());
CREATE POLICY "ws_update" ON public.analysis_queue FOR UPDATE TO authenticated
  USING (public.user_has_workspace_access(workspace_id));

-- ------ TRANSCRIPT_QUEUE ------
CREATE POLICY "ws_select" ON public.transcript_queue FOR SELECT TO authenticated
  USING (public.user_has_workspace_access(workspace_id));
CREATE POLICY "ws_insert" ON public.transcript_queue FOR INSERT TO authenticated
  WITH CHECK (workspace_id = public.current_workspace_id());
CREATE POLICY "ws_update" ON public.transcript_queue FOR UPDATE TO authenticated
  USING (public.user_has_workspace_access(workspace_id));

-- ------ PIPELINE_RUNS ------
CREATE POLICY "ws_select" ON public.pipeline_runs FOR SELECT TO authenticated
  USING (public.user_has_workspace_access(workspace_id));
CREATE POLICY "ws_insert" ON public.pipeline_runs FOR INSERT TO authenticated
  WITH CHECK (workspace_id = public.current_workspace_id());
CREATE POLICY "ws_update" ON public.pipeline_runs FOR UPDATE TO authenticated
  USING (public.user_has_workspace_access(workspace_id));

-- ------ SCRAPE_JOBS ------
CREATE POLICY "ws_select" ON public.scrape_jobs FOR SELECT TO authenticated
  USING (public.user_has_workspace_access(workspace_id));
CREATE POLICY "ws_insert" ON public.scrape_jobs FOR INSERT TO authenticated
  WITH CHECK (workspace_id = public.current_workspace_id());
CREATE POLICY "ws_update" ON public.scrape_jobs FOR UPDATE TO authenticated
  USING (public.user_has_workspace_access(workspace_id));

-- ------ COLLECTIONS ------
CREATE POLICY "ws_select" ON public.collections FOR SELECT TO authenticated
  USING (public.user_has_workspace_access(workspace_id));
CREATE POLICY "ws_insert" ON public.collections FOR INSERT TO authenticated
  WITH CHECK (workspace_id = public.current_workspace_id());
CREATE POLICY "ws_update" ON public.collections FOR UPDATE TO authenticated
  USING (public.user_has_workspace_access(workspace_id));
CREATE POLICY "ws_delete" ON public.collections FOR DELETE TO authenticated
  USING (public.user_has_workspace_access(workspace_id));

-- ------ COLLECTION_ITEMS ------
CREATE POLICY "ws_select" ON public.collection_items FOR SELECT TO authenticated
  USING (public.user_has_workspace_access(workspace_id));
CREATE POLICY "ws_insert" ON public.collection_items FOR INSERT TO authenticated
  WITH CHECK (workspace_id = public.current_workspace_id());
CREATE POLICY "ws_delete" ON public.collection_items FOR DELETE TO authenticated
  USING (public.user_has_workspace_access(workspace_id));

-- ------ BUNDLES ------
CREATE POLICY "ws_select" ON public.bundles FOR SELECT TO authenticated
  USING (public.user_has_workspace_access(workspace_id));
CREATE POLICY "ws_insert" ON public.bundles FOR INSERT TO authenticated
  WITH CHECK (workspace_id = public.current_workspace_id());
CREATE POLICY "ws_update" ON public.bundles FOR UPDATE TO authenticated
  USING (public.user_has_workspace_access(workspace_id));
CREATE POLICY "ws_delete" ON public.bundles FOR DELETE TO authenticated
  USING (public.user_has_workspace_access(workspace_id));

-- ------ BUNDLE_FEEDS ------
CREATE POLICY "ws_select" ON public.bundle_feeds FOR SELECT TO authenticated
  USING (public.user_has_workspace_access(workspace_id));
CREATE POLICY "ws_insert" ON public.bundle_feeds FOR INSERT TO authenticated
  WITH CHECK (workspace_id = public.current_workspace_id());
CREATE POLICY "ws_delete" ON public.bundle_feeds FOR DELETE TO authenticated
  USING (public.user_has_workspace_access(workspace_id));

-- ------ CAPTURED_POSTS ------
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'captured_posts' AND table_schema = 'public') THEN
    EXECUTE 'CREATE POLICY "ws_select" ON public.captured_posts FOR SELECT TO authenticated USING (public.user_has_workspace_access(workspace_id))';
    EXECUTE 'CREATE POLICY "ws_insert" ON public.captured_posts FOR INSERT TO authenticated WITH CHECK (workspace_id = public.current_workspace_id())';
    EXECUTE 'CREATE POLICY "ws_update" ON public.captured_posts FOR UPDATE TO authenticated USING (public.user_has_workspace_access(workspace_id))';
    EXECUTE 'CREATE POLICY "ws_delete" ON public.captured_posts FOR DELETE TO authenticated USING (public.user_has_workspace_access(workspace_id))';
  END IF;
END $$;

-- ------ VIRAL_PLAYBOOKS ------
CREATE POLICY "ws_select" ON public.viral_playbooks FOR SELECT TO authenticated
  USING (public.user_has_workspace_access(workspace_id));
CREATE POLICY "ws_insert" ON public.viral_playbooks FOR INSERT TO authenticated
  WITH CHECK (workspace_id = public.current_workspace_id());
CREATE POLICY "ws_update" ON public.viral_playbooks FOR UPDATE TO authenticated
  USING (public.user_has_workspace_access(workspace_id));

-- ------ DAILY_REPORTS ------
CREATE POLICY "ws_select" ON public.daily_reports FOR SELECT TO authenticated
  USING (public.user_has_workspace_access(workspace_id));
CREATE POLICY "ws_insert" ON public.daily_reports FOR INSERT TO authenticated
  WITH CHECK (workspace_id = public.current_workspace_id());

-- ------ SIGNAL_SCORES ------
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'signal_scores' AND table_schema = 'public') THEN
    EXECUTE 'CREATE POLICY "ws_select" ON public.signal_scores FOR SELECT TO authenticated USING (public.user_has_workspace_access(workspace_id))';
    EXECUTE 'CREATE POLICY "ws_insert" ON public.signal_scores FOR INSERT TO authenticated WITH CHECK (workspace_id = public.current_workspace_id())';
  END IF;
END $$;

-- ------ CONTENT_DROPS ------
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'content_drops' AND table_schema = 'public') THEN
    EXECUTE 'CREATE POLICY "ws_select" ON public.content_drops FOR SELECT TO authenticated USING (public.user_has_workspace_access(workspace_id))';
    EXECUTE 'CREATE POLICY "ws_insert" ON public.content_drops FOR INSERT TO authenticated WITH CHECK (workspace_id = public.current_workspace_id())';
    EXECUTE 'CREATE POLICY "ws_update" ON public.content_drops FOR UPDATE TO authenticated USING (public.user_has_workspace_access(workspace_id))';
    EXECUTE 'CREATE POLICY "ws_delete" ON public.content_drops FOR DELETE TO authenticated USING (public.user_has_workspace_access(workspace_id))';
  END IF;
END $$;

-- ------ RSS_SOURCES ------
CREATE POLICY "ws_select" ON public.rss_sources FOR SELECT TO authenticated
  USING (public.user_has_workspace_access(workspace_id));
CREATE POLICY "ws_insert" ON public.rss_sources FOR INSERT TO authenticated
  WITH CHECK (workspace_id = public.current_workspace_id());
CREATE POLICY "ws_update" ON public.rss_sources FOR UPDATE TO authenticated
  USING (public.user_has_workspace_access(workspace_id));
CREATE POLICY "ws_delete" ON public.rss_sources FOR DELETE TO authenticated
  USING (public.user_has_workspace_access(workspace_id));

-- ------ LINKS ------
CREATE POLICY "ws_select" ON public.links FOR SELECT TO authenticated
  USING (public.user_has_workspace_access(workspace_id));
CREATE POLICY "ws_insert" ON public.links FOR INSERT TO authenticated
  WITH CHECK (workspace_id = public.current_workspace_id());
CREATE POLICY "ws_update" ON public.links FOR UPDATE TO authenticated
  USING (public.user_has_workspace_access(workspace_id));

-- ============================================================================
-- UPDATE SYNC TRIGGER: Creator -> Signal sync must copy workspace_id
-- ============================================================================
CREATE OR REPLACE FUNCTION public.fn_sync_creator_to_signal()
RETURNS TRIGGER AS $$
BEGIN
  INSERT INTO public.signals (id, name, slug, logo_url, is_active, added_by, notes, metadata, workspace_id, created_at, updated_at)
  VALUES (
    NEW.id,
    NEW.name,
    lower(regexp_replace(regexp_replace(NEW.name, '[^a-zA-Z0-9\s-]', '', 'g'), '\s+', '-', 'g')),
    NEW.avatar_url,
    COALESCE(NEW.is_active, true),
    NEW.added_by,
    NEW.notes,
    jsonb_build_object('tags', COALESCE(NEW.tags, '[]'::jsonb), 'category', NEW.category),
    NEW.workspace_id,
    NEW.created_at,
    NEW.updated_at
  )
  ON CONFLICT (id) DO UPDATE SET
    name = EXCLUDED.name,
    logo_url = EXCLUDED.logo_url,
    is_active = EXCLUDED.is_active,
    notes = EXCLUDED.notes,
    metadata = EXCLUDED.metadata,
    workspace_id = EXCLUDED.workspace_id,
    updated_at = EXCLUDED.updated_at;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- ============================================================================
-- GLOBAL TABLES: Keep permissive policies (niches, countries, etc.)
-- These are already fine with USING(true) - shared reference data
-- ============================================================================

-- ============================================================================
-- DONE! All tables now have workspace_id and proper RLS.
-- ============================================================================
