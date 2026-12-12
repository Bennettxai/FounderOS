-- ============================================================================
-- Backfill rss_source_id on existing links where source_name matches
-- Also try matching by source_url containing the rss_sources feed domain
-- ============================================================================

-- Match 1: source_name = rss_sources.name (same workspace)
UPDATE public.links l
SET rss_source_id = rs.id
FROM public.rss_sources rs
WHERE l.is_from_rss = true
  AND l.rss_source_id IS NULL
  AND l.source_name IS NOT NULL
  AND l.source_name = rs.name
  AND l.workspace_id = rs.workspace_id;

-- Match 2: For links that still have no rss_source_id, try matching on workspace
-- where only one rss_source exists (common case for new users)
UPDATE public.links l
SET rss_source_id = sub.rss_id
FROM (
  SELECT l2.id AS link_id, rs2.id AS rss_id
  FROM public.links l2
  JOIN public.rss_sources rs2 ON rs2.workspace_id = l2.workspace_id
  WHERE l2.is_from_rss = true
    AND l2.rss_source_id IS NULL
    AND NOT EXISTS (
      SELECT 1 FROM public.rss_sources rs3
      WHERE rs3.workspace_id = l2.workspace_id AND rs3.id != rs2.id
    )
) sub
WHERE l.id = sub.link_id;
