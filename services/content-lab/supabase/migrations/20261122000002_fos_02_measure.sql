-- FounderOS M03 §4.2 _fos_02_measure (S07, W9, W10, W12).

-- Every new Lab table gets RLS for authenticated (CINTEL style, by membership)
-- and for fos_internal (by app.workspace_id).
CREATE OR REPLACE FUNCTION public.fos_lab_policies(t text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
  EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', t);
  EXECUTE format('DROP POLICY IF EXISTS fos_internal_ws ON public.%I', t);
  EXECUTE format('CREATE POLICY fos_internal_ws ON public.%I FOR ALL TO fos_internal USING (workspace_id = public.fos_ws()) WITH CHECK (workspace_id = public.fos_ws())', t);
  EXECUTE format('DROP POLICY IF EXISTS members_read ON public.%I', t);
  EXECUTE format('CREATE POLICY members_read ON public.%I FOR SELECT TO authenticated USING (workspace_id IN (SELECT wm.workspace_id FROM public.workspace_members wm WHERE wm.user_id = auth.uid()))', t);
  EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO fos_internal', t);
  EXECUTE format('CREATE INDEX IF NOT EXISTS %I ON public.%I (workspace_id)', 'idx_' || t || '_ws', t);
END $$;

CREATE TABLE IF NOT EXISTS public.post_metrics (
  id bigserial PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  post_id uuid NOT NULL REFERENCES public.posts(id) ON DELETE CASCADE,
  captured_at timestamptz NOT NULL,
  age_h numeric,
  target_age_h numeric,
  read_kind text NOT NULL CHECK (read_kind IN ('sync', 'snapshot', 'single')),
  views bigint CHECK (views >= 0),
  likes bigint CHECK (likes >= 0),
  comments bigint CHECK (comments >= 0),
  shares bigint CHECK (shares >= 0),
  saves bigint CHECK (saves >= 0),
  quotes bigint CHECK (quotes >= 0),
  basis text NOT NULL DEFAULT 'views' CHECK (basis IN ('views', 'x_action', 'li_reactions')),
  basis_value numeric
);
CREATE INDEX IF NOT EXISTS idx_post_metrics_post ON public.post_metrics (workspace_id, post_id, captured_at);
SELECT public.fos_lab_policies('post_metrics');

CREATE TABLE IF NOT EXISTS public.creator_snapshots (
  id bigserial PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  creator_id uuid NOT NULL REFERENCES public.creators(id) ON DELETE CASCADE,
  captured_at timestamptz NOT NULL,
  followers bigint CHECK (followers >= 0),
  following bigint CHECK (following >= 0),
  total_posts bigint CHECK (total_posts >= 0)
);
CREATE INDEX IF NOT EXISTS idx_creator_snapshots_creator ON public.creator_snapshots (workspace_id, creator_id, captured_at);
SELECT public.fos_lab_policies('creator_snapshots');

CREATE TABLE IF NOT EXISTS public.lab_measures (
  post_id uuid PRIMARY KEY REFERENCES public.posts(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  measure_version text NOT NULL,
  judge_age_h numeric,
  ratio numeric, ratio_lo numeric, ratio_hi numeric, robust_z numeric,
  confidence text NOT NULL CHECK (confidence IN ('high', 'ok', 'low')),
  baseline_source text CHECK (baseline_source IN ('matched', 'projected')),
  baseline_n int NOT NULL DEFAULT 0,
  volatility numeric, volatility_class text, max_over_median numeric,
  niche_ratio numeric, niche_n int NOT NULL DEFAULT 0,
  dual_high boolean NOT NULL DEFAULT false,
  is_breakout boolean NOT NULL DEFAULT false,
  depth numeric, shares_per_view numeric, saves_per_view numeric,
  trajectory_class text, exo_auto boolean NOT NULL DEFAULT false, quadrant text,
  basis text NOT NULL DEFAULT 'views',
  ages_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  computed_at timestamptz NOT NULL
);
SELECT public.fos_lab_policies('lab_measures');

CREATE TABLE IF NOT EXISTS public.lab_priors (
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  key text NOT NULL,
  value jsonb NOT NULL,
  fit_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, key)
);
SELECT public.fos_lab_policies('lab_priors');

ALTER TABLE public.posts
  ADD COLUMN IF NOT EXISTS surface text,
  ADD COLUMN IF NOT EXISTS epoch text,
  ADD COLUMN IF NOT EXISTS exo_reason text CHECK (exo_reason IN ('collab', 'newsletter', 'paid_boost', 'big_account_share', 'other')),
  ADD COLUMN IF NOT EXISTS exo_note text,
  ADD COLUMN IF NOT EXISTS exo_at timestamptz;
-- W10: saves stays nullable; writers stop writing 0 for "not reported".
ALTER TABLE public.posts ALTER COLUMN saves DROP NOT NULL;
ALTER TABLE public.posts ALTER COLUMN saves DROP DEFAULT;

-- W9: the real model id and prompt version on every analysis.
ALTER TABLE public.content_analysis
  ADD COLUMN IF NOT EXISTS prompt_version text,
  ADD COLUMN IF NOT EXISTS word_count int,
  ADD COLUMN IF NOT EXISTS beats_json jsonb,
  ADD COLUMN IF NOT EXISTS format text,
  ADD COLUMN IF NOT EXISTS hook_form text,
  ADD COLUMN IF NOT EXISTS emotional_trigger text;
ALTER TABLE public.content_analysis ALTER COLUMN analyzed_by DROP DEFAULT;
