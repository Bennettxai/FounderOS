-- ============================================================================
-- Fix pgcrypto lint errors: use fully schema-qualified function calls
-- extensions.pgp_sym_encrypt / extensions.pgp_sym_decrypt
-- ============================================================================

-- Recreate set_workspace_secret with fully qualified pgcrypto calls
CREATE OR REPLACE FUNCTION public.set_workspace_secret(
  p_workspace_id UUID,
  p_key_name TEXT,
  p_value TEXT
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_role TEXT;
  v_encryption_key TEXT;
BEGIN
  SELECT role INTO v_role
  FROM public.workspace_members
  WHERE workspace_id = p_workspace_id AND user_id = auth.uid();

  IF v_role IS NULL AND NOT public.is_platform_admin() THEN
    RAISE EXCEPTION 'Access denied: not a member of this workspace';
  END IF;

  IF v_role NOT IN ('owner', 'admin') AND NOT public.is_platform_admin() THEN
    RAISE EXCEPTION 'Access denied: requires owner or admin role';
  END IF;

  v_encryption_key := current_setting('app.settings.workspace_encryption_key', true);
  IF v_encryption_key IS NULL OR v_encryption_key = '' THEN
    RAISE EXCEPTION 'Workspace encryption key not configured';
  END IF;

  INSERT INTO public.workspace_secrets (workspace_id, key_name, encrypted_value, key_hint)
  VALUES (
    p_workspace_id,
    p_key_name,
    extensions.pgp_sym_encrypt(p_value::TEXT, v_encryption_key::TEXT),
    RIGHT(p_value, 4)
  )
  ON CONFLICT (workspace_id, key_name) DO UPDATE SET
    encrypted_value = extensions.pgp_sym_encrypt(p_value::TEXT, v_encryption_key::TEXT),
    key_hint = RIGHT(p_value, 4),
    updated_at = now();
END;
$$;

-- Recreate get_workspace_secret with fully qualified pgcrypto calls
CREATE OR REPLACE FUNCTION public.get_workspace_secret(
  p_workspace_id UUID,
  p_key_name TEXT
)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_encrypted BYTEA;
  v_encryption_key TEXT;
BEGIN
  SELECT encrypted_value INTO v_encrypted
  FROM public.workspace_secrets
  WHERE workspace_id = p_workspace_id AND key_name = p_key_name;

  IF v_encrypted IS NULL THEN
    RETURN NULL;
  END IF;

  v_encryption_key := current_setting('app.settings.workspace_encryption_key', true);
  IF v_encryption_key IS NULL OR v_encryption_key = '' THEN
    RAISE EXCEPTION 'Workspace encryption key not configured';
  END IF;

  RETURN extensions.pgp_sym_decrypt(v_encrypted, v_encryption_key::TEXT);
END;
$$;
