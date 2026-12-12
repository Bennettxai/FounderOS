-- FounderOS M03 §4.2 _fos_08_ops (S06, S17, W14). One ledger: every cost the
-- fork incurs is one usage_outbox row, written in the same transaction as the
-- work; Go pulls it into fos_usage_events and acks it.
CREATE TABLE IF NOT EXISTS public.lab_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  fos_run_id uuid NOT NULL,
  batch_id uuid,
  line text NOT NULL,
  kind text NOT NULL,
  reservation_id uuid,
  max_usd numeric NOT NULL DEFAULT 0 CHECK (max_usd >= 0),
  state text NOT NULL DEFAULT 'queued' CHECK (state IN ('queued', 'running', 'done', 'failed', 'stopped')),
  progress_json jsonb NOT NULL DEFAULT '{"rows": []}'::jsonb,
  scope_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  est_usd numeric,
  actual_usd numeric,
  actual_source text CHECK (actual_source IN ('apify_run', 'tokens', 'minutes', 'unknown')),
  apify_run_ids text[] NOT NULL DEFAULT '{}',
  started_at timestamptz,
  finished_at timestamptz,
  error text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_lab_runs_fos ON public.lab_runs (workspace_id, fos_run_id);
SELECT public.fos_lab_policies('lab_runs');

CREATE TABLE IF NOT EXISTS public.usage_outbox (
  id bigserial PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  run_id uuid REFERENCES public.lab_runs(id) ON DELETE SET NULL,
  kind text NOT NULL CHECK (kind IN ('apify', 'llm', 'stt')),
  provider text NOT NULL,
  model text,
  quantity numeric NOT NULL DEFAULT 0,
  unit text NOT NULL,
  cost_usd numeric,
  tokens_in bigint,
  tokens_out bigint,
  provider_ref text,
  created_at timestamptz NOT NULL DEFAULT now(),
  acked_at timestamptz
);
CREATE INDEX IF NOT EXISTS idx_usage_outbox_pull ON public.usage_outbox (workspace_id, id) WHERE acked_at IS NULL;
SELECT public.fos_lab_policies('usage_outbox');
GRANT USAGE, SELECT ON SEQUENCE public.usage_outbox_id_seq TO fos_internal;
GRANT USAGE, SELECT ON SEQUENCE public.post_metrics_id_seq TO fos_internal;
GRANT USAGE, SELECT ON SEQUENCE public.creator_snapshots_id_seq TO fos_internal;
GRANT USAGE, SELECT ON SEQUENCE public.lab_event_pings_id_seq TO fos_internal;
GRANT USAGE, SELECT ON SEQUENCE public.lab_evals_id_seq TO fos_internal;

CREATE TABLE IF NOT EXISTS public.lab_pricing (
  actor_id text NOT NULL,
  event text NOT NULL,
  tier text NOT NULL,
  usd_per_unit numeric NOT NULL CHECK (usd_per_unit >= 0),
  source_url text,
  read_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (actor_id, event, tier)
);
GRANT SELECT ON public.lab_pricing TO fos_internal;

-- Schedule switches for free jobs (money jobs are Go's).
CREATE TABLE IF NOT EXISTS public.lab_schedule (
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  job text NOT NULL,
  enabled boolean NOT NULL DEFAULT true,
  cron text,
  PRIMARY KEY (workspace_id, job)
);
SELECT public.fos_lab_policies('lab_schedule');
