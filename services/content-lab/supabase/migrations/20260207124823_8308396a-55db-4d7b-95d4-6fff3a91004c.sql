-- Add category/bundle field to rss_sources for organizing feeds
ALTER TABLE public.rss_sources 
ADD COLUMN IF NOT EXISTS category TEXT DEFAULT 'general',
ADD COLUMN IF NOT EXISTS bundle_name TEXT,
ADD COLUMN IF NOT EXISTS icon_emoji TEXT DEFAULT '📰',
ADD COLUMN IF NOT EXISTS priority INTEGER DEFAULT 0;

-- Add index for category lookups
CREATE INDEX IF NOT EXISTS idx_rss_sources_category ON public.rss_sources(category);

-- Update existing sources with categories
UPDATE public.rss_sources SET category = 'youtube', bundle_name = 'YouTube Creators', icon_emoji = '🎬' WHERE feed_url LIKE '%youtube%' OR name ILIKE '%youtube%';
UPDATE public.rss_sources SET category = 'instagram', bundle_name = 'Instagram', icon_emoji = '📸' WHERE feed_url LIKE '%instagram%' OR name ILIKE '%instagram%';
UPDATE public.rss_sources SET category = 'tech_news', bundle_name = 'Tech News', icon_emoji = '💻' WHERE name ILIKE '%tech%' OR name ILIKE '%verge%' OR name ILIKE '%MIT%';
UPDATE public.rss_sources SET category = 'podcast', bundle_name = 'Podcasts', icon_emoji = '🎙️' WHERE name ILIKE '%podcast%';

-- Create a view for links with source info for easier querying
CREATE OR REPLACE VIEW public.links_with_source AS
SELECT 
  l.*,
  rs.name as rss_source_name,
  rs.category as source_category,
  rs.bundle_name as source_bundle,
  rs.icon_emoji as source_icon
FROM public.links l
LEFT JOIN public.rss_sources rs ON l.source_url = rs.website_url OR l.source_name = rs.name;