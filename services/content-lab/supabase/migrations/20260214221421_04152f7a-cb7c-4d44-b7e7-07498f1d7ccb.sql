-- Fix infinite recursion in workspace_members RLS policies
-- The problem: policies query workspace_members while being evaluated ON workspace_members

-- Drop all existing broken policies
DROP POLICY IF EXISTS "Members can view co-members" ON public.workspace_members;
DROP POLICY IF EXISTS "Owners and admins can add members" ON public.workspace_members;
DROP POLICY IF EXISTS "Owners and admins can update members" ON public.workspace_members;
DROP POLICY IF EXISTS "Owners and admins can remove members" ON public.workspace_members;

-- SELECT: users can see memberships for workspaces they belong to
-- Uses SECURITY DEFINER function to avoid recursion
CREATE POLICY "ws_select" ON public.workspace_members
  FOR SELECT USING (
    user_has_workspace_access(workspace_id)
  );

-- INSERT: owners and admins can add members
-- Uses a SECURITY DEFINER helper to check role without recursion
CREATE OR REPLACE FUNCTION public.user_workspace_role(p_workspace_id uuid)
  RETURNS text
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path = public
AS $$
  SELECT role FROM public.workspace_members
  WHERE workspace_id = p_workspace_id AND user_id = auth.uid()
  LIMIT 1;
$$;

CREATE POLICY "ws_insert" ON public.workspace_members
  FOR INSERT WITH CHECK (
    is_platform_admin()
    OR user_workspace_role(workspace_id) IN ('owner', 'admin')
  );

-- UPDATE: owners and admins can update members
CREATE POLICY "ws_update" ON public.workspace_members
  FOR UPDATE USING (
    is_platform_admin()
    OR user_workspace_role(workspace_id) IN ('owner', 'admin')
  );

-- DELETE: owners/admins can remove, or users can remove themselves
CREATE POLICY "ws_delete" ON public.workspace_members
  FOR DELETE USING (
    is_platform_admin()
    OR user_id = auth.uid()
    OR user_workspace_role(workspace_id) IN ('owner', 'admin')
  );
