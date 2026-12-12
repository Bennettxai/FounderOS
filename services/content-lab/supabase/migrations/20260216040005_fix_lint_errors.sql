-- ============================================================================
-- Fix 5 function lint errors from supabase db lint:
--   2x pgcrypto functions not found (need extensions schema in search_path)
--   3x performance_score column missing on posts
-- ============================================================================

-- ============================================================================
-- FIX 1: Ensure pgcrypto extension exists
-- On Supabase hosted, extensions live in the 'extensions' schema
-- ============================================================================
CREATE EXTENSION IF NOT EXISTS pgcrypto SCHEMA extensions;

-- ============================================================================
-- FIX 2: set_workspace_secret — add extensions to search_path for pgcrypto
-- ============================================================================
CREATE OR REPLACE FUNCTION public.set_workspace_secret(
  p_workspace_id UUID,
  p_key_name TEXT,
  p_value TEXT
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = 'extensions, public'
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
    RAISE EXCEPTION 'Workspace encryption key not configured. Set app.settings.workspace_encryption_key in database settings.';
  END IF;

  INSERT INTO public.workspace_secrets (workspace_id, key_name, encrypted_value, key_hint)
  VALUES (
    p_workspace_id,
    p_key_name,
    pgp_sym_encrypt(p_value, v_encryption_key),
    RIGHT(p_value, 4)
  )
  ON CONFLICT (workspace_id, key_name) DO UPDATE SET
    encrypted_value = pgp_sym_encrypt(p_value, v_encryption_key),
    key_hint = RIGHT(p_value, 4),
    updated_at = now();
END;
$$;

-- ============================================================================
-- FIX 3: get_workspace_secret — add extensions to search_path for pgcrypto
-- ============================================================================
CREATE OR REPLACE FUNCTION public.get_workspace_secret(
  p_workspace_id UUID,
  p_key_name TEXT
)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = 'extensions, public'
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
    RAISE EXCEPTION 'Workspace encryption key not configured. Set app.settings.workspace_encryption_key in database settings.';
  END IF;

  RETURN pgp_sym_decrypt(v_encrypted, v_encryption_key);
END;
$$;

-- ============================================================================
-- FIX 4: Ensure performance_score column exists on posts
-- ============================================================================
ALTER TABLE public.posts ADD COLUMN IF NOT EXISTS performance_score DECIMAL(10,2) DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_posts_performance_score
  ON public.posts (performance_score DESC)
  WHERE performance_score > 0;

CREATE INDEX IF NOT EXISTS idx_posts_creator_performance
  ON public.posts (creator_id, performance_score DESC);

-- Backfill existing posts that have viral_score but no performance_score
UPDATE public.posts
SET performance_score = public.calculate_post_performance_score(
  COALESCE(views, 0), COALESCE(likes, 0), COALESCE(comments, 0),
  COALESCE(shares, 0), COALESCE(saves, 0), COALESCE(viral_score, 0)
)
WHERE viral_score > 0 AND (performance_score IS NULL OR performance_score = 0);
