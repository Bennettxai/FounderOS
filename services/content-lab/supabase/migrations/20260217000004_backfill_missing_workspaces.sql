-- Backfill workspaces for existing users who don't have one.
-- This covers users created before the handle_new_user() trigger was added.
-- Specifically needed for roberto@lunivate.com (admin/owner account).

DO $$
DECLARE
  v_user RECORD;
  v_workspace_id UUID;
  v_user_name TEXT;
  v_slug TEXT;
BEGIN
  -- Find all auth users who do NOT own a workspace
  FOR v_user IN
    SELECT au.id, au.email, au.raw_user_meta_data
    FROM auth.users au
    LEFT JOIN public.workspaces w ON w.owner_id = au.id
    WHERE w.id IS NULL
  LOOP
    v_user_name := COALESCE(
      v_user.raw_user_meta_data->>'name',
      split_part(v_user.email, '@', 1)
    );

    -- Ensure user_profiles record exists
    INSERT INTO public.user_profiles (id, name, role)
    VALUES (v_user.id, v_user_name, 'creator_lead')
    ON CONFLICT (id) DO NOTHING;

    -- Generate unique slug from email
    v_slug := lower(regexp_replace(split_part(v_user.email, '@', 1), '[^a-z0-9-]', '-', 'g'));
    IF EXISTS (SELECT 1 FROM public.workspaces WHERE slug = v_slug) THEN
      v_slug := v_slug || '-' || substr(gen_random_uuid()::text, 1, 8);
    END IF;

    -- Create workspace
    INSERT INTO public.workspaces (id, name, slug, owner_id)
    VALUES (gen_random_uuid(), v_user_name || '''s Workspace', v_slug, v_user.id)
    RETURNING id INTO v_workspace_id;

    -- Add owner membership
    INSERT INTO public.workspace_members (workspace_id, user_id, role)
    VALUES (v_workspace_id, v_user.id, 'owner');

    RAISE NOTICE 'Created workspace % (slug: %) for user % (%)',
      v_workspace_id, v_slug, v_user_name, v_user.email;
  END LOOP;
END $$;
