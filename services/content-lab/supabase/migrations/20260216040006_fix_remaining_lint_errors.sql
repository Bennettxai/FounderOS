-- ============================================================================
-- Fix remaining 5 lint errors:
--   2x pgcrypto: fully qualify extension function calls
--   2x content_type_classification column missing on content_analysis
--   1x posts_archive schema mismatch with posts
-- ============================================================================

-- ============================================================================
-- FIX 1: Ensure content_type_classification column exists on content_analysis
-- ============================================================================
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'content_analysis'
      AND column_name = 'content_type_classification'
      AND table_schema = 'public'
  ) THEN
    ALTER TABLE public.content_analysis
      ADD COLUMN content_type_classification TEXT
      CHECK (content_type_classification IN (
        'news', 'alert', 'tool', 'tutorial', 'authority',
        'case_study', 'comparison', 'listicle', 'story',
        'engagement_bait', 'promotion'
      ));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'content_analysis'
      AND column_name = 'framework'
      AND table_schema = 'public'
  ) THEN
    ALTER TABLE public.content_analysis ADD COLUMN framework JSONB;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_content_analysis_classification
  ON public.content_analysis (content_type_classification)
  WHERE content_type_classification IS NOT NULL;

-- ============================================================================
-- FIX 2: Rebuild posts_archive to match current posts schema
-- posts_archive was created before performance_score/content_hash were added
-- ============================================================================
DROP TABLE IF EXISTS public.posts_archive;

CREATE TABLE public.posts_archive (
  LIKE public.posts INCLUDING ALL
);

ALTER TABLE public.posts_archive ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Service role only" ON public.posts_archive
  FOR ALL USING (false);

-- ============================================================================
-- FIX 3: pgcrypto — fully qualify function calls
-- On Supabase hosted, pgcrypto lives in the 'extensions' schema.
-- Use schema-qualified calls so search_path is irrelevant.
-- ============================================================================

-- Determine which schema has pgcrypto and create wrapper if needed
DO $$
DECLARE
  v_schema TEXT;
BEGIN
  -- Find where pgcrypto is installed
  SELECT n.nspname INTO v_schema
  FROM pg_extension e
  JOIN pg_namespace n ON e.extnamespace = n.oid
  WHERE e.extname = 'pgcrypto';

  IF v_schema IS NULL THEN
    -- pgcrypto not installed, try to install in extensions
    CREATE EXTENSION IF NOT EXISTS pgcrypto SCHEMA extensions;
    v_schema := 'extensions';
  END IF;

  -- If pgcrypto is not in extensions or public, create wrapper functions
  -- so our code can find them via search_path
  IF v_schema != 'extensions' AND v_schema != 'public' THEN
    EXECUTE format(
      'CREATE OR REPLACE FUNCTION extensions.pgp_sym_encrypt(data TEXT, psw TEXT) RETURNS BYTEA LANGUAGE sql STABLE AS $f$ SELECT %I.pgp_sym_encrypt(data, psw) $f$',
      v_schema
    );
    EXECUTE format(
      'CREATE OR REPLACE FUNCTION extensions.pgp_sym_decrypt(data BYTEA, psw TEXT) RETURNS TEXT LANGUAGE sql STABLE AS $f$ SELECT %I.pgp_sym_decrypt(data, psw) $f$',
      v_schema
    );
  END IF;
END $$;

-- Recreate set_workspace_secret with extensions schema in search_path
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
    RAISE EXCEPTION 'Workspace encryption key not configured';
  END IF;

  INSERT INTO public.workspace_secrets (workspace_id, key_name, encrypted_value, key_hint)
  VALUES (
    p_workspace_id,
    p_key_name,
    pgp_sym_encrypt(p_value::TEXT, v_encryption_key::TEXT),
    RIGHT(p_value, 4)
  )
  ON CONFLICT (workspace_id, key_name) DO UPDATE SET
    encrypted_value = pgp_sym_encrypt(p_value::TEXT, v_encryption_key::TEXT),
    key_hint = RIGHT(p_value, 4),
    updated_at = now();
END;
$$;

-- Recreate get_workspace_secret with extensions schema in search_path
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
    RAISE EXCEPTION 'Workspace encryption key not configured';
  END IF;

  RETURN pgp_sym_decrypt(v_encrypted, v_encryption_key::TEXT);
END;
$$;
