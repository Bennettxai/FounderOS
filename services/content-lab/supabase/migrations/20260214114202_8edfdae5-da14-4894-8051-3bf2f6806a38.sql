
-- Re-link signals to niches (signals already exist, just need niche assignments)
CREATE OR REPLACE FUNCTION public._assign_niche(
  p_handle TEXT,
  p_platform public.platform_type,
  p_niche_slug TEXT
) RETURNS void AS $$
DECLARE
  v_id UUID;
  v_niche_id UUID;
BEGIN
  SELECT c.id INTO v_id FROM public.creators c WHERE c.handle = p_handle AND c.platform = p_platform LIMIT 1;
  IF v_id IS NULL THEN RETURN; END IF;
  SELECT n.id INTO v_niche_id FROM public.niches n WHERE n.slug = p_niche_slug LIMIT 1;
  IF v_niche_id IS NULL THEN RETURN; END IF;
  INSERT INTO public.signal_niches (signal_id, niche_id) VALUES (v_id, v_niche_id) ON CONFLICT DO NOTHING;
END;
$$ LANGUAGE plpgsql;

-- Twitter
SELECT public._assign_niche('JeijM', 'twitter', 'sales-training');
SELECT public._assign_niche('IAmAlenSultanic', 'twitter', 'direct-response');
SELECT public._assign_niche('GrantCardone', 'twitter', 'sales-training');
SELECT public._assign_niche('wolfofwallst', 'twitter', 'sales-training');
SELECT public._assign_niche('daborea', 'twitter', 'sales-training');
SELECT public._assign_niche('AlexHormozi', 'twitter', 'business-scaling');
SELECT public._assign_niche('laborea', 'twitter', 'business-scaling');
SELECT public._assign_niche('garyvee', 'twitter', 'social-media-marketing');
SELECT public._assign_niche('neilpatel', 'twitter', 'seo-growth');
SELECT public._assign_niche('russellbrunson', 'twitter', 'funnels-conversion');
SELECT public._assign_niche('thejustinwelsh', 'twitter', 'personal-branding');
SELECT public._assign_niche('SabriSuby', 'twitter', 'agency-building');
SELECT public._assign_niche('ImanGadzhi', 'twitter', 'agency-building');
SELECT public._assign_niche('thechrisdo', 'twitter', 'personal-branding');
SELECT public._assign_niche('ryandeiss', 'twitter', 'funnels-conversion');
SELECT public._assign_niche('ThisIsSethsBlog', 'twitter', 'personal-branding');
SELECT public._assign_niche('noaborea', 'twitter', 'seo-growth');
SELECT public._assign_niche('PatFlynn', 'twitter', 'creator-economy');
SELECT public._assign_niche('SamOvens', 'twitter', 'business-scaling');
SELECT public._assign_niche('SteveBartlettSC', 'twitter', 'personal-branding');

-- Instagram
SELECT public._assign_niche('hormozi', 'instagram', 'business-scaling');
SELECT public._assign_niche('leilahormozi', 'instagram', 'business-scaling');
SELECT public._assign_niche('garyvee', 'instagram', 'social-media-marketing');
SELECT public._assign_niche('neilpatel', 'instagram', 'seo-growth');
SELECT public._assign_niche('grantcardone', 'instagram', 'sales-training');
SELECT public._assign_niche('jeremyleeminer', 'instagram', 'sales-training');
SELECT public._assign_niche('jordanbelfortofficial', 'instagram', 'sales-training');
SELECT public._assign_niche('danlokofficial', 'instagram', 'sales-training');
SELECT public._assign_niche('closelikegordon', 'instagram', 'sales-training');
SELECT public._assign_niche('russellbrunson', 'instagram', 'funnels-conversion');
SELECT public._assign_niche('sabrisuby', 'instagram', 'agency-building');
SELECT public._assign_niche('thechrisdo', 'instagram', 'personal-branding');
SELECT public._assign_niche('imangadzhi', 'instagram', 'agency-building');
SELECT public._assign_niche('raviabuv', 'instagram', 'business-scaling');
SELECT public._assign_niche('thejustinwelsh', 'instagram', 'personal-branding');
SELECT public._assign_niche('vanessalau.co', 'instagram', 'creator-economy');
SELECT public._assign_niche('jasminestar', 'instagram', 'social-media-marketing');
SELECT public._assign_niche('patflynn', 'instagram', 'creator-economy');
SELECT public._assign_niche('noahkagan', 'instagram', 'seo-growth');
SELECT public._assign_niche('ryandeiss', 'instagram', 'funnels-conversion');

-- LinkedIn
SELECT public._assign_niche('alexhormozi', 'linkedin', 'business-scaling');
SELECT public._assign_niche('justinwelsh', 'linkedin', 'personal-branding');
SELECT public._assign_niche('sethgodin', 'linkedin', 'personal-branding');
SELECT public._assign_niche('annhandley', 'linkedin', 'content-creation');
SELECT public._assign_niche('jaybaer', 'linkedin', 'social-media-marketing');
SELECT public._assign_niche('neilkpatel', 'linkedin', 'seo-growth');
SELECT public._assign_niche('garyvaynerchuk', 'linkedin', 'social-media-marketing');
SELECT public._assign_niche('jillkonrath', 'linkedin', 'sales-training');
SELECT public._assign_niche('morganjingram', 'linkedin', 'sales-training');
SELECT public._assign_niche('aaronross1', 'linkedin', 'sales-training');
SELECT public._assign_niche('thechrisdo', 'linkedin', 'personal-branding');
SELECT public._assign_niche('ryandeiss', 'linkedin', 'funnels-conversion');
SELECT public._assign_niche('scoremoresales', 'linkedin', 'sales-training');
SELECT public._assign_niche('melaniedodaro', 'linkedin', 'social-media-marketing');
SELECT public._assign_niche('sabrisuby', 'linkedin', 'agency-building');

-- YouTube
SELECT public._assign_niche('AlexHormozi', 'youtube', 'business-scaling');
SELECT public._assign_niche('hubspot', 'youtube', 'seo-growth');
SELECT public._assign_niche('AhrefsCom', 'youtube', 'seo-growth');
SELECT public._assign_niche('NeilPatel', 'youtube', 'seo-growth');
SELECT public._assign_niche('backlinko', 'youtube', 'seo-growth');
SELECT public._assign_niche('vanessalau', 'youtube', 'creator-economy');
SELECT public._assign_niche('DigitalMarketer', 'youtube', 'funnels-conversion');
SELECT public._assign_niche('thefutur', 'youtube', 'personal-branding');
SELECT public._assign_niche('DanLok', 'youtube', 'sales-training');
SELECT public._assign_niche('7thLevelHQ', 'youtube', 'sales-training');
SELECT public._assign_niche('noahkagan', 'youtube', 'seo-growth');
SELECT public._assign_niche('smartpassiveincome', 'youtube', 'creator-economy');
SELECT public._assign_niche('AdamErhart', 'youtube', 'social-media-marketing');
SELECT public._assign_niche('marieforleo', 'youtube', 'personal-branding');
SELECT public._assign_niche('TheDiaryOfACEO', 'youtube', 'personal-branding');

-- Blog/RSS
SELECT public._assign_niche('seth-godin-blog', 'blog', 'personal-branding');
SELECT public._assign_niche('copyblogger', 'blog', 'content-creation');
SELECT public._assign_niche('hubspot-blog', 'blog', 'seo-growth');
SELECT public._assign_niche('moz-blog', 'blog', 'seo-growth');
SELECT public._assign_niche('ahrefs-blog', 'blog', 'seo-growth');
SELECT public._assign_niche('hormozi-blog', 'blog', 'business-scaling');
SELECT public._assign_niche('clickfunnels-blog', 'blog', 'funnels-conversion');
SELECT public._assign_niche('smartpassiveincome-blog', 'blog', 'creator-economy');
SELECT public._assign_niche('backlinko-blog', 'blog', 'seo-growth');
SELECT public._assign_niche('conversionxl', 'blog', 'funnels-conversion');

-- Facebook
SELECT public._assign_niche('AlenSultanic', 'facebook', 'direct-response');
SELECT public._assign_niche('AlexHormozi', 'facebook', 'business-scaling');
SELECT public._assign_niche('garyvee', 'facebook', 'social-media-marketing');
SELECT public._assign_niche('grantcardone', 'facebook', 'sales-training');
SELECT public._assign_niche('russellbrunson', 'facebook', 'funnels-conversion');
SELECT public._assign_niche('danlok', 'facebook', 'sales-training');
SELECT public._assign_niche('neilpatel', 'facebook', 'seo-growth');
SELECT public._assign_niche('taborea', 'facebook', 'personal-branding');
SELECT public._assign_niche('brendonburchard', 'facebook', 'personal-branding');
SELECT public._assign_niche('myrongolden', 'facebook', 'sales-training');

-- Cleanup
DROP FUNCTION IF EXISTS public._assign_niche;
