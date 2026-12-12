-- ============================================
-- CINTEL: Content Creator Intelligence Schema
-- ============================================

-- Platform enum for the 5 supported platforms
CREATE TYPE public.platform_type AS ENUM ('youtube', 'instagram', 'tiktok', 'twitter', 'linkedin');

-- Content type enum
CREATE TYPE public.content_type AS ENUM ('video', 'image', 'carousel', 'text', 'reel', 'short', 'story');

-- Hook style enum for analysis
CREATE TYPE public.hook_style AS ENUM ('question', 'statistic', 'story', 'controversial', 'how_to', 'list', 'quote', 'challenge', 'trending', 'personal');

-- Sentiment enum
CREATE TYPE public.sentiment_type AS ENUM ('very_positive', 'positive', 'neutral', 'negative', 'very_negative');

-- ============================================
-- CREATORS TABLE (replaces entities)
-- ============================================
CREATE TABLE public.creators (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  handle TEXT NOT NULL,
  platform platform_type NOT NULL,
  profile_url TEXT NOT NULL,
  avatar_url TEXT,
  bio TEXT,
  category TEXT,
  tags JSONB DEFAULT '[]'::jsonb,
  follower_count INTEGER,
  following_count INTEGER,
  total_posts INTEGER,
  location_country TEXT,
  location_city TEXT,
  latitude DECIMAL(10,6),
  longitude DECIMAL(10,6),
  is_active BOOLEAN DEFAULT true,
  added_by UUID REFERENCES auth.users(id),
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(handle, platform)
);

-- ============================================
-- POSTS TABLE (content from creators)
-- ============================================
CREATE TABLE public.posts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  creator_id UUID NOT NULL REFERENCES public.creators(id) ON DELETE CASCADE,
  platform platform_type NOT NULL,
  post_url TEXT NOT NULL UNIQUE,
  external_id TEXT,
  caption TEXT,
  content_type content_type,
  thumbnail_url TEXT,
  media_url TEXT,
  duration_seconds INTEGER,
  views INTEGER DEFAULT 0,
  likes INTEGER DEFAULT 0,
  comments INTEGER DEFAULT 0,
  shares INTEGER DEFAULT 0,
  saves INTEGER DEFAULT 0,
  engagement_rate DECIMAL(5,4),
  viral_score INTEGER DEFAULT 0,
  is_top_performer BOOLEAN DEFAULT false,
  posted_at TIMESTAMPTZ,
  scraped_at TIMESTAMPTZ DEFAULT now(),
  transcript TEXT,
  transcript_summary TEXT,
  hashtags JSONB DEFAULT '[]'::jsonb,
  mentions JSONB DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ============================================
-- CONTENT ANALYSIS TABLE
-- ============================================
CREATE TABLE public.content_analysis (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  post_id UUID NOT NULL REFERENCES public.posts(id) ON DELETE CASCADE UNIQUE,
  overall_sentiment sentiment_type,
  sentiment_score DECIMAL(3,2),
  hook_style hook_style,
  hook_text TEXT,
  content_structure TEXT,
  key_insights JSONB DEFAULT '[]'::jsonb,
  common_questions JSONB DEFAULT '[]'::jsonb,
  tool_mentions JSONB DEFAULT '[]'::jsonb,
  topics JSONB DEFAULT '[]'::jsonb,
  cta_type TEXT,
  target_audience TEXT,
  content_format_notes TEXT,
  analyzed_at TIMESTAMPTZ DEFAULT now(),
  analyzed_by TEXT DEFAULT 'gpt-4o',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ============================================
-- VIRAL PLAYBOOKS TABLE
-- ============================================
CREATE TABLE public.viral_playbooks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  post_id UUID NOT NULL REFERENCES public.posts(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  hook TEXT,
  script_outline TEXT,
  call_to_action TEXT,
  audience_avatar TEXT,
  suggested_captions JSONB DEFAULT '[]'::jsonb,
  repurpose_angles JSONB DEFAULT '[]'::jsonb,
  seo_intro TEXT,
  pro_tips JSONB DEFAULT '[]'::jsonb,
  html_content TEXT,
  platforms_applicable JSONB DEFAULT '[]'::jsonb,
  difficulty_level TEXT,
  estimated_production_time TEXT,
  generated_at TIMESTAMPTZ DEFAULT now(),
  generated_by TEXT DEFAULT 'gpt-4o',
  is_favorite BOOLEAN DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ============================================
-- DAILY REPORTS TABLE
-- ============================================
CREATE TABLE public.daily_reports (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  report_date DATE NOT NULL UNIQUE,
  top_posts JSONB DEFAULT '[]'::jsonb,
  trending_topics JSONB DEFAULT '[]'::jsonb,
  top_hooks JSONB DEFAULT '[]'::jsonb,
  platform_breakdown JSONB DEFAULT '{}'::jsonb,
  content_opportunities JSONB DEFAULT '[]'::jsonb,
  creator_leaderboard JSONB DEFAULT '[]'::jsonb,
  total_posts_analyzed INTEGER DEFAULT 0,
  avg_viral_score DECIMAL(5,2),
  ai_summary TEXT,
  generated_at TIMESTAMPTZ DEFAULT now(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ============================================
-- SCRAPE JOBS TABLE
-- ============================================
CREATE TABLE public.scrape_jobs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  platform platform_type,
  creator_id UUID REFERENCES public.creators(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  job_type TEXT DEFAULT 'scheduled',
  posts_scraped INTEGER DEFAULT 0,
  started_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  error_message TEXT,
  apify_run_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ============================================
-- CAPTURED POSTS TABLE (mobile capture queue)
-- ============================================
CREATE TABLE public.captured_posts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  content_url TEXT NOT NULL,
  creator_name TEXT,
  topic TEXT,
  captured_by UUID REFERENCES auth.users(id),
  platform platform_type,
  status TEXT DEFAULT 'pending',
  processed_post_id UUID REFERENCES public.posts(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ============================================
-- POST COMMENTS TABLE (for sentiment analysis)
-- ============================================
CREATE TABLE public.post_comments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  post_id UUID NOT NULL REFERENCES public.posts(id) ON DELETE CASCADE,
  comment_text TEXT NOT NULL,
  commenter_handle TEXT,
  likes INTEGER DEFAULT 0,
  sentiment sentiment_type,
  is_question BOOLEAN DEFAULT false,
  posted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ============================================
-- INDEXES
-- ============================================
CREATE INDEX idx_creators_platform ON public.creators(platform);
CREATE INDEX idx_creators_handle ON public.creators(handle);
CREATE INDEX idx_creators_location ON public.creators(location_country);
CREATE INDEX idx_creators_is_active ON public.creators(is_active);

CREATE INDEX idx_posts_creator ON public.posts(creator_id);
CREATE INDEX idx_posts_platform ON public.posts(platform);
CREATE INDEX idx_posts_viral_score ON public.posts(viral_score DESC);
CREATE INDEX idx_posts_posted_at ON public.posts(posted_at DESC);
CREATE INDEX idx_posts_is_top_performer ON public.posts(is_top_performer);

CREATE INDEX idx_content_analysis_post ON public.content_analysis(post_id);
CREATE INDEX idx_content_analysis_sentiment ON public.content_analysis(overall_sentiment);
CREATE INDEX idx_content_analysis_hook_style ON public.content_analysis(hook_style);

CREATE INDEX idx_viral_playbooks_post ON public.viral_playbooks(post_id);
CREATE INDEX idx_viral_playbooks_favorite ON public.viral_playbooks(is_favorite);

CREATE INDEX idx_daily_reports_date ON public.daily_reports(report_date DESC);

CREATE INDEX idx_scrape_jobs_status ON public.scrape_jobs(status);
CREATE INDEX idx_scrape_jobs_platform ON public.scrape_jobs(platform);

CREATE INDEX idx_captured_posts_status ON public.captured_posts(status);

CREATE INDEX idx_post_comments_post ON public.post_comments(post_id);

-- ============================================
-- TRIGGERS FOR updated_at
-- ============================================
CREATE TRIGGER update_creators_updated_at BEFORE UPDATE ON public.creators
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

CREATE TRIGGER update_posts_updated_at BEFORE UPDATE ON public.posts
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

CREATE TRIGGER update_content_analysis_updated_at BEFORE UPDATE ON public.content_analysis
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

CREATE TRIGGER update_viral_playbooks_updated_at BEFORE UPDATE ON public.viral_playbooks
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

CREATE TRIGGER update_daily_reports_updated_at BEFORE UPDATE ON public.daily_reports
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

CREATE TRIGGER update_scrape_jobs_updated_at BEFORE UPDATE ON public.scrape_jobs
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- ============================================
-- ROW LEVEL SECURITY
-- ============================================
ALTER TABLE public.creators ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.posts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.content_analysis ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.viral_playbooks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.daily_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.scrape_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.captured_posts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.post_comments ENABLE ROW LEVEL SECURITY;

-- Public read access for all tables (team can view everything)
CREATE POLICY "Public read access" ON public.creators FOR SELECT USING (true);
CREATE POLICY "Public read access" ON public.posts FOR SELECT USING (true);
CREATE POLICY "Public read access" ON public.content_analysis FOR SELECT USING (true);
CREATE POLICY "Public read access" ON public.viral_playbooks FOR SELECT USING (true);
CREATE POLICY "Public read access" ON public.daily_reports FOR SELECT USING (true);
CREATE POLICY "Public read access" ON public.scrape_jobs FOR SELECT USING (true);
CREATE POLICY "Public read access" ON public.captured_posts FOR SELECT USING (true);
CREATE POLICY "Public read access" ON public.post_comments FOR SELECT USING (true);

-- Authenticated users can insert/update creators
CREATE POLICY "Authenticated users can insert creators" ON public.creators 
  FOR INSERT TO authenticated WITH CHECK (true);
CREATE POLICY "Authenticated users can update creators" ON public.creators 
  FOR UPDATE TO authenticated USING (true);

-- Authenticated users can capture posts
CREATE POLICY "Authenticated users can capture posts" ON public.captured_posts 
  FOR INSERT TO authenticated WITH CHECK (auth.uid() = captured_by);

-- Service role handles all other writes via edge functions