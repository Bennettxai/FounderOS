-- FounderOS M03 §4.2 _fos_07_playbook (S15).
CREATE TABLE IF NOT EXISTS public.lab_profiles (
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  family text NOT NULL, feature text NOT NULL, value text NOT NULL,
  cases int NOT NULL, controls int NOT NULL,
  lift numeric, lo numeric, hi numeric,
  confirmed boolean NOT NULL DEFAULT false,
  method text NOT NULL DEFAULT 'case_control_or_woolf',
  computed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, family, feature, value)
);
SELECT public.fos_lab_policies('lab_profiles');
CREATE TABLE IF NOT EXISTS public.lab_controls (
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  family text NOT NULL,
  post_id uuid NOT NULL REFERENCES public.posts(id) ON DELETE CASCADE,
  sampling_p numeric NOT NULL CHECK (sampling_p > 0 AND sampling_p <= 1),
  PRIMARY KEY (workspace_id, family, post_id)
);
SELECT public.fos_lab_policies('lab_controls');
