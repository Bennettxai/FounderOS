-- Fix default signup role: new users should get 'user' role, not 'creator_lead'
-- Existing users (Bennett=creator_lead, Roberto=creator_lead) are NOT changed.

-- 1. Drop old CHECK constraint and add new one with 'user' role included
ALTER TABLE public.user_profiles
  DROP CONSTRAINT IF EXISTS user_profiles_role_check;

ALTER TABLE public.user_profiles
  ADD CONSTRAINT user_profiles_role_check
  CHECK (role IN ('user', 'creator_lead', 'admin'));

-- 2. Change the column default to 'user'
ALTER TABLE public.user_profiles
  ALTER COLUMN role SET DEFAULT 'user';

-- 3. Update the signup trigger to assign 'user' role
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
  VALUES (NEW.id, v_user_name, 'user')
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

-- 4. Recreate the trigger (idempotent)
DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW
  EXECUTE FUNCTION public.handle_new_user();
