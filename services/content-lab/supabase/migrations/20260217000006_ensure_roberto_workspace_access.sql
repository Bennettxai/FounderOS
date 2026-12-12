-- Ensure roberto@lunivate.com has full workspace access.
-- Belt-and-suspenders fix: guarantees user_profiles, workspace, membership, and admin flag.

DO $$
DECLARE
  v_user_id UUID;
  v_workspace_id UUID;
  v_user_name TEXT;
  v_slug TEXT;
  v_has_profile BOOLEAN;
  v_has_workspace BOOLEAN;
  v_has_membership BOOLEAN;
BEGIN
  -- 1. Get Roberto's auth user ID
  SELECT id INTO v_user_id
  FROM auth.users
  WHERE email = 'roberto@lunivate.com'
  LIMIT 1;

  IF v_user_id IS NULL THEN
    RAISE NOTICE 'User roberto@lunivate.com not found in auth.users — nothing to fix';
    RETURN;
  END IF;

  RAISE NOTICE 'Found user roberto@lunivate.com with ID: %', v_user_id;

  -- 2. Ensure user_profiles row exists with is_platform_admin = true
  SELECT EXISTS(SELECT 1 FROM public.user_profiles WHERE id = v_user_id) INTO v_has_profile;

  IF NOT v_has_profile THEN
    INSERT INTO public.user_profiles (id, name, role, is_platform_admin)
    VALUES (v_user_id, 'Roberto Huacuja Luna', 'creator_lead', true);
    RAISE NOTICE 'Created user_profiles row with is_platform_admin=true';
  ELSE
    UPDATE public.user_profiles
    SET is_platform_admin = true
    WHERE id = v_user_id AND (is_platform_admin IS NULL OR is_platform_admin = false);

    IF FOUND THEN
      RAISE NOTICE 'Updated is_platform_admin to true';
    ELSE
      RAISE NOTICE 'is_platform_admin was already true';
    END IF;
  END IF;

  -- 3. Ensure workspace exists
  SELECT id INTO v_workspace_id
  FROM public.workspaces
  WHERE owner_id = v_user_id
  LIMIT 1;

  IF v_workspace_id IS NULL THEN
    v_slug := 'roberto';
    IF EXISTS (SELECT 1 FROM public.workspaces WHERE slug = v_slug) THEN
      v_slug := v_slug || '-' || substr(gen_random_uuid()::text, 1, 8);
    END IF;

    INSERT INTO public.workspaces (id, name, slug, owner_id)
    VALUES (gen_random_uuid(), 'Roberto''s Workspace', v_slug, v_user_id)
    RETURNING id INTO v_workspace_id;

    RAISE NOTICE 'Created workspace: % (slug: %)', v_workspace_id, v_slug;
  ELSE
    RAISE NOTICE 'Workspace already exists: %', v_workspace_id;
  END IF;

  -- 4. Ensure workspace_members row exists with role='owner'
  SELECT EXISTS(
    SELECT 1 FROM public.workspace_members
    WHERE workspace_id = v_workspace_id AND user_id = v_user_id
  ) INTO v_has_membership;

  IF NOT v_has_membership THEN
    INSERT INTO public.workspace_members (workspace_id, user_id, role)
    VALUES (v_workspace_id, v_user_id, 'owner');
    RAISE NOTICE 'Created workspace_members row (role=owner)';
  ELSE
    -- Make sure role is 'owner' not something lesser
    UPDATE public.workspace_members
    SET role = 'owner'
    WHERE workspace_id = v_workspace_id AND user_id = v_user_id AND role != 'owner';

    IF FOUND THEN
      RAISE NOTICE 'Upgraded membership role to owner';
    ELSE
      RAISE NOTICE 'Membership already exists with role=owner';
    END IF;
  END IF;

  RAISE NOTICE 'Done — roberto@lunivate.com should now have full workspace access';
END $$;
