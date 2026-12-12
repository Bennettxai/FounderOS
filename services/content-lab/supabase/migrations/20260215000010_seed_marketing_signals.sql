-- ============================================================
-- 20260215_010_seed_marketing_signals.sql
-- Seed marketing, sales & business strategy creators
-- Adds new taxonomy niches + ~75 new signals across platforms
-- Idempotent: ON CONFLICT DO NOTHING throughout
-- ============================================================

-- NOTE: 'facebook' enum value added in 20260215000006_consolidated_schema.sql

-- ============================================================
-- STEP 1: Add new Marketing & Advertising sub-niches
-- ============================================================
INSERT INTO niches (name, slug, description, parent_id, icon_emoji)
SELECT sub.name, sub.slug, sub.description, p.id, sub.emoji
FROM (VALUES
  ('Sales Training',           'sales-training',           'Sales methodologies, closing & negotiation',  '🎯'),
  ('Direct Response',          'direct-response',          'Direct response marketing & copywriting',     '✉️'),
  ('Business Scaling',         'business-scaling',         'Business growth, acquisition & scaling',       '📈'),
  ('SEO & Growth',             'seo-growth',               'SEO, growth hacking & digital marketing',     '🔍'),
  ('Personal Branding',        'personal-branding',        'Personal brand building & thought leadership', '⭐'),
  ('Funnels & Conversion',     'funnels-conversion',       'Sales funnels, landing pages & CRO',          '🔄'),
  ('Agency Building',          'agency-building',          'Marketing & creative agency growth',           '🏢'),
  ('E-Commerce Growth',        'ecommerce-growth',         'E-commerce scaling, DTC & marketplace',       '🛍️')
) AS sub(name, slug, description, emoji)
CROSS JOIN (SELECT id FROM niches WHERE slug = 'marketing-advertising') p
ON CONFLICT DO NOTHING;

-- ============================================================
-- STEP 2: Re-create the seed helper (dropped at end of 007)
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
-- TWITTER/X — Marketing, Sales & Business (20)
-- ============================================================

-- Sales Training
SELECT public._seed_signal('JeijM', 'Jeremy Miner', 'twitter', 'https://x.com/JeijM', 'sales_training', NULL, NULL, 'sales-training');
SELECT public._seed_signal('IAmAlenSultanic', 'Alen Sultanic', 'twitter', 'https://x.com/IAmAlenSultanic', 'marketing_strategist', NULL, NULL, 'direct-response');
SELECT public._seed_signal('GrantCardone', 'Grant Cardone', 'twitter', 'https://x.com/GrantCardone', 'sales_training', NULL, NULL, 'sales-training');
SELECT public._seed_signal('wolfofwallst', 'Jordan Belfort', 'twitter', 'https://x.com/wolfofwallst', 'sales_training', NULL, NULL, 'sales-training');
SELECT public._seed_signal('daborea', 'Dan Lok', 'twitter', 'https://x.com/daborea', 'sales_training', NULL, NULL, 'sales-training');

-- Marketing Strategists
SELECT public._seed_signal('AlexHormozi', 'Alex Hormozi', 'twitter', 'https://x.com/AlexHormozi', 'business_scaling', NULL, NULL, 'business-scaling');
SELECT public._seed_signal('laborea', 'Leila Hormozi', 'twitter', 'https://x.com/leilahormozi', 'business_scaling', NULL, NULL, 'business-scaling');
SELECT public._seed_signal('garyvee', 'Gary Vaynerchuk', 'twitter', 'https://x.com/garyvee', 'marketing_strategist', NULL, NULL, 'social-media-marketing');
SELECT public._seed_signal('neilpatel', 'Neil Patel', 'twitter', 'https://x.com/neilpatel', 'seo_marketing', NULL, NULL, 'seo-growth');
SELECT public._seed_signal('russellbrunson', 'Russell Brunson', 'twitter', 'https://x.com/russellbrunson', 'funnels_marketing', NULL, NULL, 'funnels-conversion');
SELECT public._seed_signal('thejustinwelsh', 'Justin Welsh', 'twitter', 'https://x.com/thejustinwelsh', 'solopreneur', NULL, NULL, 'personal-branding');

-- Growth & Agency
SELECT public._seed_signal('SabriSuby', 'Sabri Suby', 'twitter', 'https://x.com/SabriSuby', 'agency_growth', NULL, NULL, 'agency-building');
SELECT public._seed_signal('ImanGadzhi', 'Iman Gadzhi', 'twitter', 'https://x.com/ImanGadzhi', 'agency_growth', NULL, NULL, 'agency-building');
SELECT public._seed_signal('thechrisdo', 'Chris Do', 'twitter', 'https://x.com/thechrisdo', 'personal_branding', NULL, NULL, 'personal-branding');
SELECT public._seed_signal('ryandeiss', 'Ryan Deiss', 'twitter', 'https://x.com/ryandeiss', 'digital_marketing', NULL, NULL, 'funnels-conversion');
SELECT public._seed_signal('ThisIsSethsBlog', 'Seth Godin', 'twitter', 'https://x.com/ThisIsSethsBlog', 'marketing_thought_leader', NULL, NULL, 'personal-branding');
SELECT public._seed_signal('noaborea', 'Noah Kagan', 'twitter', 'https://x.com/noahkagan', 'growth_hacking', NULL, NULL, 'seo-growth');
SELECT public._seed_signal('PatFlynn', 'Pat Flynn', 'twitter', 'https://x.com/PatFlynn', 'online_business', NULL, NULL, 'creator-economy');
SELECT public._seed_signal('SamOvens', 'Sam Ovens', 'twitter', 'https://x.com/SamOvens', 'consulting', NULL, NULL, 'business-scaling');
SELECT public._seed_signal('SteveBartlettSC', 'Steven Bartlett', 'twitter', 'https://x.com/SteveBartlettSC', 'business_media', NULL, NULL, 'personal-branding');

-- ============================================================
-- INSTAGRAM — Marketing, Sales & Business (20)
-- ============================================================

-- Business Scaling
SELECT public._seed_signal('hormozi', 'Alex Hormozi', 'instagram', 'https://instagram.com/hormozi', 'business_scaling', NULL, NULL, 'business-scaling');
SELECT public._seed_signal('leilahormozi', 'Leila Hormozi', 'instagram', 'https://instagram.com/leilahormozi', 'business_scaling', NULL, NULL, 'business-scaling');
SELECT public._seed_signal('garyvee', 'Gary Vaynerchuk', 'instagram', 'https://instagram.com/garyvee', 'marketing_strategist', NULL, NULL, 'social-media-marketing');
SELECT public._seed_signal('neilpatel', 'Neil Patel', 'instagram', 'https://instagram.com/neilpatel', 'seo_marketing', NULL, NULL, 'seo-growth');
SELECT public._seed_signal('grantcardone', 'Grant Cardone', 'instagram', 'https://instagram.com/grantcardone', 'sales_training', NULL, NULL, 'sales-training');

-- Sales & Closing
SELECT public._seed_signal('jeremyleeminer', 'Jeremy Miner', 'instagram', 'https://instagram.com/jeremyleeminer', 'sales_training', NULL, NULL, 'sales-training');
SELECT public._seed_signal('jordanbelfortofficial', 'Jordan Belfort', 'instagram', 'https://instagram.com/jordanbelfortofficial', 'sales_training', NULL, NULL, 'sales-training');
SELECT public._seed_signal('danlokofficial', 'Dan Lok', 'instagram', 'https://instagram.com/danlokofficial', 'sales_training', NULL, NULL, 'sales-training');
SELECT public._seed_signal('closelikegordon', 'Cole Gordon', 'instagram', 'https://instagram.com/closelikegordon', 'sales_training', NULL, NULL, 'sales-training');

-- Marketing & Funnels
SELECT public._seed_signal('russellbrunson', 'Russell Brunson', 'instagram', 'https://instagram.com/russellbrunson', 'funnels_marketing', NULL, NULL, 'funnels-conversion');
SELECT public._seed_signal('sabrisuby', 'Sabri Suby', 'instagram', 'https://instagram.com/sabrisuby', 'agency_growth', NULL, NULL, 'agency-building');
SELECT public._seed_signal('thechrisdo', 'Chris Do', 'instagram', 'https://instagram.com/thechrisdo', 'personal_branding', NULL, NULL, 'personal-branding');

-- Agency & Creator Economy
SELECT public._seed_signal('imangadzhi', 'Iman Gadzhi', 'instagram', 'https://instagram.com/imangadzhi', 'agency_growth', NULL, NULL, 'agency-building');
SELECT public._seed_signal('raviabuv', 'Ravi Abuvala', 'instagram', 'https://instagram.com/raviabuv', 'business_scaling', NULL, NULL, 'business-scaling');
SELECT public._seed_signal('thejustinwelsh', 'Justin Welsh', 'instagram', 'https://instagram.com/thejustinwelsh', 'solopreneur', NULL, NULL, 'personal-branding');
SELECT public._seed_signal('vanessalau.co', 'Vanessa Lau', 'instagram', 'https://instagram.com/vanessalau.co', 'content_creator', NULL, NULL, 'creator-economy');
SELECT public._seed_signal('jasminestar', 'Jasmine Star', 'instagram', 'https://instagram.com/jasminestar', 'social_media_marketing', NULL, NULL, 'social-media-marketing');
SELECT public._seed_signal('patflynn', 'Pat Flynn', 'instagram', 'https://instagram.com/patflynn', 'online_business', NULL, NULL, 'creator-economy');
SELECT public._seed_signal('noahkagan', 'Noah Kagan', 'instagram', 'https://instagram.com/noahkagan', 'growth_hacking', NULL, NULL, 'seo-growth');
SELECT public._seed_signal('ryandeiss', 'Ryan Deiss', 'instagram', 'https://instagram.com/ryandeiss', 'digital_marketing', NULL, NULL, 'funnels-conversion');

-- ============================================================
-- LINKEDIN — Marketing & Business Leaders (15)
-- ============================================================

SELECT public._seed_signal('alexhormozi', 'Alex Hormozi', 'linkedin', 'https://linkedin.com/in/alexhormozi', 'business_scaling', NULL, NULL, 'business-scaling');
SELECT public._seed_signal('justinwelsh', 'Justin Welsh', 'linkedin', 'https://linkedin.com/in/justinwelsh', 'solopreneur', NULL, NULL, 'personal-branding');
SELECT public._seed_signal('sethgodin', 'Seth Godin', 'linkedin', 'https://linkedin.com/in/sethgodin', 'marketing_thought_leader', NULL, NULL, 'personal-branding');
SELECT public._seed_signal('annhandley', 'Ann Handley', 'linkedin', 'https://linkedin.com/in/annhandley', 'content_marketing', NULL, NULL, 'content-creation');
SELECT public._seed_signal('jaybaer', 'Jay Baer', 'linkedin', 'https://linkedin.com/in/jaybaer', 'customer_experience', NULL, NULL, 'social-media-marketing');
SELECT public._seed_signal('neilkpatel', 'Neil Patel', 'linkedin', 'https://linkedin.com/in/neilkpatel', 'seo_marketing', NULL, NULL, 'seo-growth');
SELECT public._seed_signal('garyvaynerchuk', 'Gary Vaynerchuk', 'linkedin', 'https://linkedin.com/in/garyvaynerchuk', 'marketing_strategist', NULL, NULL, 'social-media-marketing');
SELECT public._seed_signal('jillkonrath', 'Jill Konrath', 'linkedin', 'https://linkedin.com/in/jillkonrath', 'b2b_sales', NULL, NULL, 'sales-training');
SELECT public._seed_signal('morganjingram', 'Morgan J. Ingram', 'linkedin', 'https://linkedin.com/in/morganjingram', 'sales_development', NULL, NULL, 'sales-training');
SELECT public._seed_signal('aaronross1', 'Aaron Ross', 'linkedin', 'https://linkedin.com/in/aaronross1', 'predictable_revenue', NULL, NULL, 'sales-training');
SELECT public._seed_signal('thechrisdo', 'Chris Do', 'linkedin', 'https://linkedin.com/in/thechrisdo', 'personal_branding', NULL, NULL, 'personal-branding');
SELECT public._seed_signal('ryandeiss', 'Ryan Deiss', 'linkedin', 'https://linkedin.com/in/ryandeiss', 'digital_marketing', NULL, NULL, 'funnels-conversion');
SELECT public._seed_signal('scoremoresales', 'Lori Richardson', 'linkedin', 'https://linkedin.com/in/scoremoresales', 'b2b_sales', NULL, NULL, 'sales-training');
SELECT public._seed_signal('melaniedodaro', 'Melonie Dodaro', 'linkedin', 'https://linkedin.com/in/melaniedodaro', 'linkedin_marketing', NULL, NULL, 'social-media-marketing');
SELECT public._seed_signal('sabrisuby', 'Sabri Suby', 'linkedin', 'https://linkedin.com/in/sabrisuby', 'agency_growth', NULL, NULL, 'agency-building');

-- ============================================================
-- YOUTUBE — Marketing & Business Channels (15)
-- ============================================================

-- Marketing Education
SELECT public._seed_signal('AlexHormozi', 'Alex Hormozi', 'youtube', 'https://youtube.com/@AlexHormozi', 'business_scaling', NULL, NULL, 'business-scaling');
SELECT public._seed_signal('hubspot', 'HubSpot', 'youtube', 'https://youtube.com/@hubspot', 'inbound_marketing', NULL, NULL, 'seo-growth');
SELECT public._seed_signal('AhrefsCom', 'Ahrefs', 'youtube', 'https://youtube.com/@AhrefsCom', 'seo_education', NULL, NULL, 'seo-growth');
SELECT public._seed_signal('NeilPatel', 'Neil Patel', 'youtube', 'https://youtube.com/@NeilPatel', 'seo_marketing', NULL, NULL, 'seo-growth');
SELECT public._seed_signal('backlinko', 'Backlinko', 'youtube', 'https://youtube.com/@backlinko', 'seo_education', NULL, NULL, 'seo-growth');
SELECT public._seed_signal('vanessalau', 'Vanessa Lau', 'youtube', 'https://youtube.com/@vanessalau', 'content_creator', NULL, NULL, 'creator-economy');
SELECT public._seed_signal('DigitalMarketer', 'DigitalMarketer', 'youtube', 'https://youtube.com/@DigitalMarketer', 'digital_marketing', NULL, NULL, 'funnels-conversion');

-- Business Strategy & Sales
SELECT public._seed_signal('thefutur', 'The Futur', 'youtube', 'https://youtube.com/@thefutur', 'personal_branding', NULL, NULL, 'personal-branding');
SELECT public._seed_signal('DanLok', 'Dan Lok', 'youtube', 'https://youtube.com/@DanLok', 'sales_training', NULL, NULL, 'sales-training');
SELECT public._seed_signal('7thLevelHQ', 'Jeremy Miner - 7th Level', 'youtube', 'https://youtube.com/@7thLevelHQ', 'sales_training', NULL, NULL, 'sales-training');
SELECT public._seed_signal('noahkagan', 'Noah Kagan', 'youtube', 'https://youtube.com/@noahkagan', 'growth_hacking', NULL, NULL, 'seo-growth');
SELECT public._seed_signal('smartpassiveincome', 'Pat Flynn - SPI', 'youtube', 'https://youtube.com/@smartpassiveincome', 'online_business', NULL, NULL, 'creator-economy');
SELECT public._seed_signal('AdamErhart', 'Adam Erhart', 'youtube', 'https://youtube.com/@AdamErhart', 'social_media_marketing', NULL, NULL, 'social-media-marketing');
SELECT public._seed_signal('marieforleo', 'Marie Forleo', 'youtube', 'https://youtube.com/@marieforleo', 'business_coaching', NULL, NULL, 'personal-branding');
SELECT public._seed_signal('TheDiaryOfACEO', 'The Diary of a CEO', 'youtube', 'https://youtube.com/@TheDiaryOfACEO', 'business_media', NULL, NULL, 'personal-branding');

-- ============================================================
-- RSS/BLOG FEEDS — Marketing & Business (10)
-- ============================================================

SELECT public._seed_signal('seth-godin-blog', 'Seth Godin Blog', 'blog', 'https://seths.blog', 'marketing_thought_leader', 'https://seths.blog/feed/', 'rss', 'personal-branding');
SELECT public._seed_signal('copyblogger', 'Copyblogger', 'blog', 'https://copyblogger.com', 'content_marketing', 'https://copyblogger.com/feed/', 'rss', 'content-creation');
SELECT public._seed_signal('hubspot-blog', 'HubSpot Blog', 'blog', 'https://blog.hubspot.com', 'inbound_marketing', 'https://blog.hubspot.com/rss.xml', 'rss', 'seo-growth');
SELECT public._seed_signal('moz-blog', 'Moz Blog', 'blog', 'https://moz.com/blog', 'seo_education', 'https://moz.com/feed', 'rss', 'seo-growth');
SELECT public._seed_signal('ahrefs-blog', 'Ahrefs Blog', 'blog', 'https://ahrefs.com/blog', 'seo_education', 'https://ahrefs.com/blog/feed/', 'rss', 'seo-growth');
SELECT public._seed_signal('hormozi-blog', 'Hormozi Blog', 'blog', 'https://www.acquisition.com/blog', 'business_scaling', 'https://www.acquisition.com/blog-feed.xml', 'rss', 'business-scaling');
SELECT public._seed_signal('clickfunnels-blog', 'ClickFunnels Blog', 'blog', 'https://www.clickfunnels.com/blog', 'funnels_marketing', 'https://www.clickfunnels.com/blog/feed', 'rss', 'funnels-conversion');
SELECT public._seed_signal('smartpassiveincome-blog', 'Smart Passive Income', 'blog', 'https://www.smartpassiveincome.com', 'online_business', 'https://www.smartpassiveincome.com/feed/', 'rss', 'creator-economy');
SELECT public._seed_signal('backlinko-blog', 'Backlinko Blog', 'blog', 'https://backlinko.com', 'seo_education', 'https://backlinko.com/feed', 'rss', 'seo-growth');
SELECT public._seed_signal('conversionxl', 'ConversionXL (CXL)', 'blog', 'https://cxl.com/blog', 'conversion_optimization', 'https://cxl.com/blog/feed/', 'rss', 'funnels-conversion');

-- ============================================================
-- FACEBOOK — Marketing & Business (10)
-- ============================================================

-- Alen Sultanic — heavy on Facebook, marketing psychology
SELECT public._seed_signal('AlenSultanic', 'Alen Sultanic', 'facebook', 'https://facebook.com/AlenSultanic', 'marketing_strategist', NULL, NULL, 'direct-response');

-- Major marketing/sales figures active on Facebook
SELECT public._seed_signal('AlexHormozi', 'Alex Hormozi', 'facebook', 'https://facebook.com/AlexHormozi', 'business_scaling', NULL, NULL, 'business-scaling');
SELECT public._seed_signal('garyvee', 'Gary Vaynerchuk', 'facebook', 'https://facebook.com/gary', 'marketing_strategist', NULL, NULL, 'social-media-marketing');
SELECT public._seed_signal('grantcardone', 'Grant Cardone', 'facebook', 'https://facebook.com/grantcardonefan', 'sales_training', NULL, NULL, 'sales-training');
SELECT public._seed_signal('russellbrunson', 'Russell Brunson', 'facebook', 'https://facebook.com/RussellBrunson', 'funnels_marketing', NULL, NULL, 'funnels-conversion');
SELECT public._seed_signal('danlok', 'Dan Lok', 'facebook', 'https://facebook.com/DanLokOfficial', 'sales_training', NULL, NULL, 'sales-training');
SELECT public._seed_signal('neilpatel', 'Neil Patel', 'facebook', 'https://facebook.com/neilkpatel', 'seo_marketing', NULL, NULL, 'seo-growth');
SELECT public._seed_signal('taborea', 'Tony Robbins', 'facebook', 'https://facebook.com/TonyRobbins', 'business_coaching', NULL, NULL, 'personal-branding');
SELECT public._seed_signal('brendonburchard', 'Brendon Burchard', 'facebook', 'https://facebook.com/BrendonBurchard', 'high_performance', NULL, NULL, 'personal-branding');
SELECT public._seed_signal('myrongolden', 'Myron Golden', 'facebook', 'https://facebook.com/MyronGoldenTraining', 'sales_training', NULL, NULL, 'sales-training');

-- ============================================================
-- Cleanup: drop the helper function
-- ============================================================
DROP FUNCTION IF EXISTS public._seed_signal;

-- ============================================================
-- Summary: ~90 new marketing/sales/business signals seeded
-- Twitter/X: 20 | Instagram: 20 | LinkedIn: 15 | YouTube: 15
-- RSS/Blog: 10 | Facebook: 10
-- New niches: 8 (under Marketing & Advertising)
-- New platform: facebook added to platform_type enum
-- ============================================================
