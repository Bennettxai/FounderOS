-- ============================================================================
-- Production Hardening: Audit cleanup
--
-- Fixes:
--   C1: Duplicate timestamp resolved (040003_admin_api_key_toggle renamed to 040009)
--   C2: admin_toggle_workspace_key — add search_path + qualify tables
--   C3: Clean up orphaned pgcrypto wrappers from 040006
--   C4: Harden remaining SECURITY DEFINER functions (search_path = '' )
--       is_platform_admin, current_workspace_id, user_has_workspace_access,
--       list_workspace_secrets, delete_workspace_secret, lookup_user_by_email,
--       handle_new_user, user_workspace_role
-- ============================================================================

-- ============================================================================
-- FIX C2: admin_toggle_workspace_key — SECURITY DEFINER without search_path
-- ============================================================================
CREATE OR REPLACE FUNCTION public.admin_toggle_workspace_key(
  p_workspace_id UUID,
  p_key_name TEXT,
  p_enabled BOOLEAN
) RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_caller_admin BOOLEAN;
  v_current_keys TEXT[];
BEGIN
  SELECT is_platform_admin INTO v_caller_admin
  FROM public.user_profiles WHERE id = auth.uid();
  IF NOT v_caller_admin THEN
    RAISE EXCEPTION 'Only platform admins can toggle workspace keys';
  END IF;

  SELECT COALESCE(
    ARRAY(SELECT jsonb_array_elements_text(settings->'allowed_custom_keys')),
    ARRAY[]::TEXT[]
  ) INTO v_current_keys FROM public.workspaces WHERE id = p_workspace_id;

  IF p_enabled AND NOT (p_key_name = ANY(v_current_keys)) THEN
    UPDATE public.workspaces
    SET settings = jsonb_set(
      COALESCE(settings, '{}'::jsonb),
      '{allowed_custom_keys}',
      to_jsonb(array_append(v_current_keys, p_key_name))
    ), updated_at = now()
    WHERE id = p_workspace_id;
  ELSIF NOT p_enabled AND p_key_name = ANY(v_current_keys) THEN
    UPDATE public.workspaces
    SET settings = jsonb_set(
      COALESCE(settings, '{}'::jsonb),
      '{allowed_custom_keys}',
      to_jsonb(array_remove(v_current_keys, p_key_name))
    ), updated_at = now()
    WHERE id = p_workspace_id;

    DELETE FROM public.workspace_secrets
    WHERE workspace_id = p_workspace_id AND key_name = p_key_name;
  END IF;
END;
$$;

-- ============================================================================
-- FIX C3: Drop orphaned pgcrypto wrapper functions from 040006
-- These were created conditionally but are no longer used after 040007
-- ============================================================================
DO $$
BEGIN
  -- Only drop if they exist and are actually wrappers (LANGUAGE sql)
  -- The real pgcrypto functions are LANGUAGE c, so this is safe
  IF EXISTS (
    SELECT 1 FROM pg_proc p
    JOIN pg_namespace n ON p.pronamespace = n.oid
    WHERE n.nspname = 'extensions' AND p.proname = 'pgp_sym_encrypt'
      AND p.prolang = (SELECT oid FROM pg_language WHERE lanname = 'sql')
  ) THEN
    DROP FUNCTION extensions.pgp_sym_encrypt(TEXT, TEXT);
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_proc p
    JOIN pg_namespace n ON p.pronamespace = n.oid
    WHERE n.nspname = 'extensions' AND p.proname = 'pgp_sym_decrypt'
      AND p.prolang = (SELECT oid FROM pg_language WHERE lanname = 'sql')
  ) THEN
    DROP FUNCTION extensions.pgp_sym_decrypt(BYTEA, TEXT);
  END IF;
END $$;

-- ============================================================================
-- FIX C4: Harden remaining SECURITY DEFINER functions
-- Change SET search_path = public → SET search_path = ''
-- All table refs already use public. prefix in function bodies
-- ============================================================================

-- is_platform_admin
CREATE OR REPLACE FUNCTION public.is_platform_admin()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT COALESCE(
    (SELECT is_platform_admin FROM public.user_profiles WHERE id = auth.uid()),
    false
  );
$$;

-- current_workspace_id
CREATE OR REPLACE FUNCTION public.current_workspace_id()
RETURNS UUID
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ws_id UUID;
  v_header TEXT;
BEGIN
  v_header := current_setting('request.headers', true)::json->>'x-workspace-id';

  IF v_header IS NOT NULL AND v_header != '' THEN
    v_ws_id := v_header::UUID;

    IF EXISTS (
      SELECT 1 FROM public.workspace_members
      WHERE workspace_id = v_ws_id AND user_id = auth.uid()
    ) OR public.is_platform_admin() THEN
      RETURN v_ws_id;
    END IF;
  END IF;

  SELECT w.id INTO v_ws_id
  FROM public.workspaces w
  WHERE w.owner_id = auth.uid()
  ORDER BY w.created_at ASC
  LIMIT 1;

  RETURN v_ws_id;
END;
$$;

-- user_has_workspace_access
CREATE OR REPLACE FUNCTION public.user_has_workspace_access(p_workspace_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT
    public.is_platform_admin()
    OR EXISTS (
      SELECT 1 FROM public.workspace_members
      WHERE workspace_id = p_workspace_id AND user_id = auth.uid()
    );
$$;

-- user_workspace_role
CREATE OR REPLACE FUNCTION public.user_workspace_role(p_workspace_id UUID)
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT role FROM public.workspace_members
  WHERE workspace_id = p_workspace_id AND user_id = auth.uid()
  LIMIT 1;
$$;

-- list_workspace_secrets
CREATE OR REPLACE FUNCTION public.list_workspace_secrets(p_workspace_id UUID)
RETURNS TABLE (key_name TEXT, key_hint TEXT, updated_at TIMESTAMPTZ)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NOT public.user_has_workspace_access(p_workspace_id) THEN
    RAISE EXCEPTION 'Access denied';
  END IF;

  RETURN QUERY
  SELECT ws.key_name, ws.key_hint, ws.updated_at
  FROM public.workspace_secrets ws
  WHERE ws.workspace_id = p_workspace_id
  ORDER BY ws.key_name;
END;
$$;

-- delete_workspace_secret
CREATE OR REPLACE FUNCTION public.delete_workspace_secret(
  p_workspace_id UUID,
  p_key_name TEXT
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_role TEXT;
BEGIN
  SELECT role INTO v_role
  FROM public.workspace_members
  WHERE workspace_id = p_workspace_id AND user_id = auth.uid();

  IF v_role IS NULL AND NOT public.is_platform_admin() THEN
    RAISE EXCEPTION 'Access denied';
  END IF;

  IF v_role NOT IN ('owner', 'admin') AND NOT public.is_platform_admin() THEN
    RAISE EXCEPTION 'Access denied: requires owner or admin role';
  END IF;

  DELETE FROM public.workspace_secrets
  WHERE workspace_id = p_workspace_id AND key_name = p_key_name;
END;
$$;

-- lookup_user_by_email
CREATE OR REPLACE FUNCTION public.lookup_user_by_email(p_email TEXT)
RETURNS TABLE (id UUID)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT au.id
  FROM auth.users au
  WHERE au.email = lower(p_email)
  LIMIT 1;
$$;

-- handle_new_user
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_workspace_id UUID;
  v_user_name TEXT;
  v_slug TEXT;
BEGIN
  v_user_name := COALESCE(NEW.raw_user_meta_data->>'name', split_part(NEW.email, '@', 1));

  INSERT INTO public.user_profiles (id, name, role)
  VALUES (NEW.id, v_user_name, 'creator_lead')
  ON CONFLICT (id) DO NOTHING;

  v_slug := lower(regexp_replace(split_part(NEW.email, '@', 1), '[^a-z0-9-]', '-', 'g'));
  IF EXISTS (SELECT 1 FROM public.workspaces WHERE slug = v_slug) THEN
    v_slug := v_slug || '-' || substr(gen_random_uuid()::text, 1, 8);
  END IF;

  INSERT INTO public.workspaces (id, name, slug, owner_id)
  VALUES (gen_random_uuid(), v_user_name || '''s Workspace', v_slug, NEW.id)
  RETURNING id INTO v_workspace_id;

  INSERT INTO public.workspace_members (workspace_id, user_id, role)
  VALUES (v_workspace_id, NEW.id, 'owner');

  RETURN NEW;
END;
$$;
