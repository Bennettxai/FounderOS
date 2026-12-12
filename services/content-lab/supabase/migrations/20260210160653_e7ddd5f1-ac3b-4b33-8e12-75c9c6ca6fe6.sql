-- Fix CLIENT_SIDE_AUTH: Replace public read policies with authenticated-only for sensitive business intelligence tables

-- posts
DROP POLICY IF EXISTS "Public read access" ON public.posts;
CREATE POLICY "Authenticated users can read posts"
  ON public.posts FOR SELECT
  TO authenticated
  USING (true);

-- content_analysis
DROP POLICY IF EXISTS "Public read access" ON public.content_analysis;
CREATE POLICY "Authenticated users can read content_analysis"
  ON public.content_analysis FOR SELECT
  TO authenticated
  USING (true);

-- viral_playbooks
DROP POLICY IF EXISTS "Public read access" ON public.viral_playbooks;
CREATE POLICY "Authenticated users can read viral_playbooks"
  ON public.viral_playbooks FOR SELECT
  TO authenticated
  USING (true);

-- daily_reports
DROP POLICY IF EXISTS "Public read access" ON public.daily_reports;
CREATE POLICY "Authenticated users can read daily_reports"
  ON public.daily_reports FOR SELECT
  TO authenticated
  USING (true);

-- creators
DROP POLICY IF EXISTS "Public read access" ON public.creators;
CREATE POLICY "Authenticated users can read creators"
  ON public.creators FOR SELECT
  TO authenticated
  USING (true);

-- signal_feeds
DROP POLICY IF EXISTS "Public read access" ON public.signal_feeds;
CREATE POLICY "Authenticated users can read signal_feeds"
  ON public.signal_feeds FOR SELECT
  TO authenticated
  USING (true);

-- signal_niches
DROP POLICY IF EXISTS "Public read access" ON public.signal_niches;
CREATE POLICY "Authenticated users can read signal_niches"
  ON public.signal_niches FOR SELECT
  TO authenticated
  USING (true);

-- scrape_jobs
DROP POLICY IF EXISTS "Public read access" ON public.scrape_jobs;
CREATE POLICY "Authenticated users can read scrape_jobs"
  ON public.scrape_jobs FOR SELECT
  TO authenticated
  USING (true);

-- post_comments
DROP POLICY IF EXISTS "Public read access" ON public.post_comments;
CREATE POLICY "Authenticated users can read post_comments"
  ON public.post_comments FOR SELECT
  TO authenticated
  USING (true);

-- bundles
DROP POLICY IF EXISTS "Public read access" ON public.bundles;
CREATE POLICY "Authenticated users can read bundles"
  ON public.bundles FOR SELECT
  TO authenticated
  USING (true);

-- bundle_feeds
DROP POLICY IF EXISTS "Public read access" ON public.bundle_feeds;
CREATE POLICY "Authenticated users can read bundle_feeds"
  ON public.bundle_feeds FOR SELECT
  TO authenticated
  USING (true);

-- niches
DROP POLICY IF EXISTS "Public read access" ON public.niches;
CREATE POLICY "Authenticated users can read niches"
  ON public.niches FOR SELECT
  TO authenticated
  USING (true);

-- rss_sources
DROP POLICY IF EXISTS "Public read access" ON public.rss_sources;
CREATE POLICY "Authenticated users can read rss_sources"
  ON public.rss_sources FOR SELECT
  TO authenticated
  USING (true);
