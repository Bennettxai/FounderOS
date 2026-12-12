-- RPC function to ensure a user has a workspace + membership.
-- Called from the frontend WorkspaceContext as a fallback when no workspace is found.
-- Returns the workspace row.

CREATE OR REPLACE FUNCTION public.ensure_user_workspace(
  p_user_id UUID DEFAULT auth.uid(),
  p_slug TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_workspace RECORD;
  v_slug TEXT;
BEGIN
  -- Only allow users to ensure their own workspace (or platform admins for anyone)
  IF p_user_id != auth.uid() AND NOT public.is_platform_admin() THEN
    RAISE EXCEPTION 'Not authorized';
  END IF;

  -- Check for existing workspace owned by this user
  SELECT * INTO v_workspace
  FROM public.workspaces
  WHERE owner_id = p_user_id
  LIMIT 1;

  IF v_workspace.id IS NOT NULL THEN
    -- Ensure membership exists
    INSERT INTO public.workspace_members (workspace_id, user_id, role)
    VALUES (v_workspace.id, p_user_id, 'owner')
    ON CONFLICT (workspace_id, user_id) DO NOTHING;

    RETURN to_jsonb(v_workspace);
  END IF;

  -- Create a new workspace
  v_slug := COALESCE(p_slug, substr(p_user_id::text, 1, 8));
  IF EXISTS (SELECT 1 FROM public.workspaces WHERE slug = v_slug) THEN
    v_slug := v_slug || '-' || substr(gen_random_uuid()::text, 1, 8);
  END IF;

  INSERT INTO public.workspaces (id, name, slug, owner_id)
  VALUES (gen_random_uuid(), v_slug || '''s Workspace', v_slug, p_user_id)
  RETURNING * INTO v_workspace;

  INSERT INTO public.workspace_members (workspace_id, user_id, role)
  VALUES (v_workspace.id, p_user_id, 'owner');

  RETURN to_jsonb(v_workspace);
END;
$$;

-- Grant execute to authenticated users
GRANT EXECUTE ON FUNCTION public.ensure_user_workspace(UUID, TEXT) TO authenticated;
