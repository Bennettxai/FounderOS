-- FounderOS M03 §4.2 _fos_05_radar (S13).
CREATE TABLE IF NOT EXISTS public.lab_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  name text NOT NULL,
  novelty text CHECK (novelty IN ('new_category', 'new_flagship', 'new_surface', 'point_release', 'ecosystem')),
  class text NOT NULL DEFAULT 'unknown' CHECK (class IN ('spike', 'adopted', 'unknown')),
  window_state text CHECK (window_state IN ('open', 'closing', 'closed')),
  window_opens_at timestamptz,
  window_closes_at timestamptz,
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  merged_into uuid REFERENCES public.lab_events(id) ON DELETE SET NULL,
  dismissed boolean NOT NULL DEFAULT false
);
SELECT public.fos_lab_policies('lab_events');
CREATE TABLE IF NOT EXISTS public.lab_event_pings (
  id bigserial PRIMARY KEY,
  event_id uuid NOT NULL REFERENCES public.lab_events(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  source text NOT NULL,
  at timestamptz NOT NULL,
  url text,
  weight numeric NOT NULL DEFAULT 1
);
SELECT public.fos_lab_policies('lab_event_pings');
CREATE TABLE IF NOT EXISTS public.lab_event_coverage (
  event_id uuid NOT NULL REFERENCES public.lab_events(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  post_id uuid NOT NULL REFERENCES public.posts(id) ON DELETE CASCADE,
  angle text NOT NULL,
  is_breakout boolean NOT NULL DEFAULT false,
  is_owned boolean NOT NULL DEFAULT false,
  confidence text NOT NULL DEFAULT 'low',
  confirmed boolean NOT NULL DEFAULT false,
  PRIMARY KEY (event_id, post_id)
);
SELECT public.fos_lab_policies('lab_event_coverage');
CREATE TABLE IF NOT EXISTS public.lab_brief (
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  day date NOT NULL,
  body_json jsonb NOT NULL,
  PRIMARY KEY (workspace_id, day)
);
SELECT public.fos_lab_policies('lab_brief');
