-- Fix the security definer view by recreating with SECURITY INVOKER
DROP VIEW IF EXISTS public.links_with_source;

CREATE VIEW public.links_with_source 
WITH (security_invoker = true)
AS
SELECT 
  l.*,
  rs.name as rss_source_name,
  rs.category as source_category,
  rs.bundle_name as source_bundle,
  rs.icon_emoji as source_icon
FROM public.links l
LEFT JOIN public.rss_sources rs ON l.source_url = rs.website_url OR l.source_name = rs.name;