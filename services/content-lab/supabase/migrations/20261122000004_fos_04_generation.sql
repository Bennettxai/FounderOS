-- FounderOS M03 §4.2 _fos_04_generation (S11, S12).
CREATE TABLE IF NOT EXISTS public.lab_gen_batches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('ideas', 'script', 'judge')),
  prompt_version text NOT NULL,
  state text NOT NULL DEFAULT 'prepared' CHECK (state IN ('prepared', 'committed', 'failed')),
  input jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
SELECT public.fos_lab_policies('lab_gen_batches');

CREATE TABLE IF NOT EXISTS public.lab_ideas (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  batch_id uuid REFERENCES public.lab_gen_batches(id) ON DELETE SET NULL,
  source text NOT NULL CHECK (source IN ('generate', 'from_event', 'create')),
  title text NOT NULL CHECK (length(title) BETWEEN 3 AND 200),
  angle text NOT NULL,
  event_id uuid,
  hook_form text, hook_trigger text,
  vs_probability numeric, mmr_rank int,
  grounding_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  tension_json jsonb, hook_recs jsonb NOT NULL DEFAULT '[]'::jsonb, variants jsonb NOT NULL DEFAULT '[]'::jsonb,
  notes text CHECK (notes IS NULL OR length(notes) <= 500),
  state text NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'used', 'dismissed')),
  prompt_version text, model text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_lab_ideas_open_event_angle ON public.lab_ideas (workspace_id, event_id, angle) WHERE state = 'open' AND event_id IS NOT NULL;
SELECT public.fos_lab_policies('lab_ideas');

CREATE TABLE IF NOT EXISTS public.lab_scripts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  idea_id uuid NOT NULL REFERENCES public.lab_ideas(id) ON DELETE CASCADE,
  platform text NOT NULL,
  duration_s int NOT NULL CHECK (duration_s BETWEEN 10 AND 600),
  current_version int NOT NULL DEFAULT 1
);
SELECT public.fos_lab_policies('lab_scripts');

CREATE TABLE IF NOT EXISTS public.lab_script_versions (
  script_id uuid NOT NULL REFERENCES public.lab_scripts(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  version int NOT NULL,
  sections_json jsonb NOT NULL,
  rules_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  model text,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (script_id, version)
);
SELECT public.fos_lab_policies('lab_script_versions');
-- Versions are immutable.
CREATE OR REPLACE FUNCTION public.lab_refuse_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% rows are immutable', TG_TABLE_NAME USING ERRCODE = 'P0001';
END $$;
DROP TRIGGER IF EXISTS lab_script_versions_lock ON public.lab_script_versions;
CREATE TRIGGER lab_script_versions_lock BEFORE UPDATE ON public.lab_script_versions FOR EACH ROW EXECUTE FUNCTION public.lab_refuse_change();

CREATE TABLE IF NOT EXISTS public.lab_embeddings (
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  subject_kind text NOT NULL,
  subject_id uuid NOT NULL,
  embedder text NOT NULL,
  vector float4[] NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, subject_kind, subject_id, embedder)
);
SELECT public.fos_lab_policies('lab_embeddings');
