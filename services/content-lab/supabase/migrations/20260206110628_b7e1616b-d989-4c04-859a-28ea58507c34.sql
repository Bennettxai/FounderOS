-- =========================================
-- SURVEILLANCE WATCH DATABASE SCHEMA
-- Matching the Surveillance Watch API structure
-- =========================================

-- 1. Countries table
CREATE TABLE public.countries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  alpha2 TEXT NOT NULL UNIQUE,
  latitude DECIMAL(10, 6) NOT NULL,
  longitude DECIMAL(10, 6) NOT NULL,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL,
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL
);

-- 2. Cities table
CREATE TABLE public.cities (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  country_id UUID REFERENCES public.countries(id) ON DELETE CASCADE,
  latitude DECIMAL(10, 6) NOT NULL,
  longitude DECIMAL(10, 6) NOT NULL,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL,
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL
);

-- 3. Entity types table
CREATE TABLE public.entity_types (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL UNIQUE,
  slug TEXT NOT NULL UNIQUE,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL,
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL
);

-- 4. Financial markets table
CREATE TABLE public.financial_markets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  abbreviation TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL,
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL
);

-- 5. Funders table
CREATE TABLE public.funders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  path TEXT GENERATED ALWAYS AS ('/funders/' || slug) STORED,
  description JSONB,
  headquarters_id UUID REFERENCES public.countries(id),
  headquarters_city_id UUID REFERENCES public.cities(id),
  override_updated_at TIMESTAMP WITH TIME ZONE,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL,
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL
);

-- 6. Entities table (surveillance entities)
CREATE TABLE public.entities (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  path TEXT GENERATED ALWAYS AS ('/entities/' || slug) STORED,
  description JSONB,
  headquarters_id UUID REFERENCES public.countries(id),
  headquarters_city_id UUID REFERENCES public.cities(id),
  has_direct_targets BOOLEAN DEFAULT false,
  also_known_as TEXT,
  affiliations TEXT,
  subsidiaries TEXT,
  funding_type TEXT CHECK (funding_type IN ('private', 'public')),
  sources JSONB DEFAULT '[]'::jsonb,
  other_data JSONB DEFAULT '[]'::jsonb,
  domains JSONB DEFAULT '[]'::jsonb,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL,
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL
);

-- 7. Junction tables for many-to-many relationships

-- Entity types mapping
CREATE TABLE public.entity_entity_types (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  entity_id UUID NOT NULL REFERENCES public.entities(id) ON DELETE CASCADE,
  entity_type_id UUID NOT NULL REFERENCES public.entity_types(id) ON DELETE CASCADE,
  UNIQUE(entity_id, entity_type_id)
);

-- Surveilling countries (entities targeting countries)
CREATE TABLE public.entity_surveilling (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  entity_id UUID NOT NULL REFERENCES public.entities(id) ON DELETE CASCADE,
  country_id UUID NOT NULL REFERENCES public.countries(id) ON DELETE CASCADE,
  UNIQUE(entity_id, country_id)
);

-- Providing to countries (entities providing tech to countries)
CREATE TABLE public.entity_providing_to (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  entity_id UUID NOT NULL REFERENCES public.entities(id) ON DELETE CASCADE,
  country_id UUID NOT NULL REFERENCES public.countries(id) ON DELETE CASCADE,
  UNIQUE(entity_id, country_id)
);

-- Entity funders mapping
CREATE TABLE public.entity_funders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  entity_id UUID NOT NULL REFERENCES public.entities(id) ON DELETE CASCADE,
  funder_id UUID NOT NULL REFERENCES public.funders(id) ON DELETE CASCADE,
  UNIQUE(entity_id, funder_id)
);

-- Entity affiliations list
CREATE TABLE public.entity_affiliations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  entity_id UUID NOT NULL REFERENCES public.entities(id) ON DELETE CASCADE,
  affiliated_entity_id UUID REFERENCES public.entities(id) ON DELETE SET NULL,
  label TEXT,
  UNIQUE(entity_id, affiliated_entity_id)
);

-- Entity market info
CREATE TABLE public.entity_market_info (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  entity_id UUID NOT NULL REFERENCES public.entities(id) ON DELETE CASCADE,
  market_id UUID NOT NULL REFERENCES public.financial_markets(id) ON DELETE CASCADE,
  ticker TEXT NOT NULL,
  isin TEXT NOT NULL,
  UNIQUE(entity_id, market_id)
);

-- 8. Enable RLS on all tables (public read access)
ALTER TABLE public.countries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cities ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.entity_types ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.financial_markets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.funders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.entities ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.entity_entity_types ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.entity_surveilling ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.entity_providing_to ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.entity_funders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.entity_affiliations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.entity_market_info ENABLE ROW LEVEL SECURITY;

-- 9. Public read policies (data is publicly viewable like the original API)
CREATE POLICY "Public read access" ON public.countries FOR SELECT USING (true);
CREATE POLICY "Public read access" ON public.cities FOR SELECT USING (true);
CREATE POLICY "Public read access" ON public.entity_types FOR SELECT USING (true);
CREATE POLICY "Public read access" ON public.financial_markets FOR SELECT USING (true);
CREATE POLICY "Public read access" ON public.funders FOR SELECT USING (true);
CREATE POLICY "Public read access" ON public.entities FOR SELECT USING (true);
CREATE POLICY "Public read access" ON public.entity_entity_types FOR SELECT USING (true);
CREATE POLICY "Public read access" ON public.entity_surveilling FOR SELECT USING (true);
CREATE POLICY "Public read access" ON public.entity_providing_to FOR SELECT USING (true);
CREATE POLICY "Public read access" ON public.entity_funders FOR SELECT USING (true);
CREATE POLICY "Public read access" ON public.entity_affiliations FOR SELECT USING (true);
CREATE POLICY "Public read access" ON public.entity_market_info FOR SELECT USING (true);

-- 10. Updated_at trigger function
CREATE OR REPLACE FUNCTION public.update_updated_at_column()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- 11. Apply updated_at triggers
CREATE TRIGGER update_countries_updated_at BEFORE UPDATE ON public.countries FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
CREATE TRIGGER update_cities_updated_at BEFORE UPDATE ON public.cities FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
CREATE TRIGGER update_entity_types_updated_at BEFORE UPDATE ON public.entity_types FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
CREATE TRIGGER update_financial_markets_updated_at BEFORE UPDATE ON public.financial_markets FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
CREATE TRIGGER update_funders_updated_at BEFORE UPDATE ON public.funders FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
CREATE TRIGGER update_entities_updated_at BEFORE UPDATE ON public.entities FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- 12. Create indexes for performance
CREATE INDEX idx_entities_slug ON public.entities(slug);
CREATE INDEX idx_funders_slug ON public.funders(slug);
CREATE INDEX idx_countries_slug ON public.countries(slug);
CREATE INDEX idx_entity_types_slug ON public.entity_types(slug);
CREATE INDEX idx_cities_country ON public.cities(country_id);
CREATE INDEX idx_entity_surveilling_entity ON public.entity_surveilling(entity_id);
CREATE INDEX idx_entity_surveilling_country ON public.entity_surveilling(country_id);