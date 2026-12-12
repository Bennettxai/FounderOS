-- ============================================================
-- 20260215_007_seed_signals.sql
-- Seed curated AI/tech signals: creators + signal_feeds + niche assignments
-- Idempotent: ON CONFLICT DO NOTHING throughout
-- ============================================================

-- NOTE: platform_type enum extensions (blog, reddit, substack, etc.)
-- are now in 20260215000006_consolidated_schema.sql (separate transaction)

-- ============================================================
-- Helper: seed_signal inserts creator + signal_feed + niche in one call
-- ============================================================
CREATE OR REPLACE FUNCTION public._seed_signal(
  p_handle TEXT,
  p_name TEXT,
  p_platform public.platform_type,
  p_profile_url TEXT,
  p_category TEXT,
  p_feed_url TEXT DEFAULT NULL,
  p_feed_type TEXT DEFAULT NULL,
  p_niche_slug TEXT DEFAULT NULL
) RETURNS void AS $$
DECLARE
  v_id UUID := gen_random_uuid();
  v_niche_id UUID;
BEGIN
  -- Insert creator (trigger auto-creates signals row)
  INSERT INTO public.creators (id, name, handle, platform, profile_url, is_active, category, created_at, updated_at)
  VALUES (v_id, p_name, p_handle, p_platform, p_profile_url, true, p_category, now(), now())
  ON CONFLICT DO NOTHING;

  -- If conflict, look up existing id
  IF NOT FOUND THEN
    SELECT c.id INTO v_id FROM public.creators c WHERE c.handle = p_handle AND c.platform = p_platform LIMIT 1;
    IF v_id IS NULL THEN RETURN; END IF;
  END IF;

  -- Insert signal_feed
  INSERT INTO public.signal_feeds (id, signal_id, platform, handle, profile_url, feed_url, feed_type, is_active, created_at, updated_at)
  VALUES (gen_random_uuid(), v_id, p_platform, p_handle, p_profile_url, p_feed_url, p_feed_type, true, now(), now())
  ON CONFLICT DO NOTHING;

  -- Assign niche
  IF p_niche_slug IS NOT NULL THEN
    SELECT n.id INTO v_niche_id FROM public.niches n WHERE n.slug = p_niche_slug LIMIT 1;
    IF v_niche_id IS NOT NULL THEN
      INSERT INTO public.signal_niches (signal_id, niche_id) VALUES (v_id, v_niche_id)
      ON CONFLICT DO NOTHING;
    END IF;
  END IF;
END;
$$ LANGUAGE plpgsql;

-- ============================================================
-- INSTAGRAM ACCOUNTS (28)
-- ============================================================

-- AI News & Media
SELECT public._seed_signal('evolving.ai', 'Evolving AI', 'instagram', 'https://instagram.com/evolving.ai', 'ai_news', NULL, NULL, 'ai-influencers');
SELECT public._seed_signal('aiprofitnews', 'AI Profit News', 'instagram', 'https://instagram.com/aiprofitnews', 'ai_news', NULL, NULL, 'tech-news');
SELECT public._seed_signal('chatgptricks', 'ChatGPT Tricks', 'instagram', 'https://instagram.com/chatgptricks', 'ai_news', NULL, NULL, 'ai-tools');
SELECT public._seed_signal('artificialntellligence', 'Artificial Intelligence AI', 'instagram', 'https://instagram.com/artificialntellligence', 'ai_news', NULL, NULL, 'tech-news');
SELECT public._seed_signal('theartificialintelligence', 'AI Updates', 'instagram', 'https://instagram.com/theartificialintelligence', 'ai_news', NULL, NULL, 'tech-news');
SELECT public._seed_signal('uncover.ai', 'Uncover AI', 'instagram', 'https://instagram.com/uncover.ai', 'ai_news', NULL, NULL, 'ai-tools');
SELECT public._seed_signal('artificialintelligenceee', 'AI News Daily', 'instagram', 'https://instagram.com/artificialintelligenceee', 'ai_news', NULL, NULL, 'tech-news');
SELECT public._seed_signal('welcome.ai', 'Welcome AI', 'instagram', 'https://instagram.com/welcome.ai', 'ai_news', NULL, NULL, 'ai-tools');

-- AI Leaders
SELECT public._seed_signal('elonmusk', 'Elon Musk', 'instagram', 'https://instagram.com/elonmusk', 'ai_leader', NULL, NULL, 'ai-influencers');
SELECT public._seed_signal('thisisbillgates', 'Bill Gates', 'instagram', 'https://instagram.com/thisisbillgates', 'ai_leader', NULL, NULL, 'ai-influencers');
SELECT public._seed_signal('sundarpichai', 'Sundar Pichai', 'instagram', 'https://instagram.com/sundarpichai', 'ai_leader', NULL, NULL, 'ai-influencers');
SELECT public._seed_signal('lexfridman', 'Lex Fridman', 'instagram', 'https://instagram.com/lexfridman', 'ai_leader', NULL, NULL, 'ai-research');
SELECT public._seed_signal('sama', 'Sam Altman', 'instagram', 'https://instagram.com/sama', 'ai_leader', NULL, NULL, 'ai-influencers');
SELECT public._seed_signal('alliekmiller', 'Allie K. Miller', 'instagram', 'https://instagram.com/alliekmiller', 'ai_leader', NULL, NULL, 'ai-influencers');
SELECT public._seed_signal('sundaskhalidd', 'Sundas Khalid', 'instagram', 'https://instagram.com/sundaskhalidd', 'ai_leader', NULL, NULL, 'ai-influencers');

-- AI Tools
SELECT public._seed_signal('openai', 'OpenAI', 'instagram', 'https://instagram.com/openai', 'ai_tool', NULL, NULL, 'ai-tools');
SELECT public._seed_signal('chatgpt', 'ChatGPT', 'instagram', 'https://instagram.com/chatgpt', 'ai_tool', NULL, NULL, 'ai-tools');
SELECT public._seed_signal('meta.ai', 'Meta AI', 'instagram', 'https://instagram.com/meta.ai', 'ai_tool', NULL, NULL, 'ai-tools');
SELECT public._seed_signal('nvidia', 'NVIDIA', 'instagram', 'https://instagram.com/nvidia', 'ai_tool', NULL, NULL, 'ai-tools');
SELECT public._seed_signal('googledeepmind', 'Google DeepMind', 'instagram', 'https://instagram.com/googledeepmind', 'ai_tool', NULL, NULL, 'ai-research');
SELECT public._seed_signal('soraofficial', 'Sora', 'instagram', 'https://instagram.com/soraofficial', 'ai_tool', NULL, NULL, 'ai-tools');
SELECT public._seed_signal('runwayapp', 'Runway', 'instagram', 'https://instagram.com/runwayapp', 'ai_tool', NULL, NULL, 'ai-tools');
SELECT public._seed_signal('midjourney', 'Midjourney', 'instagram', 'https://instagram.com/midjourney', 'ai_tool', NULL, NULL, 'ai-tools');
SELECT public._seed_signal('stability.ai', 'Stability AI', 'instagram', 'https://instagram.com/stability.ai', 'ai_tool', NULL, NULL, 'ai-tools');
SELECT public._seed_signal('perplexity.ai', 'Perplexity AI', 'instagram', 'https://instagram.com/perplexity.ai', 'ai_tool', NULL, NULL, 'ai-tools');

-- AI Creators
SELECT public._seed_signal('vaibhavsisinty', 'Vaibhav Sisinty', 'instagram', 'https://instagram.com/vaibhavsisinty', 'ai_creator', NULL, NULL, 'ai-influencers');
SELECT public._seed_signal('thevarunmayya', 'Varun Mayya', 'instagram', 'https://instagram.com/thevarunmayya', 'ai_creator', NULL, NULL, 'ai-influencers');
SELECT public._seed_signal('cleoabram', 'Cleo Abram', 'instagram', 'https://instagram.com/cleoabram', 'ai_creator', NULL, NULL, 'content-creation');

-- ============================================================
-- TWITTER/X ACCOUNTS (38)
-- ============================================================

-- AI Researchers
SELECT public._seed_signal('ylecun', 'Yann LeCun', 'twitter', 'https://x.com/ylecun', 'ai_researcher', NULL, NULL, 'ai-research');
SELECT public._seed_signal('AndrewYNg', 'Andrew Ng', 'twitter', 'https://x.com/AndrewYNg', 'ai_researcher', NULL, NULL, 'ai-research');
SELECT public._seed_signal('karpathy', 'Andrej Karpathy', 'twitter', 'https://x.com/karpathy', 'ai_researcher', NULL, NULL, 'ai-research');
SELECT public._seed_signal('drfeifei', 'Fei-Fei Li', 'twitter', 'https://x.com/drfeifei', 'ai_researcher', NULL, NULL, 'ai-research');
SELECT public._seed_signal('geoffreyhinton', 'Geoffrey Hinton', 'twitter', 'https://x.com/geoffreyhinton', 'ai_researcher', NULL, NULL, 'ai-research');
SELECT public._seed_signal('GaryMarcus', 'Gary Marcus', 'twitter', 'https://x.com/GaryMarcus', 'ai_researcher', NULL, NULL, 'ai-research');
SELECT public._seed_signal('ESYudkowsky', 'Eliezer Yudkowsky', 'twitter', 'https://x.com/ESYudkowsky', 'ai_researcher', NULL, NULL, 'ai-research');
SELECT public._seed_signal('DrJimFan', 'Jim Fan', 'twitter', 'https://x.com/DrJimFan', 'ai_researcher', NULL, NULL, 'ai-research');

-- Tech VCs
SELECT public._seed_signal('pmarca', 'Marc Andreessen', 'twitter', 'https://x.com/pmarca', 'tech_vc', NULL, NULL, 'tech-vcs');
SELECT public._seed_signal('andrewchen', 'Andrew Chen', 'twitter', 'https://x.com/andrewchen', 'tech_vc', NULL, NULL, 'tech-vcs');
SELECT public._seed_signal('vkhosla', 'Vinod Khosla', 'twitter', 'https://x.com/vkhosla', 'tech_vc', NULL, NULL, 'tech-vcs');
SELECT public._seed_signal('garrytan', 'Garry Tan', 'twitter', 'https://x.com/garrytan', 'tech_vc', NULL, NULL, 'tech-vcs');
SELECT public._seed_signal('eladgil', 'Elad Gil', 'twitter', 'https://x.com/eladgil', 'tech_vc', NULL, NULL, 'tech-vcs');
SELECT public._seed_signal('fredwilson', 'Fred Wilson', 'twitter', 'https://x.com/fredwilson', 'tech_vc', NULL, NULL, 'tech-vcs');

-- AI Founders
SELECT public._seed_signal('sama', 'Sam Altman', 'twitter', 'https://x.com/sama', 'ai_founder', NULL, NULL, 'ai-influencers');
SELECT public._seed_signal('DarioAmodei', 'Dario Amodei', 'twitter', 'https://x.com/DarioAmodei', 'ai_founder', NULL, NULL, 'ai-research');
SELECT public._seed_signal('demishassabis', 'Demis Hassabis', 'twitter', 'https://x.com/demaborea', 'ai_founder', NULL, NULL, 'ai-research');
SELECT public._seed_signal('AravSrinivas', 'Aravind Srinivas', 'twitter', 'https://x.com/AravSrinivas', 'ai_founder', NULL, NULL, 'ai-tools');
SELECT public._seed_signal('ClemDelangue', 'Clement Delangue', 'twitter', 'https://x.com/ClemDelangue', 'ai_founder', NULL, NULL, 'ai-tools');
SELECT public._seed_signal('arthurmensch', 'Arthur Mensch', 'twitter', 'https://x.com/arthurmensch', 'ai_founder', NULL, NULL, 'ai-research');
SELECT public._seed_signal('EMostaque', 'Emad Mostaque', 'twitter', 'https://x.com/EMostaque', 'ai_founder', NULL, NULL, 'ai-tools');
SELECT public._seed_signal('alexandr_wang', 'Alexandr Wang', 'twitter', 'https://x.com/alexandr_wang', 'ai_founder', NULL, NULL, 'ai-tools');
SELECT public._seed_signal('jeremyphoward', 'Jeremy Howard', 'twitter', 'https://x.com/jeremyphoward', 'ai_founder', NULL, NULL, 'education');
SELECT public._seed_signal('kaifulee', 'Kai-Fu Lee', 'twitter', 'https://x.com/kaifulee', 'ai_founder', NULL, NULL, 'ai-influencers');

-- AI News
SELECT public._seed_signal('TheRundownAI', 'The Rundown AI', 'twitter', 'https://x.com/TheRundownAI', 'ai_news', NULL, NULL, 'tech-news');
SELECT public._seed_signal('rowancheung', 'Rowan Cheung', 'twitter', 'https://x.com/rowancheung', 'ai_news', NULL, NULL, 'tech-news');
SELECT public._seed_signal('OpenAI', 'OpenAI', 'twitter', 'https://x.com/OpenAI', 'ai_news', NULL, NULL, 'ai-tools');
SELECT public._seed_signal('GoogleAI', 'Google AI', 'twitter', 'https://x.com/GoogleAI', 'ai_news', NULL, NULL, 'ai-research');
SELECT public._seed_signal('GoogleDeepMind', 'Google DeepMind', 'twitter', 'https://x.com/GoogleDeepMind', 'ai_news', NULL, NULL, 'ai-research');
SELECT public._seed_signal('lexfridman', 'Lex Fridman', 'twitter', 'https://x.com/lexfridman', 'ai_news', NULL, NULL, 'ai-research');
SELECT public._seed_signal('svpino', 'Santiago Valdarrama', 'twitter', 'https://x.com/svpino', 'ai_news', NULL, NULL, 'ai-influencers');
SELECT public._seed_signal('ai_breakfast', 'AI Breakfast', 'twitter', 'https://x.com/ai_breakfast', 'ai_news', NULL, NULL, 'tech-news');

-- Tech Journalists
SELECT public._seed_signal('CaseyNewton', 'Casey Newton', 'twitter', 'https://x.com/CaseyNewton', 'tech_journalist', NULL, NULL, 'tech-journalism');
SELECT public._seed_signal('karaswisher', 'Kara Swisher', 'twitter', 'https://x.com/karaswisher', 'tech_journalist', NULL, NULL, 'tech-journalism');
SELECT public._seed_signal('CadeMetz', 'Cade Metz', 'twitter', 'https://x.com/CadeMetz', 'tech_journalist', NULL, NULL, 'tech-journalism');
SELECT public._seed_signal('willknight', 'Will Knight', 'twitter', 'https://x.com/willknight', 'tech_journalist', NULL, NULL, 'tech-journalism');
SELECT public._seed_signal('kevroose', 'Kevin Roose', 'twitter', 'https://x.com/kevroose', 'tech_journalist', NULL, NULL, 'tech-journalism');

-- ============================================================
-- RSS/BLOG FEEDS (28)
-- ============================================================

-- Tech News
SELECT public._seed_signal('the-verge', 'The Verge', 'blog', 'https://www.theverge.com', 'tech_news', 'https://www.theverge.com/rss/index.xml', 'rss', 'tech-news');
SELECT public._seed_signal('techcrunch', 'TechCrunch', 'blog', 'https://techcrunch.com', 'tech_news', 'https://techcrunch.com/feed/', 'rss', 'tech-news');
SELECT public._seed_signal('arstechnica', 'Ars Technica', 'blog', 'https://arstechnica.com', 'tech_news', 'https://feeds.arstechnica.com/arstechnica/index', 'rss', 'tech-news');
SELECT public._seed_signal('wired', 'Wired', 'blog', 'https://www.wired.com', 'tech_news', 'https://www.wired.com/feed/rss', 'rss', 'tech-news');
SELECT public._seed_signal('hackernews', 'Hacker News', 'blog', 'https://news.ycombinator.com', 'tech_news', 'https://hnrss.org/frontpage', 'rss', 'tech-news');
SELECT public._seed_signal('mit-tech-review', 'MIT Technology Review', 'blog', 'https://www.technologyreview.com', 'tech_news', 'https://www.technologyreview.com/feed/', 'rss', 'tech-news');
SELECT public._seed_signal('engadget', 'Engadget', 'blog', 'https://www.engadget.com', 'tech_news', 'https://www.engadget.com/rss.xml', 'rss', 'tech-news');
SELECT public._seed_signal('the-register', 'The Register', 'blog', 'https://www.theregister.com', 'tech_news', 'https://www.theregister.com/headlines.atom', 'atom', 'tech-news');
SELECT public._seed_signal('ieee-spectrum', 'IEEE Spectrum', 'blog', 'https://spectrum.ieee.org', 'tech_news', 'https://spectrum.ieee.org/feeds/feed.rss', 'rss', 'tech-news');

-- AI News
SELECT public._seed_signal('venturebeat-ai', 'VentureBeat AI', 'blog', 'https://venturebeat.com/category/ai/', 'ai_news', 'https://venturebeat.com/category/ai/feed/', 'rss', 'tech-news');
SELECT public._seed_signal('the-decoder', 'The Decoder', 'blog', 'https://the-decoder.com', 'ai_news', 'https://the-decoder.com/feed/', 'rss', 'tech-news');
SELECT public._seed_signal('ai-news-site', 'AI News', 'blog', 'https://artificialintelligence-news.com', 'ai_news', 'https://artificialintelligence-news.com/feed/', 'rss', 'tech-news');
SELECT public._seed_signal('import-ai', 'Import AI', 'blog', 'https://importai.substack.com', 'ai_news', 'https://importai.substack.com/feed', 'rss', 'ai-research');
SELECT public._seed_signal('the-batch', 'The Batch', 'blog', 'https://www.deeplearning.ai/the-batch/', 'ai_news', 'https://www.deeplearning.ai/the-batch/feed/', 'rss', 'ai-research');
SELECT public._seed_signal('huggingface-blog', 'Hugging Face Blog', 'blog', 'https://huggingface.co/blog', 'ai_news', 'https://huggingface.co/blog/feed.xml', 'rss', 'ai-tools');
SELECT public._seed_signal('openai-blog', 'OpenAI Blog', 'blog', 'https://openai.com/blog', 'ai_news', 'https://openai.com/blog/rss.xml', 'rss', 'ai-research');
SELECT public._seed_signal('anthropic-news', 'Anthropic News', 'blog', 'https://www.anthropic.com/news', 'ai_news', 'https://www.anthropic.com/rss.xml', 'rss', 'ai-research');

-- VC/Startup
SELECT public._seed_signal('crunchbase-news', 'Crunchbase News', 'blog', 'https://news.crunchbase.com', 'vc_startup', 'https://news.crunchbase.com/feed/', 'rss', 'tech-vcs');
SELECT public._seed_signal('saastr', 'SaaStr', 'blog', 'https://www.saastr.com', 'vc_startup', 'https://www.saastr.com/feed/', 'rss', 'saas-builders');
SELECT public._seed_signal('first-round-review', 'First Round Review', 'blog', 'https://review.firstround.com', 'vc_startup', 'https://review.firstround.com/feed.xml', 'rss', 'tech-vcs');
SELECT public._seed_signal('a16z-blog', 'a16z Blog', 'blog', 'https://a16z.com', 'vc_startup', 'https://a16z.com/feed/', 'rss', 'tech-vcs');
SELECT public._seed_signal('yc-blog', 'Y Combinator Blog', 'blog', 'https://www.ycombinator.com/blog', 'vc_startup', 'https://www.ycombinator.com/blog/rss/', 'rss', 'tech-vcs');
SELECT public._seed_signal('paul-graham', 'Paul Graham Essays', 'blog', 'https://paulgraham.com', 'vc_startup', 'http://www.aaronsw.com/2002/feeds/pgessays.rss', 'rss', 'tech-vcs');

-- Research
SELECT public._seed_signal('arxiv-cs-ai', 'arXiv CS.AI', 'blog', 'https://arxiv.org/list/cs.AI/recent', 'research', 'https://rss.arxiv.org/rss/cs.AI', 'rss', 'ai-research');
SELECT public._seed_signal('arxiv-cs-lg', 'arXiv CS.LG', 'blog', 'https://arxiv.org/list/cs.LG/recent', 'research', 'https://rss.arxiv.org/rss/cs.LG', 'rss', 'ai-research');
SELECT public._seed_signal('arxiv-cs-cl', 'arXiv CS.CL', 'blog', 'https://arxiv.org/list/cs.CL/recent', 'research', 'https://rss.arxiv.org/rss/cs.CL', 'rss', 'ai-research');
SELECT public._seed_signal('google-ai-blog', 'Google AI Blog', 'blog', 'https://blog.research.google', 'research', 'https://blog.research.google/feeds/posts/default?alt=rss', 'rss', 'ai-research');
SELECT public._seed_signal('meta-ai-blog', 'Meta AI Blog', 'blog', 'https://ai.meta.com/blog/', 'research', 'https://ai.meta.com/blog/rss/', 'rss', 'ai-research');

-- ============================================================
-- YOUTUBE CHANNELS (21)
-- ============================================================

-- AI Education
SELECT public._seed_signal('3blue1brown', '3Blue1Brown', 'youtube', 'https://youtube.com/@3blue1brown', 'ai_education', NULL, NULL, 'education');
SELECT public._seed_signal('Deeplearningai', 'DeepLearning.AI', 'youtube', 'https://youtube.com/@Deeplearningai', 'ai_education', NULL, NULL, 'education');
SELECT public._seed_signal('sentdex', 'Sentdex', 'youtube', 'https://youtube.com/@sentdex', 'ai_education', NULL, NULL, 'education');
SELECT public._seed_signal('IBMTechnology', 'IBM Technology', 'youtube', 'https://youtube.com/@IBMTechnology', 'ai_education', NULL, NULL, 'education');
SELECT public._seed_signal('Fireship', 'Fireship', 'youtube', 'https://youtube.com/@Fireship', 'ai_education', NULL, NULL, 'education');
SELECT public._seed_signal('AndrejKarpathy', 'Andrej Karpathy', 'youtube', 'https://youtube.com/@AndrejKarpathy', 'ai_education', NULL, NULL, 'ai-research');

-- AI News
SELECT public._seed_signal('aiexplained-official', 'AI Explained', 'youtube', 'https://youtube.com/@aiexplained-official', 'ai_news', NULL, NULL, 'tech-news');
SELECT public._seed_signal('maboroshi', 'Matt Wolfe', 'youtube', 'https://youtube.com/@maboroshi', 'ai_news', NULL, NULL, 'ai-tools');
SELECT public._seed_signal('TheAiGrid', 'TheAIGRID', 'youtube', 'https://youtube.com/@TheAiGrid', 'ai_news', NULL, NULL, 'tech-news');
SELECT public._seed_signal('WesRoth', 'Wes Roth', 'youtube', 'https://youtube.com/@WesRoth', 'ai_news', NULL, NULL, 'tech-news');
SELECT public._seed_signal('MatthewBerman', 'Matthew Berman', 'youtube', 'https://youtube.com/@MatthewBerman', 'ai_news', NULL, NULL, 'tech-news');
SELECT public._seed_signal('TwoMinutePapers', 'Two Minute Papers', 'youtube', 'https://youtube.com/@TwoMinutePapers', 'ai_news', NULL, NULL, 'ai-research');

-- Tech Review
SELECT public._seed_signal('mkbhd', 'MKBHD', 'youtube', 'https://youtube.com/@mkbhd', 'tech_review', NULL, NULL, 'tech-news');
SELECT public._seed_signal('LinusTechTips', 'Linus Tech Tips', 'youtube', 'https://youtube.com/@LinusTechTips', 'tech_review', NULL, NULL, 'tech-news');
SELECT public._seed_signal('lexfridman', 'Lex Fridman', 'youtube', 'https://youtube.com/@lexfridman', 'tech_review', NULL, NULL, 'ai-research');
SELECT public._seed_signal('DwarkeshPatel', 'Dwarkesh Patel', 'youtube', 'https://youtube.com/@DwarkeshPatel', 'tech_review', NULL, NULL, 'ai-research');

-- AI Research
SELECT public._seed_signal('YannicKilcher', 'Yannic Kilcher', 'youtube', 'https://youtube.com/@YannicKilcher', 'ai_research', NULL, NULL, 'ai-research');
SELECT public._seed_signal('stanfordonline', 'Stanford Online', 'youtube', 'https://youtube.com/@stanfordonline', 'ai_research', NULL, NULL, 'education');
SELECT public._seed_signal('mitocw', 'MIT OpenCourseWare', 'youtube', 'https://youtube.com/@mitocw', 'ai_research', NULL, NULL, 'education');
SELECT public._seed_signal('MachineLearningStreetTalk', 'ML Street Talk', 'youtube', 'https://youtube.com/@MachineLearningStreetTalk', 'ai_research', NULL, NULL, 'ai-research');
SELECT public._seed_signal('Google_DeepMind', 'DeepMind', 'youtube', 'https://youtube.com/@Google_DeepMind', 'ai_research', NULL, NULL, 'ai-research');

-- ============================================================
-- Cleanup: drop the helper function (no longer needed)
-- ============================================================
DROP FUNCTION IF EXISTS public._seed_signal;

-- ============================================================
-- Summary: 115 signals seeded
-- Instagram: 28 | Twitter/X: 38 | RSS/Blog: 28 | YouTube: 21
-- ============================================================
