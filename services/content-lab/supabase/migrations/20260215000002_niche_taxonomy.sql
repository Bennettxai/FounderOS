-- ============================================
-- NICHE TAXONOMY - Add type + country columns
-- ============================================
-- Adds niche_type (region/industry/niche) and country_id
-- to support Country > Industry > Niche hierarchy

BEGIN;

-- Add niche_type column with constraint
ALTER TABLE niches
  ADD COLUMN IF NOT EXISTS niche_type TEXT DEFAULT 'niche'
    CHECK (niche_type IN ('region', 'industry', 'niche'));

-- Add country reference for region-type niches
ALTER TABLE niches
  ADD COLUMN IF NOT EXISTS country_id UUID REFERENCES countries(id) ON DELETE SET NULL;

-- Indexes for efficient filtering
CREATE INDEX IF NOT EXISTS idx_niches_niche_type ON niches (niche_type);
CREATE INDEX IF NOT EXISTS idx_niches_country_id ON niches (country_id);
CREATE INDEX IF NOT EXISTS idx_niches_parent_id ON niches (parent_id);

COMMIT;
