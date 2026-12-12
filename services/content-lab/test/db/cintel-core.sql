-- Test fixture (2026-11-23): the CINTEL tables FounderOS's fos_ migrations and
-- the internal API touch, reconstructed from CINTEL's migrations and the
-- backend's reads. CINTEL's own 112-file history does not replay from
-- scratch (20260211000012 drops `creators`, which 55 later files need), so
-- the fork's DB tests apply: supabase-shim.sql, this file, then every
-- supabase/migrations/20261122*_fos_*.sql in order. A real install needs a
-- schema baseline from the CINTEL project (see UPSTREAM.md).
DO $$ BEGIN
  CREATE TYPE public.platform_type AS ENUM ('youtube', 'instagram', 'tiktok', 'twitter', 'linkedin', 'facebook');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  CREATE TYPE public.content_type AS ENUM ('video', 'short', 'reel', 'post', 'carousel', 'story', 'live', 'image', 'text', 'thread', 'article');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS public.workspaces (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  slug text NOT NULL UNIQUE,
  owner_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  settings jsonb DEFAULT '{}'::jsonb,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS public.workspace_members (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  role text NOT NULL DEFAULT 'member',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, user_id)
);
CREATE TABLE IF NOT EXISTS public.creators (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid REFERENCES public.workspaces(id) ON DELETE CASCADE,
  name text NOT NULL,
  handle text NOT NULL,
  platform public.platform_type NOT NULL,
  profile_url text,
  avatar_url text,
  follower_count int, following_count int, total_posts int,
  is_active boolean DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT creators_handle_platform_key UNIQUE (handle, platform)
);
CREATE TABLE IF NOT EXISTS public.posts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid REFERENCES public.workspaces(id) ON DELETE CASCADE,
  creator_id uuid REFERENCES public.creators(id) ON DELETE CASCADE,
  platform public.platform_type NOT NULL,
  post_url text NOT NULL,
  external_id text,
  caption text,
  content_type public.content_type,
  thumbnail_url text, media_url text,
  duration_seconds int,
  views int DEFAULT 0, likes int DEFAULT 0, comments int DEFAULT 0, shares int DEFAULT 0, saves int NOT NULL DEFAULT 0,
  engagement_rate numeric, viral_score int, is_top_performer boolean DEFAULT false,
  posted_at timestamptz, scraped_at timestamptz,
  transcript text, transcript_summary text,
  hashtags jsonb DEFAULT '[]'::jsonb, mentions jsonb DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT posts_post_url_key UNIQUE (post_url)
);
CREATE TABLE IF NOT EXISTS public.content_analysis (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  post_id uuid NOT NULL UNIQUE REFERENCES public.posts(id) ON DELETE CASCADE,
  overall_sentiment text, sentiment_score numeric, hook_style text, hook_text text,
  content_structure text, key_insights jsonb, common_questions jsonb, tool_mentions jsonb, topics jsonb,
  cta_type text, target_audience text, content_format_notes text,
  content_type_classification text, framework jsonb,
  analyzed_at timestamptz DEFAULT now(),
  analyzed_by text DEFAULT 'gpt-4o',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS public.plans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL, slug text NOT NULL UNIQUE,
  price_monthly_cents int NOT NULL DEFAULT 0, price_yearly_cents int NOT NULL DEFAULT 0,
  max_feeds int, max_signals int, analysis_credits_monthly int, report_credits_monthly int,
  max_workspaces int, max_members_per_workspace int, is_active boolean DEFAULT true, sort_order int DEFAULT 0
);
CREATE TABLE IF NOT EXISTS public.credit_transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid, workspace_id uuid, credit_type text, amount int, balance_after int, description text, reference_id uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS public.usage_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid, workspace_id uuid, period_start date, period_end date,
  analysis_credits_used int DEFAULT 0, report_credits_used int DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- What CINTEL's history seeds on a fresh project (W17): the bootstrap
-- workspace and its rows. _fos_00_blank_install must remove them.
INSERT INTO auth.users (id, email) VALUES ('00000000-0000-0000-0000-0000000000aa', 'bootstrap@cintel.invalid') ON CONFLICT DO NOTHING;
INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ('00000000-0000-0000-0000-000000000001', 'Bootstrap', 'bootstrap', '00000000-0000-0000-0000-0000000000aa') ON CONFLICT DO NOTHING;
INSERT INTO public.creators (id, workspace_id, name, handle, platform) VALUES
  ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-000000000001', 'Seed', 'seed_creator', 'instagram'),
  ('00000000-0000-0000-0000-0000000000c2', NULL, 'Seed global', 'seed_global', 'tiktok') ON CONFLICT DO NOTHING;
INSERT INTO public.posts (workspace_id, creator_id, platform, post_url) VALUES
  ('00000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000000c1', 'instagram', 'https://seed.invalid/p/1') ON CONFLICT DO NOTHING;
INSERT INTO public.content_analysis (post_id) SELECT id FROM public.posts WHERE post_url = 'https://seed.invalid/p/1' ON CONFLICT DO NOTHING;
