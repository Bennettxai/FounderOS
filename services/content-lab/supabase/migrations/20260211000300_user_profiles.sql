-- Agent 06: User Profiles
-- Links to Supabase auth.users for team member management

-- Create user_profiles table
CREATE TABLE IF NOT EXISTS public.user_profiles (
  id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'creator_lead'
    CHECK (role IN ('architect', 'creator_lead', 'admin')),
  focus_niches TEXT[] DEFAULT '{}',
  avatar_url TEXT,
  preferences JSONB DEFAULT '{
    "default_view": "home",
    "notifications": {
      "new_posts": true,
      "analysis_complete": true,
      "content_drops": true,
      "scrape_failures": true
    },
    "theme": "dark"
  }'::jsonb,
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now()
);

-- Enable RLS
ALTER TABLE public.user_profiles ENABLE ROW LEVEL SECURITY;

-- Users can read all profiles (small team)
CREATE POLICY "Users can read all profiles"
  ON public.user_profiles FOR SELECT
  TO authenticated
  USING (true);

-- Users can update their own profile
CREATE POLICY "Users can update own profile"
  ON public.user_profiles FOR UPDATE
  TO authenticated
  USING (id = auth.uid())
  WITH CHECK (id = auth.uid());

-- Users can insert their own profile (on signup)
CREATE POLICY "Users can insert own profile"
  ON public.user_profiles FOR INSERT
  TO authenticated
  WITH CHECK (id = auth.uid());

-- Auto-create profile on auth.users insert
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  INSERT INTO public.user_profiles (id, name, role)
  VALUES (
    NEW.id,
    COALESCE(NEW.raw_user_meta_data->>'name', NEW.email),
    'creator_lead'
  )
  ON CONFLICT (id) DO NOTHING;
  RETURN NEW;
END;
$$;

-- Trigger on auth.users insert
DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW
  EXECUTE FUNCTION public.handle_new_user();

-- Auto-update updated_at
CREATE OR REPLACE FUNCTION public.update_user_profile_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

CREATE TRIGGER update_user_profiles_updated_at
  BEFORE UPDATE ON public.user_profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.update_user_profile_updated_at();

-- Enable Realtime for user_profiles
ALTER PUBLICATION supabase_realtime ADD TABLE public.user_profiles;

-- Seed team data (will match when these emails sign up)
-- For existing users, insert directly. For future users, the trigger handles it.
-- Team members can update their profiles after login.
DO $$
DECLARE
  v_user_id UUID;
BEGIN
  -- Check if any auth users exist and seed profiles for them
  -- This is safe to run multiple times due to ON CONFLICT
  FOR v_user_id IN (SELECT id FROM auth.users)
  LOOP
    INSERT INTO public.user_profiles (id, name, role, focus_niches)
    VALUES (
      v_user_id,
      (SELECT COALESCE(raw_user_meta_data->>'name', email) FROM auth.users WHERE id = v_user_id),
      'architect',
      ARRAY['ai_agents', 'ai_influencers', 'social_media_marketing', 'saas_builders', 'youtube', 'instagram', 'tiktok', 'twitter', 'linkedin']
    )
    ON CONFLICT (id) DO NOTHING;
  END LOOP;
END $$;

-- Enable Realtime for tables that Agent 06's hooks subscribe to
-- (posts, content_analysis, scrape_jobs may already be in publication)
DO $$
BEGIN
  -- posts
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND tablename = 'posts'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.posts;
  END IF;

  -- content_analysis
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND tablename = 'content_analysis'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.content_analysis;
  END IF;

  -- scrape_jobs
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND tablename = 'scrape_jobs'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.scrape_jobs;
  END IF;

  -- creators
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND tablename = 'creators'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.creators;
  END IF;
END $$;
