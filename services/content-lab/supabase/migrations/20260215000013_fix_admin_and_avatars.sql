-- ============================================================================
-- Fix Roberto's admin access + Create avatars storage bucket
-- All statements are idempotent (safe to re-run)
-- ============================================================================

-- 1. Ensure Roberto is platform admin
DO $$
DECLARE
  v_roberto_id UUID;
  v_ws_id UUID;
BEGIN
  SELECT id INTO v_roberto_id
  FROM auth.users
  WHERE email = 'roberto@lunivate.com'
  LIMIT 1;

  IF v_roberto_id IS NOT NULL THEN
    -- Set platform admin flag
    UPDATE public.user_profiles
    SET is_platform_admin = true
    WHERE id = v_roberto_id;

    -- Ensure workspace exists
    SELECT id INTO v_ws_id
    FROM public.workspaces
    WHERE owner_id = v_roberto_id
    LIMIT 1;

    IF v_ws_id IS NULL THEN
      INSERT INTO public.workspaces (name, slug, owner_id)
      VALUES ('Roberto''s Workspace', 'roberto', v_roberto_id)
      RETURNING id INTO v_ws_id;
    END IF;

    -- Ensure workspace_members entry with role='owner'
    INSERT INTO public.workspace_members (workspace_id, user_id, role)
    VALUES (v_ws_id, v_roberto_id, 'owner')
    ON CONFLICT (workspace_id, user_id) DO UPDATE SET role = 'owner';
  END IF;
END $$;

-- 2. Create avatars storage bucket (public, image-only, 2MB limit)
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'avatars',
  'avatars',
  true,
  2097152, -- 2MB
  ARRAY['image/jpeg', 'image/png', 'image/gif', 'image/webp']
)
ON CONFLICT (id) DO UPDATE SET
  public = true,
  file_size_limit = 2097152,
  allowed_mime_types = ARRAY['image/jpeg', 'image/png', 'image/gif', 'image/webp'];

-- 3. Storage policies for avatars bucket
-- Public read access
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE policyname = 'Public avatar read access'
      AND tablename = 'objects'
      AND schemaname = 'storage'
  ) THEN
    CREATE POLICY "Public avatar read access"
      ON storage.objects FOR SELECT
      TO public
      USING (bucket_id = 'avatars');
  END IF;
END $$;

-- Authenticated users can upload their own avatar
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE policyname = 'Users can upload own avatar'
      AND tablename = 'objects'
      AND schemaname = 'storage'
  ) THEN
    CREATE POLICY "Users can upload own avatar"
      ON storage.objects FOR INSERT
      TO authenticated
      WITH CHECK (
        bucket_id = 'avatars'
        AND (storage.foldername(name))[1] = auth.uid()::text
      );
  END IF;
END $$;

-- Authenticated users can update their own avatar
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE policyname = 'Users can update own avatar'
      AND tablename = 'objects'
      AND schemaname = 'storage'
  ) THEN
    CREATE POLICY "Users can update own avatar"
      ON storage.objects FOR UPDATE
      TO authenticated
      USING (
        bucket_id = 'avatars'
        AND (storage.foldername(name))[1] = auth.uid()::text
      );
  END IF;
END $$;

-- Authenticated users can delete their own avatar
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE policyname = 'Users can delete own avatar'
      AND tablename = 'objects'
      AND schemaname = 'storage'
  ) THEN
    CREATE POLICY "Users can delete own avatar"
      ON storage.objects FOR DELETE
      TO authenticated
      USING (
        bucket_id = 'avatars'
        AND (storage.foldername(name))[1] = auth.uid()::text
      );
  END IF;
END $$;

-- ============================================================================
-- DONE: Admin access fixed, avatars bucket ready
-- ============================================================================
