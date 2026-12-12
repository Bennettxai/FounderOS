-- Admin-only RPC to toggle custom API key permission per workspace
-- Uses workspaces.settings JSONB: { "allowed_custom_keys": ["apify_token", "ai_gateway_key"] }

CREATE OR REPLACE FUNCTION admin_toggle_workspace_key(
  p_workspace_id UUID,
  p_key_name TEXT,
  p_enabled BOOLEAN
) RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
  v_caller_admin BOOLEAN;
  v_current_keys TEXT[];
BEGIN
  -- Check caller is platform admin
  SELECT is_platform_admin INTO v_caller_admin
  FROM user_profiles WHERE id = auth.uid();
  IF NOT v_caller_admin THEN
    RAISE EXCEPTION 'Only platform admins can toggle workspace keys';
  END IF;

  -- Get current allowed keys
  SELECT COALESCE(
    ARRAY(SELECT jsonb_array_elements_text(settings->'allowed_custom_keys')),
    ARRAY[]::TEXT[]
  ) INTO v_current_keys FROM workspaces WHERE id = p_workspace_id;

  IF p_enabled AND NOT (p_key_name = ANY(v_current_keys)) THEN
    -- Add key
    UPDATE workspaces
    SET settings = jsonb_set(
      COALESCE(settings, '{}'::jsonb),
      '{allowed_custom_keys}',
      to_jsonb(array_append(v_current_keys, p_key_name))
    ), updated_at = now()
    WHERE id = p_workspace_id;
  ELSIF NOT p_enabled AND p_key_name = ANY(v_current_keys) THEN
    -- Remove key and delete the secret if it exists
    UPDATE workspaces
    SET settings = jsonb_set(
      COALESCE(settings, '{}'::jsonb),
      '{allowed_custom_keys}',
      to_jsonb(array_remove(v_current_keys, p_key_name))
    ), updated_at = now()
    WHERE id = p_workspace_id;

    DELETE FROM workspace_secrets
    WHERE workspace_id = p_workspace_id AND key_name = p_key_name;
  END IF;
END;
$$;
