-- Add missing indexes for foreign-key columns that lack them.
-- These improve JOIN and WHERE performance on frequently queried tables.

CREATE INDEX IF NOT EXISTS idx_scrape_jobs_creator_id
  ON scrape_jobs (creator_id);

CREATE INDEX IF NOT EXISTS idx_scrape_jobs_signal_feed_id
  ON scrape_jobs (signal_feed_id);

CREATE INDEX IF NOT EXISTS idx_viral_playbooks_post_id
  ON viral_playbooks (post_id);

CREATE INDEX IF NOT EXISTS idx_post_comments_post_id
  ON post_comments (post_id);
