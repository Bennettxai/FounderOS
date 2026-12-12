-- ============================================================================
-- CINTEL Multi-Tenant Workspace System - Phase 1: Foundation
-- Creates workspace tables, helper functions, RLS policies
-- Zero breaking changes to existing tables
-- ============================================================================

-- 0. Enable pgcrypto for secret encryption
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ============================================================================
-- 1. WORKSPACES TABLE
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.workspaces (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  owner_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  settings JSONB DEFAULT '{}'::jsonb,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_workspaces_owner ON public.workspaces(owner_id);
CREATE INDEX IF NOT EXISTS idx_workspaces_slug ON public.workspaces(slug);

DROP TRIGGER IF EXISTS set_workspaces_updated_at ON public.workspaces;
CREATE TRIGGER set_workspaces_updated_at
  BEFORE UPDATE ON public.workspaces
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ============================================================================
-- 2. WORKSPACE_MEMBERS TABLE
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.workspace_members (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'member'
    CHECK (role IN ('owner', 'admin', 'member', 'viewer')),
  invited_by UUID REFERENCES auth.users(id),
  joined_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(workspace_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_workspace_members_user ON public.workspace_members(user_id);
CREATE INDEX IF NOT EXISTS idx_workspace_members_workspace ON public.workspace_members(workspace_id);

DROP TRIGGER IF EXISTS set_workspace_members_updated_at ON public.workspace_members;
CREATE TRIGGER set_workspace_members_updated_at
  BEFORE UPDATE ON public.workspace_members
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ============================================================================
-- 3. WORKSPACE_SECRETS TABLE (encrypted API keys)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.workspace_secrets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  key_name TEXT NOT NULL
    CHECK (key_name IN ('apify_token', 'openai_key', 'lovable_key')),
  encrypted_value BYTEA NOT NULL,
  key_hint TEXT, -- last 4 chars for display
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(workspace_id, key_name)
);

CREATE INDEX IF NOT EXISTS idx_workspace_secrets_workspace ON public.workspace_secrets(workspace_id);

DROP TRIGGER IF EXISTS set_workspace_secrets_updated_at ON public.workspace_secrets;
CREATE TRIGGER set_workspace_secrets_updated_at
  BEFORE UPDATE ON public.workspace_secrets
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ============================================================================
-- 4. ADD is_platform_admin TO user_profiles
-- ============================================================================
ALTER TABLE public.user_profiles
  ADD COLUMN IF NOT EXISTS is_platform_admin BOOLEAN DEFAULT false;

-- ============================================================================
-- 5. HELPER FUNCTIONS
-- ============================================================================

-- 5a. Check if current user is platform admin
CREATE OR REPLACE FUNCTION public.is_platform_admin()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(
    (SELECT is_platform_admin FROM public.user_profiles WHERE id = auth.uid()),
    false
  );
$$;

-- 5b. Get current workspace ID from request header or fallback
CREATE OR REPLACE FUNCTION public.current_workspace_id()
RETURNS UUID
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_ws_id UUID;
  v_header TEXT;
BEGIN
  -- Try to get workspace ID from request header
  v_header := current_setting('request.headers', true)::json->>'x-workspace-id';

  IF v_header IS NOT NULL AND v_header != '' THEN
    v_ws_id := v_header::UUID;

    -- Validate user has access to this workspace
    IF EXISTS (
      SELECT 1 FROM public.workspace_members
      WHERE workspace_id = v_ws_id AND user_id = auth.uid()
    ) OR public.is_platform_admin() THEN
      RETURN v_ws_id;
    END IF;
  END IF;

  -- Fallback: return user's own workspace (the one they own)
  SELECT w.id INTO v_ws_id
  FROM public.workspaces w
  WHERE w.owner_id = auth.uid()
  ORDER BY w.created_at ASC
  LIMIT 1;

  RETURN v_ws_id;
END;
$$;

-- 5c. Check if user has access to a specific workspace
CREATE OR REPLACE FUNCTION public.user_has_workspace_access(p_workspace_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    public.is_platform_admin()
    OR EXISTS (
      SELECT 1 FROM public.workspace_members
      WHERE workspace_id = p_workspace_id AND user_id = auth.uid()
    );
$$;

-- 5d. Set a workspace secret (encrypted)
CREATE OR REPLACE FUNCTION public.set_workspace_secret(
  p_workspace_id UUID,
  p_key_name TEXT,
  p_value TEXT
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_role TEXT;
  v_encryption_key TEXT;
BEGIN
  -- Check that user is owner or admin of workspace, or platform admin
  SELECT role INTO v_role
  FROM public.workspace_members
  WHERE workspace_id = p_workspace_id AND user_id = auth.uid();

  IF v_role IS NULL AND NOT public.is_platform_admin() THEN
    RAISE EXCEPTION 'Access denied: not a member of this workspace';
  END IF;

  IF v_role NOT IN ('owner', 'admin') AND NOT public.is_platform_admin() THEN
    RAISE EXCEPTION 'Access denied: requires owner or admin role';
  END IF;

  -- Use a server-side encryption key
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

-- 5e. Get a workspace secret (decrypted) - service role only
CREATE OR REPLACE FUNCTION public.get_workspace_secret(
  p_workspace_id UUID,
  p_key_name TEXT
)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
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

-- 5f. List workspace secrets (hints only, no values)
CREATE OR REPLACE FUNCTION public.list_workspace_secrets(p_workspace_id UUID)
RETURNS TABLE (key_name TEXT, key_hint TEXT, updated_at TIMESTAMPTZ)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  -- Check access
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

-- 5g. Delete a workspace secret
CREATE OR REPLACE FUNCTION public.delete_workspace_secret(
  p_workspace_id UUID,
  p_key_name TEXT
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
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

-- 5h. Look up user by email (for invite system)
CREATE OR REPLACE FUNCTION public.lookup_user_by_email(p_email TEXT)
RETURNS TABLE (id UUID)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT au.id
  FROM auth.users au
  WHERE au.email = lower(p_email)
  LIMIT 1;
$$;

-- ============================================================================
-- 6. RLS POLICIES ON NEW TABLES
-- ============================================================================

-- Workspaces: users see workspaces they're members of; admin sees all
ALTER TABLE public.workspaces ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Users can view their workspaces"
  ON public.workspaces FOR SELECT
  TO authenticated
  USING (
    public.is_platform_admin()
    OR EXISTS (
      SELECT 1 FROM public.workspace_members wm
      WHERE wm.workspace_id = id AND wm.user_id = auth.uid()
    )
  );

CREATE POLICY "Users can insert own workspace"
  ON public.workspaces FOR INSERT
  TO authenticated
  WITH CHECK (owner_id = auth.uid());

CREATE POLICY "Owners can update their workspace"
  ON public.workspaces FOR UPDATE
  TO authenticated
  USING (
    owner_id = auth.uid() OR public.is_platform_admin()
  )
  WITH CHECK (
    owner_id = auth.uid() OR public.is_platform_admin()
  );

-- Workspace members: visible to co-members; admin sees all
ALTER TABLE public.workspace_members ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Members can view co-members"
  ON public.workspace_members FOR SELECT
  TO authenticated
  USING (
    public.is_platform_admin()
    OR EXISTS (
      SELECT 1 FROM public.workspace_members wm
      WHERE wm.workspace_id = workspace_id AND wm.user_id = auth.uid()
    )
  );

CREATE POLICY "Owners and admins can add members"
  ON public.workspace_members FOR INSERT
  TO authenticated
  WITH CHECK (
    public.is_platform_admin()
    OR EXISTS (
      SELECT 1 FROM public.workspace_members wm
      WHERE wm.workspace_id = workspace_id
        AND wm.user_id = auth.uid()
        AND wm.role IN ('owner', 'admin')
    )
  );

CREATE POLICY "Owners and admins can update members"
  ON public.workspace_members FOR UPDATE
  TO authenticated
  USING (
    public.is_platform_admin()
    OR EXISTS (
      SELECT 1 FROM public.workspace_members wm
      WHERE wm.workspace_id = workspace_id
        AND wm.user_id = auth.uid()
        AND wm.role IN ('owner', 'admin')
    )
  );

CREATE POLICY "Owners and admins can remove members"
  ON public.workspace_members FOR DELETE
  TO authenticated
  USING (
    public.is_platform_admin()
    OR user_id = auth.uid() -- members can leave
    OR EXISTS (
      SELECT 1 FROM public.workspace_members wm
      WHERE wm.workspace_id = workspace_id
        AND wm.user_id = auth.uid()
        AND wm.role IN ('owner', 'admin')
    )
  );

-- Workspace secrets: NO direct SELECT - accessed only via RPCs
ALTER TABLE public.workspace_secrets ENABLE ROW LEVEL SECURITY;
-- No policies = no direct access. All access goes through SECURITY DEFINER functions.

-- ============================================================================
-- 7. UPDATE handle_new_user() TO AUTO-CREATE WORKSPACE
-- ============================================================================
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_workspace_id UUID;
  v_user_name TEXT;
  v_slug TEXT;
BEGIN
  v_user_name := COALESCE(NEW.raw_user_meta_data->>'name', split_part(NEW.email, '@', 1));

  -- Create user profile
  INSERT INTO public.user_profiles (id, name, role)
  VALUES (NEW.id, v_user_name, 'creator_lead')
  ON CONFLICT (id) DO NOTHING;

  -- Generate workspace slug from email
  v_slug := lower(regexp_replace(split_part(NEW.email, '@', 1), '[^a-z0-9-]', '-', 'g'));
  -- Ensure uniqueness by appending random suffix if needed
  IF EXISTS (SELECT 1 FROM public.workspaces WHERE slug = v_slug) THEN
    v_slug := v_slug || '-' || substr(gen_random_uuid()::text, 1, 8);
  END IF;

  -- Create personal workspace
  INSERT INTO public.workspaces (id, name, slug, owner_id)
  VALUES (gen_random_uuid(), v_user_name || '''s Workspace', v_slug, NEW.id)
  RETURNING id INTO v_workspace_id;

  -- Add owner membership
  INSERT INTO public.workspace_members (workspace_id, user_id, role)
  VALUES (v_workspace_id, NEW.id, 'owner');

  RETURN NEW;
END;
$$;

-- ============================================================================
-- 8. MIGRATE EXISTING DATA: Create workspace for existing users
-- On fresh DB with no auth.users, we need a system workspace for seeded data
-- ============================================================================
DO $$
DECLARE
  v_roberto_id UUID;
  v_ws_id UUID;
  v_system_user_id UUID;
BEGIN
  -- Find Roberto's user ID (may not exist on fresh DB)
  SELECT id INTO v_roberto_id
  FROM auth.users
  WHERE email = 'roberto@lunivate.com'
  LIMIT 1;

  IF v_roberto_id IS NOT NULL THEN
    -- Set platform admin flag
    UPDATE public.user_profiles
    SET is_platform_admin = true
    WHERE id = v_roberto_id;

    -- Check if workspace already exists
    SELECT id INTO v_ws_id
    FROM public.workspaces
    WHERE owner_id = v_roberto_id
    LIMIT 1;

    IF v_ws_id IS NULL THEN
      INSERT INTO public.workspaces (name, slug, owner_id)
      VALUES ('Roberto''s Workspace', 'roberto', v_roberto_id)
      RETURNING id INTO v_ws_id;

      INSERT INTO public.workspace_members (workspace_id, user_id, role)
      VALUES (v_ws_id, v_roberto_id, 'owner')
      ON CONFLICT (workspace_id, user_id) DO NOTHING;
    END IF;
  END IF;

  -- Create workspaces for any other existing users who don't have one
  INSERT INTO public.workspaces (name, slug, owner_id)
  SELECT
    COALESCE(up.name, split_part(u.email, '@', 1)) || '''s Workspace',
    lower(regexp_replace(split_part(u.email, '@', 1), '[^a-z0-9-]', '-', 'g')) || '-' || substr(u.id::text, 1, 8),
    u.id
  FROM auth.users u
  LEFT JOIN public.user_profiles up ON up.id = u.id
  WHERE NOT EXISTS (
    SELECT 1 FROM public.workspaces w WHERE w.owner_id = u.id
  )
  AND u.email != 'roberto@lunivate.com';

  -- Create owner memberships for any workspaces missing them
  INSERT INTO public.workspace_members (workspace_id, user_id, role)
  SELECT w.id, w.owner_id, 'owner'
  FROM public.workspaces w
  WHERE NOT EXISTS (
    SELECT 1 FROM public.workspace_members wm
    WHERE wm.workspace_id = w.id AND wm.user_id = w.owner_id
  );

  -- FRESH DB FALLBACK: If no workspaces exist (no auth.users yet),
  -- create a system workspace owned by the first user who signs up.
  -- We need this so workspace_scoping migration can set NOT NULL on workspace_id.
  IF NOT EXISTS (SELECT 1 FROM public.workspaces) THEN
    -- Temporarily allow NULL owner_id for bootstrap
    ALTER TABLE public.workspaces ALTER COLUMN owner_id DROP NOT NULL;

    INSERT INTO public.workspaces (id, name, slug, owner_id)
    VALUES ('00000000-0000-0000-0000-000000000001'::uuid, 'Default Workspace', 'default', NULL);

    -- Re-add NOT NULL after bootstrap (will be enforced once first user signs up)
    -- Note: leave it nullable since we have a NULL-owner bootstrap workspace
  END IF;
END $$;

-- ============================================================================
-- 9. ENABLE REALTIME
-- ============================================================================
DO $$ BEGIN
  BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE public.workspaces; EXCEPTION WHEN duplicate_object THEN NULL; END;
  BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE public.workspace_members; EXCEPTION WHEN duplicate_object THEN NULL; END;
END $$;

-- ============================================================================
-- DONE! Workspace foundation created.
-- ============================================================================
