-- FounderOS W12-16 (spec/v2/workstreams/W12-demo.md §3.2, §3.3): the demo
-- workspace in the fork. FounderOS's own flag is fos_workspace_flags.is_demo
-- in its database (migration 223); the fork keeps its own copy on the CINTEL
-- workspace, settings.founderos_demo, so its providers can resolve per
-- workspace without asking Go.
--
--   * Set once, by fos_mark_demo (the world import), for a workspace that
--     FounderOS linked. Nothing ever clears it: an update that drops or
--     changes it raises, so a demo workspace never becomes real.
--   * fos_demo_workspace_ids lists them, for the jobs that skip them.

CREATE OR REPLACE FUNCTION public.fos_mark_demo(p_ws uuid, p_fos_id uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  UPDATE public.workspaces SET settings = settings || jsonb_build_object('founderos_demo', true)
  WHERE id = p_ws AND settings ->> 'founderos_workspace_id' = p_fos_id::text;
  RETURN FOUND;
END $$;
REVOKE ALL ON FUNCTION public.fos_mark_demo(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.fos_mark_demo(uuid, uuid) TO fos_internal;

CREATE OR REPLACE FUNCTION public.fos_demo_workspace_ids() RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
  $$ SELECT id FROM public.workspaces WHERE (settings ->> 'founderos_demo') = 'true' ORDER BY created_at $$;
REVOKE ALL ON FUNCTION public.fos_demo_workspace_ids() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.fos_demo_workspace_ids() TO fos_internal;

CREATE OR REPLACE FUNCTION public.fos_demo_flag_immutable() RETURNS trigger
LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF (OLD.settings ->> 'founderos_demo') = 'true' AND (NEW.settings ->> 'founderos_demo') IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'founderos: a demo workspace stays a demo workspace' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS fos_demo_flag_immutable ON public.workspaces;
CREATE TRIGGER fos_demo_flag_immutable BEFORE UPDATE OF settings ON public.workspaces
  FOR EACH ROW EXECUTE FUNCTION public.fos_demo_flag_immutable();
