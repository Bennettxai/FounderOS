-- FounderOS M03 §4.2 _fos_00_blank_install (W17). A FounderOS install is blank
-- (SPEC D12): drop the bootstrap workspace and every row CINTEL's history
-- seeded (creators, signals, posts, analyses, niches stay as taxonomy), and
-- add the fos_internal plan (unlimited, never decremented, W14). Idempotent.
DO $$
DECLARE
  boot uuid := '00000000-0000-0000-0000-000000000001';
BEGIN
  IF to_regclass('public.content_analysis') IS NOT NULL AND to_regclass('public.posts') IS NOT NULL THEN
    DELETE FROM public.content_analysis ca USING public.posts p
      WHERE ca.post_id = p.id AND (p.workspace_id IS NULL OR p.workspace_id = boot);
  END IF;
  IF to_regclass('public.posts') IS NOT NULL THEN
    DELETE FROM public.posts WHERE workspace_id IS NULL OR workspace_id = boot;
  END IF;
  IF to_regclass('public.creators') IS NOT NULL THEN
    DELETE FROM public.creators WHERE workspace_id IS NULL OR workspace_id = boot;
  END IF;
  IF to_regclass('public.signals') IS NOT NULL THEN
    EXECUTE 'DELETE FROM public.signals WHERE workspace_id IS NULL OR workspace_id = $1' USING boot;
  END IF;
  IF to_regclass('public.workspaces') IS NOT NULL THEN
    DELETE FROM public.workspaces WHERE id = boot OR (settings ->> 'founderos_workspace_id') IS NULL;
  END IF;
  IF to_regclass('public.plans') IS NOT NULL THEN
    INSERT INTO public.plans (name, slug, price_monthly_cents, price_yearly_cents, max_feeds, max_signals,
      analysis_credits_monthly, report_credits_monthly, max_workspaces, max_members_per_workspace, is_active, sort_order)
    VALUES ('FounderOS internal', 'fos_internal', 0, 0, 1000000, 1000000, 1000000000, 1000000000, 1000000, 1000000, false, 999)
    ON CONFLICT (slug) DO NOTHING;
  END IF;
END $$;

-- Settings the service reads (the service owner user written by fos-bootstrap).
CREATE TABLE IF NOT EXISTS public.fos_settings (
  key text PRIMARY KEY,
  value jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.fos_settings ENABLE ROW LEVEL SECURITY;
