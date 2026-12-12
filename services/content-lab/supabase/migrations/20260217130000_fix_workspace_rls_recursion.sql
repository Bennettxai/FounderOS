-- ============================================================================
-- Fix infinite recursion in workspace_members and workspaces RLS policies
--
-- ROOT CAUSE: The SELECT policies on workspace_members and workspaces
-- contain inline subqueries against workspace_members. When PostgreSQL
-- evaluates those subqueries, it re-applies the workspace_members SELECT
-- policy, which triggers the same subquery again → infinite recursion.
--
-- FIX: Replace all inline workspace_members subqueries with calls to
-- SECURITY DEFINER helper functions (user_has_workspace_access,
-- user_workspace_role). SECURITY DEFINER functions run as the function
-- owner (postgres), bypassing RLS entirely and breaking the recursion.
-- ============================================================================

-- ============================================================================
-- 1. FIX workspace_members POLICIES
-- ============================================================================

-- Drop ALL existing policies on workspace_members (broken and any partial fixes)
DROP POLICY IF EXISTS "Members can view co-members" ON public.workspace_members;
DROP POLICY IF EXISTS "Owners and admins can add members" ON public.workspace_members;
DROP POLICY IF EXISTS "Owners and admins can update members" ON public.workspace_members;
DROP POLICY IF EXISTS "Owners and admins can remove members" ON public.workspace_members;
DROP POLICY IF EXISTS "ws_select" ON public.workspace_members;
DROP POLICY IF EXISTS "ws_insert" ON public.workspace_members;
DROP POLICY IF EXISTS "ws_update" ON public.workspace_members;
DROP POLICY IF EXISTS "ws_delete" ON public.workspace_members;

-- Ensure RLS is enabled
ALTER TABLE public.workspace_members ENABLE ROW LEVEL SECURITY;

-- SELECT: Use SECURITY DEFINER function to avoid recursion
CREATE POLICY "ws_members_select" ON public.workspace_members
  FOR SELECT TO authenticated
  USING (
    public.user_has_workspace_access(workspace_id)
  );

-- INSERT: Owners/admins can add members, platform admins can add anywhere
CREATE POLICY "ws_members_insert" ON public.workspace_members
  FOR INSERT TO authenticated
  WITH CHECK (
    public.is_platform_admin()
    OR public.user_workspace_role(workspace_id) IN ('owner', 'admin')
  );

-- UPDATE: Owners/admins can update members
CREATE POLICY "ws_members_update" ON public.workspace_members
  FOR UPDATE TO authenticated
  USING (
    public.is_platform_admin()
    OR public.user_workspace_role(workspace_id) IN ('owner', 'admin')
  );

-- DELETE: Owners/admins can remove, users can remove themselves
CREATE POLICY "ws_members_delete" ON public.workspace_members
  FOR DELETE TO authenticated
  USING (
    public.is_platform_admin()
    OR user_id = auth.uid()
    OR public.user_workspace_role(workspace_id) IN ('owner', 'admin')
  );

-- ============================================================================
-- 2. FIX workspaces SELECT POLICY
--    The existing policy has an inline subquery on workspace_members,
--    which triggers the workspace_members RLS → recursion.
-- ============================================================================

DROP POLICY IF EXISTS "Users can view their workspaces" ON public.workspaces;

CREATE POLICY "Users can view their workspaces" ON public.workspaces
  FOR SELECT TO authenticated
  USING (
    public.is_platform_admin()
    OR public.user_has_workspace_access(id)
  );

-- ============================================================================
-- 3. Notify PostgREST to reload schema cache
-- ============================================================================
NOTIFY pgrst, 'reload schema';
