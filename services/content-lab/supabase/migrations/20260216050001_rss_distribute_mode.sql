-- Add distribute mode to RSS sources for routing items to individual signal profiles
-- feed_mode: 'links' (default, existing behavior) or 'distribute' (route to creator profiles)

ALTER TABLE rss_sources
  ADD COLUMN IF NOT EXISTS feed_mode text NOT NULL DEFAULT 'links'
  CHECK (feed_mode IN ('links', 'distribute'));

-- Track which RSS source auto-created a creator
ALTER TABLE creators
  ADD COLUMN IF NOT EXISTS source_rss_id uuid REFERENCES rss_sources(id) ON DELETE SET NULL;

-- Index for efficient lookup of distribute-mode sources
CREATE INDEX IF NOT EXISTS idx_rss_sources_distribute_active
  ON rss_sources (feed_mode, is_active)
  WHERE feed_mode = 'distribute' AND is_active = true;

COMMENT ON COLUMN rss_sources.feed_mode IS 'links = insert into links table (default), distribute = route items to individual creator signal profiles';
COMMENT ON COLUMN creators.source_rss_id IS 'The RSS source that auto-created this creator (if any)';
