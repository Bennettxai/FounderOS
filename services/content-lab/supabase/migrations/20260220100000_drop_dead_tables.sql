-- ============================================================================
-- DROP DEAD TABLES — Old "Our World" Surveillance Platform
-- ============================================================================
-- These tables are from the original surveillance intelligence platform and
-- are no longer referenced by any live application code. All frontend
-- components, hooks, and edge functions that used them have been removed.
--
-- Safe to run: CASCADE handles any remaining FK constraints or views.
-- ============================================================================

BEGIN;

-- ──────────────────────────────────────────────────────────────────────────
-- 1. Junction / Relationship tables (drop first — they reference parents)
-- ──────────────────────────────────────────────────────────────────────────

DROP TABLE IF EXISTS public.entity_entity_types CASCADE;
DROP TABLE IF EXISTS public.entity_surveilling CASCADE;
DROP TABLE IF EXISTS public.entity_providing_to CASCADE;
DROP TABLE IF EXISTS public.entity_funders CASCADE;
DROP TABLE IF EXISTS public.entity_affiliations CASCADE;
DROP TABLE IF EXISTS public.entity_market_info CASCADE;

DROP TABLE IF EXISTS public.person_entity_roles CASCADE;
DROP TABLE IF EXISTS public.person_education CASCADE;
DROP TABLE IF EXISTS public.person_career_history CASCADE;

DROP TABLE IF EXISTS public.link_entities CASCADE;
DROP TABLE IF EXISTS public.link_persons CASCADE;
DROP TABLE IF EXISTS public.link_funders CASCADE;

DROP TABLE IF EXISTS public.topic_associations CASCADE;

DROP TABLE IF EXISTS public.portfolio_investments CASCADE;
DROP TABLE IF EXISTS public.vc_partners CASCADE;
DROP TABLE IF EXISTS public.vc_syndicate CASCADE;

DROP TABLE IF EXISTS public.influencer_relationships CASCADE;

-- ──────────────────────────────────────────────────────────────────────────
-- 2. Parent / Entity tables
-- ──────────────────────────────────────────────────────────────────────────

DROP TABLE IF EXISTS public.entities CASCADE;
DROP TABLE IF EXISTS public.entity_types CASCADE;
DROP TABLE IF EXISTS public.funders CASCADE;
DROP TABLE IF EXISTS public.persons CASCADE;
DROP TABLE IF EXISTS public.vc_firms CASCADE;

DROP TABLE IF EXISTS public.countries CASCADE;
DROP TABLE IF EXISTS public.cities CASCADE;
DROP TABLE IF EXISTS public.financial_markets CASCADE;

DROP TABLE IF EXISTS public.research_papers CASCADE;
DROP TABLE IF EXISTS public.intelligence_sources CASCADE;
DROP TABLE IF EXISTS public.topics CASCADE;
DROP TABLE IF EXISTS public.documents CASCADE;
DROP TABLE IF EXISTS public.threat_assessments CASCADE;
DROP TABLE IF EXISTS public.timeline_events CASCADE;
DROP TABLE IF EXISTS public.annotations CASCADE;

-- ──────────────────────────────────────────────────────────────────────────
-- 3. Old sync/data system tables (replaced by scrape_jobs + pipeline_runs)
-- ──────────────────────────────────────────────────────────────────────────

DROP TABLE IF EXISTS public.sync_jobs CASCADE;
DROP TABLE IF EXISTS public.data_sources CASCADE;
DROP TABLE IF EXISTS public.metrics_snapshots CASCADE;
DROP TABLE IF EXISTS public.creator_content CASCADE;

-- ──────────────────────────────────────────────────────────────────────────
-- 4. Misc dead tables
-- ──────────────────────────────────────────────────────────────────────────

DROP TABLE IF EXISTS public.submissions CASCADE;
DROP TABLE IF EXISTS public.post_comments CASCADE;

COMMIT;
