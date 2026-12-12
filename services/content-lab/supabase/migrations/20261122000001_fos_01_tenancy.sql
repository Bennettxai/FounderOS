-- FounderOS M03 §4.2 _fos_01_tenancy (S03, W11). The internal/v1 API runs as
-- role fos_internal (LOGIN, NOBYPASSRLS) with app.workspace_id set per
-- transaction, so RLS protects every internal read and write. CINTEL's
-- global unique keys on creators and posts become per workspace.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fos_internal') THEN
    CREATE ROLE fos_internal LOGIN NOBYPASSRLS;
  END IF;
END $$;
GRANT USAGE ON SCHEMA public TO fos_internal;

CREATE OR REPLACE FUNCTION public.fos_ws() RETURNS uuid LANGUAGE sql STABLE AS
  $$ SELECT nullif(current_setting('app.workspace_id', true), '')::uuid $$;
GRANT EXECUTE ON FUNCTION public.fos_ws() TO fos_internal;

-- W11: per-workspace uniqueness.
ALTER TABLE public.creators DROP CONSTRAINT IF EXISTS creators_handle_platform_key;
DROP INDEX IF EXISTS public.creators_handle_platform_key;
CREATE UNIQUE INDEX IF NOT EXISTS uq_creators_ws_handle_platform ON public.creators (workspace_id, handle, platform);
ALTER TABLE public.posts DROP CONSTRAINT IF EXISTS posts_post_url_key;
DROP INDEX IF EXISTS public.posts_post_url_key;
CREATE UNIQUE INDEX IF NOT EXISTS uq_posts_ws_post_url ON public.posts (workspace_id, post_url);
CREATE UNIQUE INDEX IF NOT EXISTS uq_workspaces_founderos_id ON public.workspaces ((settings ->> 'founderos_workspace_id'));

-- Sources are creators with a Lab kind.
ALTER TABLE public.creators
  ADD COLUMN IF NOT EXISTS lab_kind text NOT NULL DEFAULT 'tracked' CHECK (lab_kind IN ('owned', 'tracked', 'watch')),
  ADD COLUMN IF NOT EXISTS lab_paused boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS lab_label text;

-- fos_internal policies on the CINTEL tables the internal module touches.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['creators', 'posts'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS fos_internal_ws ON public.%I', t);
    EXECUTE format('CREATE POLICY fos_internal_ws ON public.%I FOR ALL TO fos_internal USING (workspace_id = public.fos_ws()) WITH CHECK (workspace_id = public.fos_ws())', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO fos_internal', t);
  END LOOP;
END $$;

ALTER TABLE public.workspaces ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS fos_internal_ws ON public.workspaces;
CREATE POLICY fos_internal_ws ON public.workspaces FOR SELECT TO fos_internal USING (id = public.fos_ws());
GRANT SELECT ON public.workspaces TO fos_internal;

-- content_analysis has no workspace_id: tenancy through its post.
ALTER TABLE public.content_analysis ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS fos_internal_ws ON public.content_analysis;
CREATE POLICY fos_internal_ws ON public.content_analysis FOR ALL TO fos_internal
  USING (EXISTS (SELECT 1 FROM public.posts p WHERE p.id = post_id AND p.workspace_id = public.fos_ws()))
  WITH CHECK (EXISTS (SELECT 1 FROM public.posts p WHERE p.id = post_id AND p.workspace_id = public.fos_ws()));
GRANT SELECT, INSERT, UPDATE, DELETE ON public.content_analysis TO fos_internal;

-- Workspace provisioning without the service role: one definer function.
CREATE OR REPLACE FUNCTION public.fos_ensure_workspace(p_fos_id uuid, p_name text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  ws uuid;
  owner uuid;
BEGIN
  SELECT id INTO ws FROM public.workspaces WHERE settings ->> 'founderos_workspace_id' = p_fos_id::text;
  IF ws IS NOT NULL THEN RETURN ws; END IF;
  SELECT (value ->> 'user_id')::uuid INTO owner FROM public.fos_settings WHERE key = 'service_owner';
  IF owner IS NULL THEN RAISE EXCEPTION 'service owner user is not set up (run fos-bootstrap)' USING ERRCODE = 'P0001'; END IF;
  INSERT INTO public.workspaces (name, slug, owner_id, settings)
  VALUES (left(coalesce(nullif(p_name, ''), 'FounderOS workspace'), 200), 'fos-' || p_fos_id::text, owner,
          jsonb_build_object('founderos_workspace_id', p_fos_id::text, 'plan', 'fos_internal'))
  ON CONFLICT ((settings ->> 'founderos_workspace_id')) DO NOTHING
  RETURNING id INTO ws;
  IF ws IS NULL THEN
    SELECT id INTO ws FROM public.workspaces WHERE settings ->> 'founderos_workspace_id' = p_fos_id::text;
  END IF;
  RETURN ws;
END $$;
REVOKE ALL ON FUNCTION public.fos_ensure_workspace(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.fos_ensure_workspace(uuid, text) TO fos_internal;

CREATE OR REPLACE FUNCTION public.fos_delete_workspace(p_ws uuid, p_fos_id uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  DELETE FROM public.workspaces WHERE id = p_ws AND settings ->> 'founderos_workspace_id' = p_fos_id::text;
  RETURN FOUND;
END $$;
REVOKE ALL ON FUNCTION public.fos_delete_workspace(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.fos_delete_workspace(uuid, uuid) TO fos_internal;

-- Scheduled free jobs loop over workspaces, one WorkspaceTx each (no bypass path).
CREATE OR REPLACE FUNCTION public.fos_workspace_ids() RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
  $$ SELECT id FROM public.workspaces WHERE settings ->> 'founderos_workspace_id' IS NOT NULL ORDER BY created_at $$;
REVOKE ALL ON FUNCTION public.fos_workspace_ids() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.fos_workspace_ids() TO fos_internal;

CREATE OR REPLACE FUNCTION public.fos_workspace_for(p_fos_id uuid) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
  $$ SELECT id FROM public.workspaces WHERE settings ->> 'founderos_workspace_id' = p_fos_id::text $$;
REVOKE ALL ON FUNCTION public.fos_workspace_for(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.fos_workspace_for(uuid) TO fos_internal;
