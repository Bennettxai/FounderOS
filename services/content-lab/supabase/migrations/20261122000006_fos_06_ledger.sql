-- FounderOS M03 §4.2 _fos_06_ledger (S14). Predictions and forecasts are frozen:
-- triggers refuse UPDATE and DELETE. A void is its own row.
CREATE TABLE IF NOT EXISTS public.lab_predictions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  predictor text NOT NULL,
  subject_kind text NOT NULL CHECK (subject_kind IN ('post', 'script')),
  subject_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('pre', 'early')),
  band text NOT NULL CHECK (band IN ('below', 'normal', 'above', 'breakout')),
  score numeric,
  inputs jsonb NOT NULL DEFAULT '{}'::jsonb,
  ref_age_h numeric,
  baseline_7d_views numeric,
  post_id uuid REFERENCES public.posts(id) ON DELETE SET NULL,
  frozen_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_lab_predictions_once ON public.lab_predictions (workspace_id, predictor, subject_kind, subject_id, kind);
SELECT public.fos_lab_policies('lab_predictions');
CREATE OR REPLACE FUNCTION public.lab_predictions_lock() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- The one allowed change: linking the post a frozen script became (post_id
  -- null to a value), which never alters what was said.
  IF TG_OP = 'UPDATE' AND OLD.post_id IS NULL AND NEW.post_id IS NOT NULL
     AND (OLD.predictor, OLD.subject_kind, OLD.subject_id, OLD.kind, OLD.band, OLD.score, OLD.inputs, OLD.frozen_at)
       IS NOT DISTINCT FROM (NEW.predictor, NEW.subject_kind, NEW.subject_id, NEW.kind, NEW.band, NEW.score, NEW.inputs, NEW.frozen_at) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'predictions are frozen: % refused', TG_OP USING ERRCODE = 'P0001';
END $$;
DROP TRIGGER IF EXISTS lab_predictions_lock ON public.lab_predictions;
CREATE TRIGGER lab_predictions_lock BEFORE UPDATE OR DELETE ON public.lab_predictions FOR EACH ROW EXECUTE FUNCTION public.lab_predictions_lock();

CREATE TABLE IF NOT EXISTS public.lab_prediction_voids (
  prediction_id uuid PRIMARY KEY REFERENCES public.lab_predictions(id),
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  reason text NOT NULL CHECK (length(trim(reason)) > 0),
  at timestamptz NOT NULL DEFAULT now()
);
SELECT public.fos_lab_policies('lab_prediction_voids');

CREATE TABLE IF NOT EXISTS public.lab_evals (
  id bigserial PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  predictor text NOT NULL, platform text, scope text NOT NULL CHECK (scope IN ('live', 'backtest')),
  "window" text NOT NULL, metric text NOT NULL, value numeric, lo numeric, hi numeric, n int NOT NULL,
  verdict text NOT NULL CHECK (verdict IN ('beats', 'at_chance', 'worse', 'not_enough')),
  computed_at timestamptz NOT NULL DEFAULT now()
);
SELECT public.fos_lab_policies('lab_evals');

CREATE TABLE IF NOT EXISTS public.lab_tests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  hypothesis text NOT NULL CHECK (length(hypothesis) BETWEEN 3 AND 300),
  arms_json jsonb NOT NULL,
  state text NOT NULL DEFAULT 'running' CHECK (state IN ('draft', 'running', 'stopped', 'closed')),
  verdict text,
  created_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz
);
SELECT public.fos_lab_policies('lab_tests');

CREATE TABLE IF NOT EXISTS public.lab_forecasts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('run_cost', 'month_cost', 'gate_eta')),
  subject text,
  said jsonb NOT NULL,
  frozen_at timestamptz NOT NULL DEFAULT now()
);
SELECT public.fos_lab_policies('lab_forecasts');
CREATE OR REPLACE FUNCTION public.lab_forecasts_lock() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'forecasts are frozen: % refused', TG_OP USING ERRCODE = 'P0001';
END $$;
DROP TRIGGER IF EXISTS lab_forecasts_lock ON public.lab_forecasts;
CREATE TRIGGER lab_forecasts_lock BEFORE UPDATE OR DELETE ON public.lab_forecasts FOR EACH ROW EXECUTE FUNCTION public.lab_forecasts_lock();
