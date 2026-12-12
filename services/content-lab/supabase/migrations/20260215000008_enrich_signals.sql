-- ============================================================
-- 20260215_008_enrich_signals.sql
-- Enrich seeded signals with cross-platform feeds and metadata
-- This adds additional signal_feeds to creators that exist on
-- multiple platforms, so each profile page shows all their links.
-- ============================================================

-- Helper: add a cross-platform feed to an existing creator
CREATE OR REPLACE FUNCTION public._add_cross_feed(
  p_creator_handle TEXT,
  p_creator_platform public.platform_type,
  p_feed_platform public.platform_type,
  p_feed_handle TEXT,
  p_feed_profile_url TEXT,
  p_feed_url TEXT DEFAULT NULL,
  p_feed_type TEXT DEFAULT NULL
) RETURNS void AS $$
DECLARE
  v_creator_id UUID;
BEGIN
  SELECT id INTO v_creator_id FROM public.creators
  WHERE handle = p_creator_handle AND platform = p_creator_platform LIMIT 1;
  IF v_creator_id IS NULL THEN RETURN; END IF;

  INSERT INTO public.signal_feeds (id, signal_id, platform, handle, profile_url, feed_url, feed_type, is_active, created_at, updated_at)
  VALUES (gen_random_uuid(), v_creator_id, p_feed_platform, p_feed_handle, p_feed_profile_url, p_feed_url, p_feed_type, true, now(), now())
  ON CONFLICT DO NOTHING;
END;
$$ LANGUAGE plpgsql;

-- ============================================================
-- CROSS-PLATFORM FEEDS
-- Link each creator's other platform presences to their profile
-- ============================================================

-- Sam Altman (Instagram) → also on Twitter, Blog
SELECT public._add_cross_feed('sama', 'instagram', 'twitter', 'sama', 'https://x.com/sama');
SELECT public._add_cross_feed('sama', 'instagram', 'blog', 'sama-blog', 'https://blog.samaltman.com', 'https://blog.samaltman.com/feed', 'rss');

-- Elon Musk (Instagram) → also on Twitter
SELECT public._add_cross_feed('elonmusk', 'instagram', 'twitter', 'elonmusk', 'https://x.com/elonmusk');

-- Bill Gates (Instagram) → also on Twitter, Blog
SELECT public._add_cross_feed('thisisbillgates', 'instagram', 'twitter', 'BillGates', 'https://x.com/BillGates');
SELECT public._add_cross_feed('thisisbillgates', 'instagram', 'blog', 'gatesnotes', 'https://www.gatesnotes.com', 'https://www.gatesnotes.com/rss', 'rss');

-- Sundar Pichai (Instagram) → also on Twitter
SELECT public._add_cross_feed('sundarpichai', 'instagram', 'twitter', 'sundaboreal', 'https://x.com/sundaboreal');

-- Lex Fridman (Instagram) → also on YouTube, Twitter, Podcast
SELECT public._add_cross_feed('lexfridman', 'instagram', 'youtube', 'lexfridman', 'https://youtube.com/@lexfridman');
SELECT public._add_cross_feed('lexfridman', 'instagram', 'twitter', 'lexfridman', 'https://x.com/lexfridman');
SELECT public._add_cross_feed('lexfridman', 'instagram', 'podcast', 'lexfridman-podcast', 'https://lexfridman.com/podcast', 'https://lexfridman.com/feed/podcast/', 'rss');

-- OpenAI (Instagram) → also on Twitter, Blog, YouTube
SELECT public._add_cross_feed('openai', 'instagram', 'twitter', 'OpenAI', 'https://x.com/OpenAI');
SELECT public._add_cross_feed('openai', 'instagram', 'blog', 'openai-blog', 'https://openai.com/blog', 'https://openai.com/blog/rss.xml', 'rss');
SELECT public._add_cross_feed('openai', 'instagram', 'youtube', 'OpenAI', 'https://youtube.com/@OpenAI');

-- NVIDIA (Instagram) → also on Twitter, YouTube, Blog
SELECT public._add_cross_feed('nvidia', 'instagram', 'twitter', 'nvidia', 'https://x.com/nvidia');
SELECT public._add_cross_feed('nvidia', 'instagram', 'youtube', 'nvidia', 'https://youtube.com/@nvidia');
SELECT public._add_cross_feed('nvidia', 'instagram', 'blog', 'nvidia-blog', 'https://blogs.nvidia.com', 'https://blogs.nvidia.com/feed/', 'rss');

-- Google DeepMind (Instagram) → also on Twitter, YouTube, Blog
SELECT public._add_cross_feed('googledeepmind', 'instagram', 'twitter', 'GoogleDeepMind', 'https://x.com/GoogleDeepMind');
SELECT public._add_cross_feed('googledeepmind', 'instagram', 'youtube', 'Google_DeepMind', 'https://youtube.com/@Google_DeepMind');

-- Andrej Karpathy (Twitter) → also on YouTube
SELECT public._add_cross_feed('karpathy', 'twitter', 'youtube', 'AndrejKarpathy', 'https://youtube.com/@AndrejKarpathy');

-- Andrew Ng (Twitter) → also on YouTube (DeepLearning.AI)
SELECT public._add_cross_feed('AndrewYNg', 'twitter', 'youtube', 'Deeplearningai', 'https://youtube.com/@Deeplearningai');

-- Yann LeCun (Twitter) → also on Blog
SELECT public._add_cross_feed('ylecun', 'twitter', 'blog', 'ylecun-meta', 'https://ai.meta.com/blog/', 'https://ai.meta.com/blog/rss/', 'rss');

-- Marc Andreessen (Twitter) → also on Blog (a16z)
SELECT public._add_cross_feed('pmarca', 'twitter', 'blog', 'a16z', 'https://a16z.com', 'https://a16z.com/feed/', 'rss');

-- Garry Tan (Twitter) → also on YouTube
SELECT public._add_cross_feed('garrytan', 'twitter', 'youtube', 'garrytan', 'https://youtube.com/@garrytan');

-- Fred Wilson (Twitter) → also on Blog (AVC)
SELECT public._add_cross_feed('fredwilson', 'twitter', 'blog', 'avc', 'https://avc.com', 'https://avc.com/feed/', 'rss');

-- Casey Newton (Twitter) → also on Substack (Platformer)
SELECT public._add_cross_feed('CaseyNewton', 'twitter', 'blog', 'platformer', 'https://www.platformer.news', 'https://www.platformer.news/rss/', 'rss');

-- MKBHD (YouTube) → also on Instagram, Twitter
SELECT public._add_cross_feed('mkbhd', 'youtube', 'instagram', 'mkbhd', 'https://instagram.com/mkbhd');
SELECT public._add_cross_feed('mkbhd', 'youtube', 'twitter', 'MKBHD', 'https://x.com/MKBHD');

-- Fireship (YouTube) → also on Twitter
SELECT public._add_cross_feed('Fireship', 'youtube', 'twitter', 'firaboreal', 'https://x.com/firaboreal');
SELECT public._add_cross_feed('Fireship', 'youtube', 'blog', 'fireship-blog', 'https://fireship.io', 'https://fireship.io/lessons/feed.xml', 'rss');

-- Cleo Abram (Instagram) → also on YouTube, Twitter
SELECT public._add_cross_feed('cleoabram', 'instagram', 'youtube', 'CleoAbram', 'https://youtube.com/@CleoAbram');
SELECT public._add_cross_feed('cleoabram', 'instagram', 'twitter', 'claboreal', 'https://x.com/claboreal');

-- The Verge (Blog) → also on Twitter, YouTube
SELECT public._add_cross_feed('the-verge', 'blog', 'twitter', 'verge', 'https://x.com/verge');
SELECT public._add_cross_feed('the-verge', 'blog', 'youtube', 'TheVerge', 'https://youtube.com/@TheVerge');

-- TechCrunch (Blog) → also on Twitter
SELECT public._add_cross_feed('techcrunch', 'blog', 'twitter', 'TechCrunch', 'https://x.com/TechCrunch');

-- Wired (Blog) → also on Twitter, YouTube
SELECT public._add_cross_feed('wired', 'blog', 'twitter', 'WIRED', 'https://x.com/WIRED');
SELECT public._add_cross_feed('wired', 'blog', 'youtube', 'WIRED', 'https://youtube.com/@WIRED');

-- Ars Technica (Blog) → also on Twitter
SELECT public._add_cross_feed('arstechnica', 'blog', 'twitter', 'aaboreal', 'https://x.com/arstechnica');

-- Perplexity AI (Instagram) → also on Twitter
SELECT public._add_cross_feed('perplexity.ai', 'instagram', 'twitter', 'perplexity_ai', 'https://x.com/perplexity_ai');

-- Midjourney (Instagram) → also on Twitter
SELECT public._add_cross_feed('midjourney', 'instagram', 'twitter', 'midjourney', 'https://x.com/midjourney');

-- Stability AI (Instagram) → also on Twitter
SELECT public._add_cross_feed('stability.ai', 'instagram', 'twitter', 'StabilityAI', 'https://x.com/StabilityAI');

-- Runway (Instagram) → also on Twitter, YouTube
SELECT public._add_cross_feed('runwayapp', 'instagram', 'twitter', 'runwayml', 'https://x.com/runwayml');
SELECT public._add_cross_feed('runwayapp', 'instagram', 'youtube', 'RunwayML', 'https://youtube.com/@RunwayML');

-- Meta AI (Instagram) → also on Twitter
SELECT public._add_cross_feed('meta.ai', 'instagram', 'twitter', 'MetaAI', 'https://x.com/MetaAI');

-- ============================================================
-- UPDATE: Add category display names for nicer rendering
-- ============================================================
DO $$ BEGIN
  -- Add a category_label computed display for common categories
  UPDATE public.creators SET
    tags = '["ai", "news"]'::jsonb
  WHERE category = 'ai_news' AND (tags IS NULL OR tags = '[]'::jsonb);

  UPDATE public.creators SET
    tags = '["ai", "research"]'::jsonb
  WHERE category = 'ai_researcher' AND (tags IS NULL OR tags = '[]'::jsonb);

  UPDATE public.creators SET
    tags = '["tech", "vc", "investing"]'::jsonb
  WHERE category = 'tech_vc' AND (tags IS NULL OR tags = '[]'::jsonb);

  UPDATE public.creators SET
    tags = '["ai", "leadership"]'::jsonb
  WHERE category = 'ai_leader' AND (tags IS NULL OR tags = '[]'::jsonb);

  UPDATE public.creators SET
    tags = '["ai", "tools", "products"]'::jsonb
  WHERE category = 'ai_tool' AND (tags IS NULL OR tags = '[]'::jsonb);

  UPDATE public.creators SET
    tags = '["ai", "founder", "startup"]'::jsonb
  WHERE category = 'ai_founder' AND (tags IS NULL OR tags = '[]'::jsonb);

  UPDATE public.creators SET
    tags = '["tech", "journalism"]'::jsonb
  WHERE category = 'tech_journalist' AND (tags IS NULL OR tags = '[]'::jsonb);

  UPDATE public.creators SET
    tags = '["tech", "news"]'::jsonb
  WHERE category = 'tech_news' AND (tags IS NULL OR tags = '[]'::jsonb);

  UPDATE public.creators SET
    tags = '["ai", "creator", "content"]'::jsonb
  WHERE category = 'ai_creator' AND (tags IS NULL OR tags = '[]'::jsonb);

  UPDATE public.creators SET
    tags = '["ai", "education"]'::jsonb
  WHERE category = 'ai_education' AND (tags IS NULL OR tags = '[]'::jsonb);

  UPDATE public.creators SET
    tags = '["ai", "research", "papers"]'::jsonb
  WHERE category IN ('ai_research', 'research') AND (tags IS NULL OR tags = '[]'::jsonb);

  UPDATE public.creators SET
    tags = '["tech", "review"]'::jsonb
  WHERE category = 'tech_review' AND (tags IS NULL OR tags = '[]'::jsonb);

  UPDATE public.creators SET
    tags = '["vc", "startup"]'::jsonb
  WHERE category = 'vc_startup' AND (tags IS NULL OR tags = '[]'::jsonb);
END $$;

-- ============================================================
-- Cleanup
-- ============================================================
DROP FUNCTION IF EXISTS public._add_cross_feed;

-- ============================================================
-- Summary: ~50 cross-platform feeds added + tags populated
-- ============================================================
