-- Phase 2: Database Expansion for VC Tracking, Content Creators, and Auto-Update Pipeline
-- This migration adds 9 new tables and extends existing ones

-- =============================================
-- 1. VC Firms Table
-- =============================================
CREATE TABLE IF NOT EXISTS vc_firms (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  slug TEXT UNIQUE NOT NULL,
  description JSONB,
  founded_year INTEGER,
  aum_usd BIGINT, -- Assets Under Management in USD
  firm_type TEXT CHECK (firm_type IN ('venture_capital', 'private_equity', 'growth_equity', 'corporate_vc', 'accelerator', 'angel_group', 'sovereign_wealth', 'family_office', 'hedge_fund')),
  headquarters_id UUID REFERENCES countries(id),
  website_url TEXT,
  crunchbase_url TEXT,
  linkedin_url TEXT,
  logo_url TEXT,
  investment_stages TEXT[], -- seed, series_a, series_b, etc.
  focus_sectors TEXT[], -- ai, fintech, cybersecurity, etc.
  notable_exits TEXT[],
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now()
);

ALTER TABLE vc_firms ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Public read vc_firms" ON vc_firms FOR SELECT USING (true);
CREATE INDEX idx_vc_firms_slug ON vc_firms(slug);
CREATE INDEX idx_vc_firms_headquarters ON vc_firms(headquarters_id);
CREATE INDEX idx_vc_firms_firm_type ON vc_firms(firm_type);

CREATE TRIGGER update_vc_firms_updated_at
  BEFORE UPDATE ON vc_firms
  FOR EACH ROW
  EXECUTE FUNCTION update_updated_at_column();

-- =============================================
-- 2. Portfolio Investments Table
-- =============================================
CREATE TABLE IF NOT EXISTS portfolio_investments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  vc_firm_id UUID NOT NULL REFERENCES vc_firms(id) ON DELETE CASCADE,
  entity_id UUID REFERENCES entities(id) ON DELETE SET NULL,
  company_name TEXT NOT NULL, -- In case entity doesn't exist in our DB
  company_slug TEXT,
  round_type TEXT CHECK (round_type IN ('pre_seed', 'seed', 'series_a', 'series_b', 'series_c', 'series_d', 'series_e', 'growth', 'debt', 'grant', 'ipo', 'acquisition', 'unknown')),
  amount_usd BIGINT,
  valuation_usd BIGINT,
  investment_date DATE,
  is_lead BOOLEAN DEFAULT false,
  status TEXT DEFAULT 'active' CHECK (status IN ('active', 'exited', 'written_off', 'unknown')),
  exit_type TEXT CHECK (exit_type IN ('ipo', 'acquisition', 'spac', 'secondary', 'buyback', NULL)),
  exit_date DATE,
  exit_valuation_usd BIGINT,
  notes TEXT,
  source_url TEXT,
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now()
);

ALTER TABLE portfolio_investments ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Public read portfolio_investments" ON portfolio_investments FOR SELECT USING (true);
CREATE INDEX idx_portfolio_vc_firm ON portfolio_investments(vc_firm_id);
CREATE INDEX idx_portfolio_entity ON portfolio_investments(entity_id);
CREATE INDEX idx_portfolio_round_type ON portfolio_investments(round_type);
CREATE INDEX idx_portfolio_status ON portfolio_investments(status);
CREATE INDEX idx_portfolio_investment_date ON portfolio_investments(investment_date DESC);

CREATE TRIGGER update_portfolio_investments_updated_at
  BEFORE UPDATE ON portfolio_investments
  FOR EACH ROW
  EXECUTE FUNCTION update_updated_at_column();

-- =============================================
-- 3. VC Partners Table
-- =============================================
CREATE TABLE IF NOT EXISTS vc_partners (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  vc_firm_id UUID NOT NULL REFERENCES vc_firms(id) ON DELETE CASCADE,
  person_id UUID REFERENCES persons(id) ON DELETE SET NULL,
  name TEXT NOT NULL, -- In case person doesn't exist in our DB
  slug TEXT,
  title TEXT, -- e.g., 'General Partner', 'Managing Director', 'Partner'
  is_current BOOLEAN DEFAULT true,
  start_date DATE,
  end_date DATE,
  focus_areas TEXT[],
  board_seats INTEGER DEFAULT 0,
  photo_url TEXT,
  linkedin_url TEXT,
  twitter_url TEXT,
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now()
);

ALTER TABLE vc_partners ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Public read vc_partners" ON vc_partners FOR SELECT USING (true);
CREATE INDEX idx_vc_partners_firm ON vc_partners(vc_firm_id);
CREATE INDEX idx_vc_partners_person ON vc_partners(person_id);
CREATE INDEX idx_vc_partners_is_current ON vc_partners(is_current);

CREATE TRIGGER update_vc_partners_updated_at
  BEFORE UPDATE ON vc_partners
  FOR EACH ROW
  EXECUTE FUNCTION update_updated_at_column();

-- =============================================
-- 4. VC Syndicate (Co-investment relationships)
-- =============================================
CREATE TABLE IF NOT EXISTS vc_syndicate (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  firm_a_id UUID NOT NULL REFERENCES vc_firms(id) ON DELETE CASCADE,
  firm_b_id UUID NOT NULL REFERENCES vc_firms(id) ON DELETE CASCADE,
  co_investment_count INTEGER DEFAULT 1,
  first_co_investment DATE,
  last_co_investment DATE,
  notable_deals TEXT[],
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now(),
  UNIQUE(firm_a_id, firm_b_id),
  CHECK (firm_a_id < firm_b_id) -- Enforce ordering to prevent duplicates
);

ALTER TABLE vc_syndicate ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Public read vc_syndicate" ON vc_syndicate FOR SELECT USING (true);
CREATE INDEX idx_vc_syndicate_firm_a ON vc_syndicate(firm_a_id);
CREATE INDEX idx_vc_syndicate_firm_b ON vc_syndicate(firm_b_id);

CREATE TRIGGER update_vc_syndicate_updated_at
  BEFORE UPDATE ON vc_syndicate
  FOR EACH ROW
  EXECUTE FUNCTION update_updated_at_column();

-- =============================================
-- 5. Creator Content Table
-- =============================================
CREATE TABLE IF NOT EXISTS creator_content (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  person_id UUID REFERENCES persons(id) ON DELETE CASCADE,
  platform TEXT NOT NULL CHECK (platform IN ('youtube', 'twitter', 'substack', 'podcast', 'tiktok', 'instagram', 'blog', 'other')),
  external_id TEXT, -- Platform-specific content ID
  title TEXT NOT NULL,
  url TEXT NOT NULL,
  description TEXT,
  thumbnail_url TEXT,
  published_at TIMESTAMPTZ,
  view_count BIGINT DEFAULT 0,
  like_count BIGINT DEFAULT 0,
  comment_count BIGINT DEFAULT 0,
  share_count BIGINT DEFAULT 0,
  duration_seconds INTEGER, -- For video/audio content
  tags TEXT[],
  mentioned_entities TEXT[], -- Entity slugs mentioned in content
  mentioned_persons TEXT[], -- Person slugs mentioned in content
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now(),
  UNIQUE(platform, external_id)
);

ALTER TABLE creator_content ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Public read creator_content" ON creator_content FOR SELECT USING (true);
CREATE INDEX idx_creator_content_person ON creator_content(person_id);
CREATE INDEX idx_creator_content_platform ON creator_content(platform);
CREATE INDEX idx_creator_content_published ON creator_content(published_at DESC);
CREATE INDEX idx_creator_content_views ON creator_content(view_count DESC);

CREATE TRIGGER update_creator_content_updated_at
  BEFORE UPDATE ON creator_content
  FOR EACH ROW
  EXECUTE FUNCTION update_updated_at_column();

-- =============================================
-- 6. Influencer Relationships Table
-- =============================================
CREATE TABLE IF NOT EXISTS influencer_relationships (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  person_a_id UUID NOT NULL REFERENCES persons(id) ON DELETE CASCADE,
  person_b_id UUID NOT NULL REFERENCES persons(id) ON DELETE CASCADE,
  relationship_type TEXT NOT NULL CHECK (relationship_type IN ('collaboration', 'mentorship', 'co_investment', 'co_founded', 'frequent_interaction', 'public_dispute', 'partnership')),
  strength INTEGER DEFAULT 1 CHECK (strength BETWEEN 1 AND 10),
  evidence_urls TEXT[],
  notes TEXT,
  first_observed DATE,
  last_observed DATE,
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now(),
  UNIQUE(person_a_id, person_b_id, relationship_type),
  CHECK (person_a_id != person_b_id)
);

ALTER TABLE influencer_relationships ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Public read influencer_relationships" ON influencer_relationships FOR SELECT USING (true);
CREATE INDEX idx_influencer_rel_person_a ON influencer_relationships(person_a_id);
CREATE INDEX idx_influencer_rel_person_b ON influencer_relationships(person_b_id);
CREATE INDEX idx_influencer_rel_type ON influencer_relationships(relationship_type);

CREATE TRIGGER update_influencer_relationships_updated_at
  BEFORE UPDATE ON influencer_relationships
  FOR EACH ROW
  EXECUTE FUNCTION update_updated_at_column();

-- =============================================
-- 7. Metrics Snapshots Table (Time-series)
-- =============================================
CREATE TABLE IF NOT EXISTS metrics_snapshots (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  entity_type TEXT NOT NULL CHECK (entity_type IN ('entity', 'funder', 'person', 'vc_firm', 'country')),
  entity_id UUID NOT NULL,
  metric_name TEXT NOT NULL, -- e.g., 'subscriber_count', 'valuation', 'target_count', 'funded_count'
  metric_value NUMERIC NOT NULL,
  metadata JSONB, -- Optional extra context
  captured_at TIMESTAMPTZ DEFAULT now()
);

ALTER TABLE metrics_snapshots ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Public read metrics_snapshots" ON metrics_snapshots FOR SELECT USING (true);
CREATE INDEX idx_metrics_entity ON metrics_snapshots(entity_type, entity_id);
CREATE INDEX idx_metrics_name ON metrics_snapshots(metric_name);
CREATE INDEX idx_metrics_captured ON metrics_snapshots(captured_at DESC);
CREATE INDEX idx_metrics_composite ON metrics_snapshots(entity_type, entity_id, metric_name, captured_at DESC);

-- =============================================
-- 8. Sync Jobs Table
-- =============================================
CREATE TABLE IF NOT EXISTS sync_jobs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  job_type TEXT NOT NULL, -- e.g., 'entity_sync', 'rss_fetch', 'youtube_sync', 'metrics_capture'
  status TEXT DEFAULT 'pending' CHECK (status IN ('pending', 'running', 'completed', 'failed', 'cancelled')),
  started_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  records_processed INTEGER DEFAULT 0,
  records_created INTEGER DEFAULT 0,
  records_updated INTEGER DEFAULT 0,
  records_failed INTEGER DEFAULT 0,
  error_message TEXT,
  metadata JSONB, -- Extra job info (source, parameters, etc.)
  created_at TIMESTAMPTZ DEFAULT now()
);

ALTER TABLE sync_jobs ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Public read sync_jobs" ON sync_jobs FOR SELECT USING (true);
CREATE INDEX idx_sync_jobs_type ON sync_jobs(job_type);
CREATE INDEX idx_sync_jobs_status ON sync_jobs(status);
CREATE INDEX idx_sync_jobs_created ON sync_jobs(created_at DESC);
CREATE INDEX idx_sync_jobs_type_latest ON sync_jobs(job_type, created_at DESC);

-- =============================================
-- 9. Data Sources Table
-- =============================================
CREATE TABLE IF NOT EXISTS data_sources (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  source_type TEXT NOT NULL CHECK (source_type IN ('rss', 'api', 'scraper', 'manual', 'youtube_rss', 'twitter_rss', 'substack_rss', 'podcast_rss')),
  url TEXT NOT NULL,
  is_active BOOLEAN DEFAULT true,
  fetch_interval_minutes INTEGER DEFAULT 120, -- Default 2 hours
  last_fetched_at TIMESTAMPTZ,
  last_successful_at TIMESTAMPTZ,
  last_error TEXT,
  error_count INTEGER DEFAULT 0,
  total_items_fetched INTEGER DEFAULT 0,
  config JSONB, -- Source-specific configuration (selectors, auth, etc.)
  associated_entity_id UUID REFERENCES entities(id) ON DELETE SET NULL,
  associated_person_id UUID REFERENCES persons(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now()
);

ALTER TABLE data_sources ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Public read data_sources" ON data_sources FOR SELECT USING (true);
CREATE INDEX idx_data_sources_type ON data_sources(source_type);
CREATE INDEX idx_data_sources_active ON data_sources(is_active);
CREATE INDEX idx_data_sources_last_fetched ON data_sources(last_fetched_at);
CREATE INDEX idx_data_sources_entity ON data_sources(associated_entity_id);
CREATE INDEX idx_data_sources_person ON data_sources(associated_person_id);

CREATE TRIGGER update_data_sources_updated_at
  BEFORE UPDATE ON data_sources
  FOR EACH ROW
  EXECUTE FUNCTION update_updated_at_column();

-- =============================================
-- Extend Existing Tables
-- =============================================

-- Add content creator fields to persons
ALTER TABLE persons ADD COLUMN IF NOT EXISTS youtube_channel_url TEXT;
ALTER TABLE persons ADD COLUMN IF NOT EXISTS youtube_channel_id TEXT;
ALTER TABLE persons ADD COLUMN IF NOT EXISTS tiktok_url TEXT;
ALTER TABLE persons ADD COLUMN IF NOT EXISTS instagram_url TEXT;
ALTER TABLE persons ADD COLUMN IF NOT EXISTS is_content_creator BOOLEAN DEFAULT false;
ALTER TABLE persons ADD COLUMN IF NOT EXISTS primary_platform TEXT CHECK (primary_platform IN ('youtube', 'twitter', 'tiktok', 'instagram', 'substack', 'podcast', NULL));
ALTER TABLE persons ADD COLUMN IF NOT EXISTS subscriber_count BIGINT DEFAULT 0;
ALTER TABLE persons ADD COLUMN IF NOT EXISTS follower_count BIGINT DEFAULT 0;

-- Add additional fields to entities
ALTER TABLE entities ADD COLUMN IF NOT EXISTS founding_year INTEGER;
ALTER TABLE entities ADD COLUMN IF NOT EXISTS employee_count INTEGER;
ALTER TABLE entities ADD COLUMN IF NOT EXISTS crunchbase_url TEXT;
ALTER TABLE entities ADD COLUMN IF NOT EXISTS wikipedia_url TEXT;

-- Indexes for new columns
CREATE INDEX IF NOT EXISTS idx_persons_is_creator ON persons(is_content_creator) WHERE is_content_creator = true;
CREATE INDEX IF NOT EXISTS idx_persons_platform ON persons(primary_platform) WHERE primary_platform IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_persons_subscribers ON persons(subscriber_count DESC) WHERE subscriber_count > 0;
