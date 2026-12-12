-- Backfill workspace_members for workspace owners who are missing their membership.
-- This fixes the case where workspaces exist but the owner has no membership record,
-- causing RLS to block access and the "No workspace selected" error.

INSERT INTO public.workspace_members (workspace_id, user_id, role)
SELECT w.id, w.owner_id, 'owner'
FROM public.workspaces w
LEFT JOIN public.workspace_members wm
  ON wm.workspace_id = w.id AND wm.user_id = w.owner_id
WHERE wm.workspace_id IS NULL;
