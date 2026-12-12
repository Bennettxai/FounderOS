-- FounderOS M03 §4.2 _fos_05_radar, second part (S13): the Radar's raw items
-- and the event fields the pipeline keeps (GladOS 05 §5 to §9).

-- One row per (source, external id) per workspace; repeated polls update it.
-- Unattached rows only feed each source's 30-day baseline and are pruned
-- after 30 days; attached rows stay (the lead-time ledger reads them).
CREATE TABLE IF NOT EXISTS public.lab_radar_items (
  id bigserial PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  source text NOT NULL CHECK (source IN ('hn', 'hf_models', 'hf_spaces', 'github', 'vendor', 'x', 'producthunt', 'tiktok_cc')),
  family text NOT NULL CHECK (family IN ('hn', 'hf', 'github', 'vendor', 'x', 'producthunt', 'tiktok')),
  external_id text NOT NULL,
  title text NOT NULL,
  url text,
  name text,
  key text,
  metric numeric,
  prev_metric numeric,
  rank int,
  velocity_per_h numeric,
  robust_z numeric,
  is_launch boolean NOT NULL DEFAULT false,
  qualifies boolean NOT NULL DEFAULT false,
  reason text,
  source_time timestamptz NOT NULL,
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  prev_seen_at timestamptz,
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  event_id uuid REFERENCES public.lab_events(id) ON DELETE SET NULL,
  meta jsonb NOT NULL DEFAULT '{}'::jsonb,
  UNIQUE (workspace_id, source, external_id)
);
CREATE INDEX IF NOT EXISTS lab_radar_items_baseline ON public.lab_radar_items (workspace_id, source, first_seen_at);
CREATE INDEX IF NOT EXISTS lab_radar_items_event ON public.lab_radar_items (event_id) WHERE event_id IS NOT NULL;
SELECT public.fos_lab_policies('lab_radar_items');
GRANT USAGE, SELECT ON SEQUENCE public.lab_radar_items_id_seq TO fos_internal;

-- Events: the canonical key and aliases, candidate to confirmed (t0 rule),
-- the attention series behind spike or adopted, and the Wikipedia article.
ALTER TABLE public.lab_events
  ADD COLUMN IF NOT EXISTS key text,
  ADD COLUMN IF NOT EXISTS aliases text[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'confirmed' CHECK (status IN ('candidate', 'confirmed', 'expired', 'merged')),
  ADD COLUMN IF NOT EXISTS t0 timestamptz,
  ADD COLUMN IF NOT EXISTS t0_rule text CHECK (t0_rule IN ('vendor', 'two_sources', 'manual')),
  ADD COLUMN IF NOT EXISTS t0_revised_at timestamptz,
  ADD COLUMN IF NOT EXISTS confirmed_at timestamptz,
  ADD COLUMN IF NOT EXISTS wiki_article text,
  ADD COLUMN IF NOT EXISTS attention_json jsonb,
  ADD COLUMN IF NOT EXISTS class_basis text CHECK (class_basis IN ('wikipedia', 'hn')),
  ADD COLUMN IF NOT EXISTS wave_started_at timestamptz;
CREATE INDEX IF NOT EXISTS lab_events_key ON public.lab_events (workspace_id, key) WHERE merged_into IS NULL;

-- Coverage rows carry how they matched (name, family_version).
ALTER TABLE public.lab_event_coverage ADD COLUMN IF NOT EXISTS match_rule text;
