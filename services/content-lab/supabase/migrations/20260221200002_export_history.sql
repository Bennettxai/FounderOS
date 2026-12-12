CREATE TABLE IF NOT EXISTS public.export_history (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES auth.users(id),
  format TEXT NOT NULL CHECK (format IN ('csv', 'pdf')),
  export_type TEXT NOT NULL CHECK (export_type IN ('posts', 'analytics', 'signals')),
  row_count INT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE public.export_history ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Users see own exports" ON public.export_history
  FOR SELECT USING (user_id = auth.uid());
