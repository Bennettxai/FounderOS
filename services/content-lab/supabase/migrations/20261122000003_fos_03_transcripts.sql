-- FounderOS M03 §4.2 _fos_03_transcripts (S10). Text also goes to posts.transcript.
CREATE TABLE IF NOT EXISTS public.lab_transcripts (
  post_id uuid PRIMARY KEY REFERENCES public.posts(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  provider text NOT NULL,
  model text,
  language text,
  words int,
  duration_s numeric,
  cost_usd numeric,
  created_at timestamptz NOT NULL DEFAULT now()
);
SELECT public.fos_lab_policies('lab_transcripts');
