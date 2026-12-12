-- Sprint 07 ECHO: Unschedule all pg_cron jobs that called edge functions.
-- The NestJS backend (pg-boss workers) owns all scheduling from Sprint 07 forward.
-- Jobs are unscheduled rather than deleted so pg_cron history is preserved.
--
-- Jobs unscheduled:
--   daily-entity-sync        → sync-all-data (no backend equivalent, retired)
--   rss-feed-fetch           → feed-coordinator (backend: FeedCoordinatorService)
--   youtube-rss-fetch        → fetch-youtube-rss (backend: TranscriptWorker)
--   sync-data-sources        → sync-data-sources (retired)
--   apify-scrape             → scrape-trigger (backend: ScrapeWorker)
--   drain-analysis-queue     → analyze-post (backend: AnalysisWorker)
--   daily-intelligence-report → intelligence-report (backend: DailyReportWorker)
--   daily-rich-report        → daily-report (backend: DailyReportWorker)
--   cleanup-stale-pipelines  → inline SQL (backend workers own cleanup)
--   calculate-signal-scores  → calculate-signal-scores (backend: ScoringWorker)
--   drain-transcript-queue   → fetch-transcript (backend: TranscriptWorker)
--   cleanup-transcript-queue → inline SQL (backend workers own cleanup)
--   daily-content-drop       → generate-content-drop (backend: ContentDropWorker)
--   drain-enrichment-queue   → enrich-post (backend: EnrichmentWorker)
--   cleanup-enrichment-queue → inline SQL (backend workers own cleanup)
--   archive-old-posts        → archive-old-posts (backend: ArchiveWorker)

-- From 20260207130007_cron_jobs.sql
DO $$ BEGIN
  PERFORM cron.unschedule('daily-entity-sync');
EXCEPTION WHEN OTHERS THEN NULL;
END $$;

DO $$ BEGIN
  PERFORM cron.unschedule('rss-feed-fetch');
EXCEPTION WHEN OTHERS THEN NULL;
END $$;

-- From 20260207130009_youtube_cron.sql
DO $$ BEGIN
  PERFORM cron.unschedule('youtube-rss-fetch');
EXCEPTION WHEN OTHERS THEN NULL;
END $$;

DO $$ BEGIN
  PERFORM cron.unschedule('sync-data-sources');
EXCEPTION WHEN OTHERS THEN NULL;
END $$;

-- From 20260210170011_automated_pipeline.sql
DO $$ BEGIN
  PERFORM cron.unschedule('apify-scrape');
EXCEPTION WHEN OTHERS THEN NULL;
END $$;

DO $$ BEGIN
  PERFORM cron.unschedule('drain-analysis-queue');
EXCEPTION WHEN OTHERS THEN NULL;
END $$;

DO $$ BEGIN
  PERFORM cron.unschedule('daily-intelligence-report');
EXCEPTION WHEN OTHERS THEN NULL;
END $$;

DO $$ BEGIN
  PERFORM cron.unschedule('daily-rich-report');
EXCEPTION WHEN OTHERS THEN NULL;
END $$;

-- cleanup-stale-pipelines runs inline SQL (no edge function), but backend workers
-- own all cleanup logic now. Unschedule to avoid duplicate work.
DO $$ BEGIN
  PERFORM cron.unschedule('cleanup-stale-pipelines');
EXCEPTION WHEN OTHERS THEN NULL;
END $$;

-- From 20260211000100_content_intelligence.sql
DO $$ BEGIN
  PERFORM cron.unschedule('calculate-signal-scores');
EXCEPTION WHEN OTHERS THEN NULL;
END $$;

-- From 20260211000200_pipeline_extensions.sql
DO $$ BEGIN
  PERFORM cron.unschedule('drain-transcript-queue');
EXCEPTION WHEN OTHERS THEN NULL;
END $$;

-- cleanup-transcript-queue runs inline SQL (no edge function), but backend workers
-- own all cleanup logic now. Unschedule to avoid duplicate work.
DO $$ BEGIN
  PERFORM cron.unschedule('cleanup-transcript-queue');
EXCEPTION WHEN OTHERS THEN NULL;
END $$;

-- From 20260211000200 (rescheduled in 20260220000001_fix_cron_and_rls.sql)
DO $$ BEGIN
  PERFORM cron.unschedule('daily-content-drop');
EXCEPTION WHEN OTHERS THEN NULL;
END $$;

-- From 20260220200001_enrichment_queue.sql
DO $$ BEGIN
  PERFORM cron.unschedule('drain-enrichment-queue');
EXCEPTION WHEN OTHERS THEN NULL;
END $$;

-- cleanup-enrichment-queue runs inline SQL (no edge function), but backend workers
-- own all cleanup logic now. Unschedule to avoid duplicate work.
DO $$ BEGIN
  PERFORM cron.unschedule('cleanup-enrichment-queue');
EXCEPTION WHEN OTHERS THEN NULL;
END $$;

-- From 20260216040004_update_cron_jobs.sql
DO $$ BEGIN
  PERFORM cron.unschedule('archive-old-posts');
EXCEPTION WHEN OTHERS THEN NULL;
END $$;
