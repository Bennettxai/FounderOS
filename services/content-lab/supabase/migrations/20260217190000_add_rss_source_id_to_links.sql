-- ============================================================================
-- Add rss_source_id to links table for direct RSS source → link tracking
--
-- Currently links-mode RSS feeds insert into links table but there's no FK
-- back to rss_sources, making it impossible to show links on the source detail page.
-- ============================================================================

-- 1. Add the column (nullable, FK to rss_sources)
ALTER TABLE public.links
  ADD COLUMN IF NOT EXISTS rss_source_id UUID REFERENCES public.rss_sources(id) ON DELETE SET NULL;

-- 2. Create index for fast lookups
CREATE INDEX IF NOT EXISTS idx_links_rss_source_id ON public.links(rss_source_id) WHERE rss_source_id IS NOT NULL;

-- 3. Backfill existing links: match by source_name → rss_sources.name within same workspace
UPDATE public.links l
SET rss_source_id = rs.id
FROM public.rss_sources rs
WHERE l.is_from_rss = true
  AND l.rss_source_id IS NULL
  AND l.source_name = rs.name
  AND l.workspace_id = rs.workspace_id;

NOTIFY pgrst, 'reload schema';
