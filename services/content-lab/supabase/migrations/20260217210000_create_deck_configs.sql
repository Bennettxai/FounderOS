-- ============================================================================
-- Deck Configs — persists user column layout per workspace
--
-- Stores the full column array as JSONB so the frontend can save/load
-- the entire deck state in one round-trip. One row per user per workspace.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.deck_configs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  columns_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(workspace_id, user_id)
);

-- Validate columns_json is always an array
ALTER TABLE public.deck_configs
  ADD CONSTRAINT deck_configs_columns_is_array
  CHECK (jsonb_typeof(columns_json) = 'array');

-- Index for fast lookup
CREATE INDEX IF NOT EXISTS idx_deck_configs_workspace_user
  ON public.deck_configs(workspace_id, user_id);

-- Auto-update timestamp
DROP TRIGGER IF EXISTS update_deck_configs_updated_at ON public.deck_configs;
CREATE TRIGGER update_deck_configs_updated_at
  BEFORE UPDATE ON public.deck_configs
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- RLS
ALTER TABLE public.deck_configs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can view own deck configs" ON public.deck_configs;
CREATE POLICY "Users can view own deck configs"
  ON public.deck_configs FOR SELECT TO authenticated
  USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can create own deck configs" ON public.deck_configs;
CREATE POLICY "Users can create own deck configs"
  ON public.deck_configs FOR INSERT TO authenticated
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can update own deck configs" ON public.deck_configs;
CREATE POLICY "Users can update own deck configs"
  ON public.deck_configs FOR UPDATE TO authenticated
  USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can delete own deck configs" ON public.deck_configs;
CREATE POLICY "Users can delete own deck configs"
  ON public.deck_configs FOR DELETE TO authenticated
  USING (auth.uid() = user_id);

-- Grants
GRANT SELECT, INSERT, UPDATE, DELETE ON public.deck_configs TO authenticated;
GRANT ALL ON public.deck_configs TO service_role;

-- Notify PostgREST
NOTIFY pgrst, 'reload schema';
