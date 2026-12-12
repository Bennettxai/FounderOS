-- Create enum for person roles
CREATE TYPE public.person_role AS ENUM (
  'ceo', 
  'founder', 
  'co-founder',
  'chairman',
  'board_member', 
  'investor',
  'advisor',
  'cto',
  'coo',
  'cfo',
  'president',
  'director',
  'influencer',
  'researcher',
  'spokesperson'
);

-- Create persons table (the people - CEOs, founders, influencers, etc.)
CREATE TABLE public.persons (
  id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  photo_url TEXT,
  bio TEXT,
  nationality TEXT,
  birth_year INTEGER,
  net_worth TEXT, -- Store as text to allow ranges like "$50-100B"
  twitter_url TEXT,
  linkedin_url TEXT,
  wikipedia_url TEXT,
  website_url TEXT,
  controversies JSONB DEFAULT '[]'::jsonb, -- Array of controversy descriptions
  other_data JSONB DEFAULT '{}'::jsonb, -- Flexible field for extra data
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
  updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now()
);

-- Create person_entity_roles table (links persons to entities with their role)
CREATE TABLE public.person_entity_roles (
  id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  person_id UUID NOT NULL REFERENCES public.persons(id) ON DELETE CASCADE,
  entity_id UUID NOT NULL REFERENCES public.entities(id) ON DELETE CASCADE,
  role person_role NOT NULL,
  title TEXT, -- Custom title like "CEO & Founder"
  start_date DATE,
  end_date DATE, -- NULL means current
  is_current BOOLEAN DEFAULT true,
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
  UNIQUE(person_id, entity_id, role)
);

-- Create person_education table
CREATE TABLE public.person_education (
  id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  person_id UUID NOT NULL REFERENCES public.persons(id) ON DELETE CASCADE,
  institution TEXT NOT NULL,
  degree TEXT,
  field_of_study TEXT,
  start_year INTEGER,
  end_year INTEGER,
  notes TEXT,
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now()
);

-- Create person_career_history table (for positions at companies not in our entities table)
CREATE TABLE public.person_career_history (
  id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  person_id UUID NOT NULL REFERENCES public.persons(id) ON DELETE CASCADE,
  company_name TEXT NOT NULL,
  role TEXT NOT NULL,
  start_date DATE,
  end_date DATE,
  description TEXT,
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now()
);

-- Create links/articles table for news feed
CREATE TABLE public.links (
  id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  url TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  description TEXT,
  source_name TEXT, -- e.g., "TechCrunch", "Reuters"
  source_url TEXT, -- Base URL of the source
  image_url TEXT,
  published_at TIMESTAMP WITH TIME ZONE,
  is_from_rss BOOLEAN DEFAULT false,
  tags JSONB DEFAULT '[]'::jsonb,
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
  updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now()
);

-- Link table: links to entities
CREATE TABLE public.link_entities (
  id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  link_id UUID NOT NULL REFERENCES public.links(id) ON DELETE CASCADE,
  entity_id UUID NOT NULL REFERENCES public.entities(id) ON DELETE CASCADE,
  UNIQUE(link_id, entity_id)
);

-- Link table: links to persons
CREATE TABLE public.link_persons (
  id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  link_id UUID NOT NULL REFERENCES public.links(id) ON DELETE CASCADE,
  person_id UUID NOT NULL REFERENCES public.persons(id) ON DELETE CASCADE,
  UNIQUE(link_id, person_id)
);

-- Link table: links to funders
CREATE TABLE public.link_funders (
  id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  link_id UUID NOT NULL REFERENCES public.links(id) ON DELETE CASCADE,
  funder_id UUID NOT NULL REFERENCES public.funders(id) ON DELETE CASCADE,
  UNIQUE(link_id, funder_id)
);

-- RSS sources table for automatic fetching
CREATE TABLE public.rss_sources (
  id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  name TEXT NOT NULL,
  feed_url TEXT NOT NULL UNIQUE,
  website_url TEXT,
  is_active BOOLEAN DEFAULT true,
  last_fetched_at TIMESTAMP WITH TIME ZONE,
  fetch_frequency_minutes INTEGER DEFAULT 60,
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
  updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now()
);

-- Enable RLS on all new tables
ALTER TABLE public.persons ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.person_entity_roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.person_education ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.person_career_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.links ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.link_entities ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.link_persons ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.link_funders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rss_sources ENABLE ROW LEVEL SECURITY;

-- Create public read policies for all tables
CREATE POLICY "Public read access" ON public.persons FOR SELECT USING (true);
CREATE POLICY "Public read access" ON public.person_entity_roles FOR SELECT USING (true);
CREATE POLICY "Public read access" ON public.person_education FOR SELECT USING (true);
CREATE POLICY "Public read access" ON public.person_career_history FOR SELECT USING (true);
CREATE POLICY "Public read access" ON public.links FOR SELECT USING (true);
CREATE POLICY "Public read access" ON public.link_entities FOR SELECT USING (true);
CREATE POLICY "Public read access" ON public.link_persons FOR SELECT USING (true);
CREATE POLICY "Public read access" ON public.link_funders FOR SELECT USING (true);
CREATE POLICY "Public read access" ON public.rss_sources FOR SELECT USING (true);

-- Create indexes for performance
CREATE INDEX idx_persons_slug ON public.persons(slug);
CREATE INDEX idx_person_entity_roles_person ON public.person_entity_roles(person_id);
CREATE INDEX idx_person_entity_roles_entity ON public.person_entity_roles(entity_id);
CREATE INDEX idx_person_entity_roles_current ON public.person_entity_roles(is_current) WHERE is_current = true;
CREATE INDEX idx_links_published ON public.links(published_at DESC);
CREATE INDEX idx_links_source ON public.links(source_name);

-- Add updated_at triggers
CREATE TRIGGER update_persons_updated_at BEFORE UPDATE ON public.persons
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

CREATE TRIGGER update_links_updated_at BEFORE UPDATE ON public.links
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

CREATE TRIGGER update_rss_sources_updated_at BEFORE UPDATE ON public.rss_sources
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();