-- Intelligence Platform Schema Extension
-- Adds research papers, intelligence sources, topics, documents,
-- threat assessments, timeline events, and annotations

-- ============================================================
-- 1. research_papers
-- ============================================================
CREATE TABLE IF NOT EXISTS research_papers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  title TEXT NOT NULL,
  abstract TEXT,
  authors TEXT[] DEFAULT '{}',
  doi TEXT,
  journal TEXT,
  publication_date DATE,
  source TEXT,
  source_url TEXT,
  pdf_url TEXT,
  citation_count INT DEFAULT 0,
  tags TEXT[] DEFAULT '{}',
  mentioned_entity_ids UUID[] DEFAULT '{}',
  mentioned_person_ids UUID[] DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE research_papers ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Allow public read access" ON research_papers FOR SELECT USING (true);

CREATE INDEX idx_research_papers_doi ON research_papers (doi) WHERE doi IS NOT NULL;
CREATE INDEX idx_research_papers_publication_date ON research_papers (publication_date);
CREATE INDEX idx_research_papers_tags ON research_papers USING GIN (tags);
CREATE INDEX idx_research_papers_mentioned_entities ON research_papers USING GIN (mentioned_entity_ids);
CREATE INDEX idx_research_papers_mentioned_persons ON research_papers USING GIN (mentioned_person_ids);

-- ============================================================
-- 2. intelligence_sources
-- ============================================================
CREATE TABLE IF NOT EXISTS intelligence_sources (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  source_type TEXT NOT NULL CHECK (source_type IN ('osint', 'academic', 'government', 'media', 'leak', 'ngo', 'think_tank')),
  description TEXT,
  website_url TEXT,
  credibility_score INT CHECK (credibility_score BETWEEN 1 AND 10),
  coverage_areas TEXT[] DEFAULT '{}',
  is_active BOOLEAN DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE intelligence_sources ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Allow public read access" ON intelligence_sources FOR SELECT USING (true);

CREATE INDEX idx_intelligence_sources_slug ON intelligence_sources (slug);
CREATE INDEX idx_intelligence_sources_type ON intelligence_sources (source_type);
CREATE INDEX idx_intelligence_sources_coverage ON intelligence_sources USING GIN (coverage_areas);

-- ============================================================
-- 3. topics (hierarchical taxonomy)
-- ============================================================
CREATE TABLE IF NOT EXISTS topics (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  description TEXT,
  parent_id UUID REFERENCES topics(id) ON DELETE SET NULL,
  level INT NOT NULL DEFAULT 0,
  sort_order INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE topics ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Allow public read access" ON topics FOR SELECT USING (true);

CREATE INDEX idx_topics_slug ON topics (slug);
CREATE INDEX idx_topics_parent ON topics (parent_id);
CREATE INDEX idx_topics_level ON topics (level);

-- ============================================================
-- 4. topic_associations (polymorphic linking)
-- ============================================================
CREATE TABLE IF NOT EXISTS topic_associations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  topic_id UUID NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
  associable_type TEXT NOT NULL CHECK (associable_type IN ('entity', 'person', 'funder', 'vc_firm', 'paper', 'document', 'threat', 'event')),
  associable_id UUID NOT NULL,
  relevance_score NUMERIC(3,2) CHECK (relevance_score BETWEEN 0 AND 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE topic_associations ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Allow public read access" ON topic_associations FOR SELECT USING (true);

CREATE INDEX idx_topic_assoc_topic ON topic_associations (topic_id);
CREATE INDEX idx_topic_assoc_type_id ON topic_associations (associable_type, associable_id);

-- ============================================================
-- 5. documents
-- ============================================================
CREATE TABLE IF NOT EXISTS documents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  title TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  document_type TEXT NOT NULL CHECK (document_type IN ('report', 'patent', 'filing', 'whitepaper', 'legal', 'policy', 'technical', 'other')),
  url TEXT,
  content_summary TEXT,
  classification_level TEXT DEFAULT 'unclassified' CHECK (classification_level IN ('unclassified', 'internal', 'confidential', 'restricted')),
  source_id UUID REFERENCES intelligence_sources(id) ON DELETE SET NULL,
  published_date DATE,
  authors TEXT[] DEFAULT '{}',
  mentioned_entity_ids UUID[] DEFAULT '{}',
  mentioned_person_ids UUID[] DEFAULT '{}',
  tags TEXT[] DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE documents ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Allow public read access" ON documents FOR SELECT USING (true);

CREATE INDEX idx_documents_slug ON documents (slug);
CREATE INDEX idx_documents_type ON documents (document_type);
CREATE INDEX idx_documents_source ON documents (source_id);
CREATE INDEX idx_documents_published ON documents (published_date);
CREATE INDEX idx_documents_tags ON documents USING GIN (tags);
CREATE INDEX idx_documents_mentioned_entities ON documents USING GIN (mentioned_entity_ids);

-- ============================================================
-- 6. threat_assessments
-- ============================================================
CREATE TABLE IF NOT EXISTS threat_assessments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  title TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  description TEXT,
  severity TEXT NOT NULL CHECK (severity IN ('critical', 'high', 'medium', 'low')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'monitoring', 'mitigated', 'resolved')),
  threat_type TEXT,
  affected_entity_ids UUID[] DEFAULT '{}',
  affected_country_ids UUID[] DEFAULT '{}',
  evidence_urls TEXT[] DEFAULT '{}',
  first_observed DATE,
  last_updated DATE,
  source_id UUID REFERENCES intelligence_sources(id) ON DELETE SET NULL,
  tags TEXT[] DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE threat_assessments ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Allow public read access" ON threat_assessments FOR SELECT USING (true);

CREATE INDEX idx_threats_slug ON threat_assessments (slug);
CREATE INDEX idx_threats_severity ON threat_assessments (severity);
CREATE INDEX idx_threats_status ON threat_assessments (status);
CREATE INDEX idx_threats_affected_entities ON threat_assessments USING GIN (affected_entity_ids);
CREATE INDEX idx_threats_affected_countries ON threat_assessments USING GIN (affected_country_ids);
CREATE INDEX idx_threats_tags ON threat_assessments USING GIN (tags);

-- ============================================================
-- 7. timeline_events
-- ============================================================
CREATE TABLE IF NOT EXISTS timeline_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  title TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  description TEXT,
  event_date DATE NOT NULL,
  event_end_date DATE,
  event_type TEXT NOT NULL CHECK (event_type IN ('acquisition', 'funding', 'breach', 'litigation', 'regulation', 'partnership', 'product_launch', 'incident', 'policy', 'other')),
  involved_entity_ids UUID[] DEFAULT '{}',
  involved_person_ids UUID[] DEFAULT '{}',
  involved_country_ids UUID[] DEFAULT '{}',
  source_urls TEXT[] DEFAULT '{}',
  impact_level TEXT CHECK (impact_level IN ('major', 'moderate', 'minor')),
  tags TEXT[] DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE timeline_events ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Allow public read access" ON timeline_events FOR SELECT USING (true);

CREATE INDEX idx_timeline_slug ON timeline_events (slug);
CREATE INDEX idx_timeline_date ON timeline_events (event_date);
CREATE INDEX idx_timeline_type ON timeline_events (event_type);
CREATE INDEX idx_timeline_entities ON timeline_events USING GIN (involved_entity_ids);
CREATE INDEX idx_timeline_persons ON timeline_events USING GIN (involved_person_ids);
CREATE INDEX idx_timeline_tags ON timeline_events USING GIN (tags);

-- ============================================================
-- 8. annotations
-- ============================================================
CREATE TABLE IF NOT EXISTS annotations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  annotatable_type TEXT NOT NULL CHECK (annotatable_type IN ('entity', 'person', 'funder', 'vc_firm', 'paper', 'document', 'threat', 'event', 'source')),
  annotatable_id UUID NOT NULL,
  content TEXT NOT NULL,
  annotation_type TEXT NOT NULL DEFAULT 'note' CHECK (annotation_type IN ('note', 'flag', 'analysis', 'question', 'link')),
  author TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE annotations ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Allow public read access" ON annotations FOR SELECT USING (true);

CREATE INDEX idx_annotations_target ON annotations (annotatable_type, annotatable_id);
CREATE INDEX idx_annotations_type ON annotations (annotation_type);

-- ============================================================
-- Updated_at triggers for all new tables
-- ============================================================
CREATE OR REPLACE FUNCTION update_updated_at_column()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ language 'plpgsql';

CREATE TRIGGER update_research_papers_updated_at BEFORE UPDATE ON research_papers FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
CREATE TRIGGER update_intelligence_sources_updated_at BEFORE UPDATE ON intelligence_sources FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
CREATE TRIGGER update_topics_updated_at BEFORE UPDATE ON topics FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
CREATE TRIGGER update_documents_updated_at BEFORE UPDATE ON documents FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
CREATE TRIGGER update_threat_assessments_updated_at BEFORE UPDATE ON threat_assessments FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
CREATE TRIGGER update_timeline_events_updated_at BEFORE UPDATE ON timeline_events FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
CREATE TRIGGER update_annotations_updated_at BEFORE UPDATE ON annotations FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
