-- ============================================================================
-- Clean HTML tags from link descriptions
-- Some RSS feeds had entity-encoded HTML that wasn't stripped properly
-- ============================================================================

-- Null out descriptions that contain raw HTML tags (YouTube embeds, iframes, etc.)
UPDATE public.links
SET description = NULL
WHERE description IS NOT NULL
  AND description ~ '<div|<iframe|<img|<span|style="';
