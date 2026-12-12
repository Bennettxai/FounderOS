/**
 * Feed Coordinator Service — Orchestrates batch feed dispatching
 *
 * Ported from: supabase/functions/feed-coordinator/index.ts
 *
 * Runs on the `feed-coordinator` pg-boss cron schedule (every 15 minutes).
 * Dispatches feeds in controlled batches with overlap prevention.
 *
 * Constants (matching edge function):
 *   BATCH_SIZE = 20 (feeds per batch)
 *   MAX_PARALLEL_BATCHES = 10 (max concurrent dispatches)
 *   STAGGER_DELAY_MS = 500 (delay between batch dispatches)
 */

import { Inject, Injectable, Logger, OnModuleInit } from "@nestjs/common";
import { SupabaseService } from "../supabase/supabase.service";
import { FeedWorker } from "./feed.worker";
import { RsshubService } from "./rsshub.service";
import PgBoss from "pg-boss";
import { PG_BOSS_TOKEN, CRON_SCHEDULES } from "../../config/constants";

const BATCH_SIZE = 20;
const MAX_PARALLEL_BATCHES = 10;
const STAGGER_DELAY_MS = 500;

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

@Injectable()
export class FeedCoordinatorService implements OnModuleInit {
  private readonly logger = new Logger(FeedCoordinatorService.name);

  constructor(
    @Inject(PG_BOSS_TOKEN) private readonly pgBoss: PgBoss,
    private readonly supabaseService: SupabaseService,
    private readonly feedWorker: FeedWorker,
    private readonly rsshubService: RsshubService,
  ) {}

  async onModuleInit() {
    if (!this.pgBoss) {
      this.logger.warn(
        "pg-boss not available — feed coordinator not started (stub mode)",
      );
      return;
    }

    await this.pgBoss.schedule(
      "feed-coordinator",
      CRON_SCHEDULES.FEED_COORDINATOR,
      {},
    );
    await this.pgBoss.work("feed-coordinator", async () => this.coordinate());

    this.logger.log(
      `Feed coordinator registered (cron: ${CRON_SCHEDULES.FEED_COORDINATOR})`,
    );
  }

  // ---------------------------------------------------------------------------
  // Main Coordination Logic
  // ---------------------------------------------------------------------------

  async coordinate(): Promise<void> {
    const supabase = this.supabaseService.getServiceRoleClient();
    const startTime = Date.now();

    // Insert pipeline run record
    const { data: pipelineRun } = await supabase
      .from("pipeline_runs")
      .insert({
        pipeline_type: "feed_coordinator",
        trigger_type: "cron",
        status: "running",
        metadata: {
          batch_size: BATCH_SIZE,
          max_parallel: MAX_PARALLEL_BATCHES,
        },
      })
      .select()
      .single();

    // Overlap prevention: check for any coordinator run started within 90 minutes
    const { data: activeRuns } = await supabase
      .from("pipeline_runs")
      .select("id, started_at")
      .eq("pipeline_type", "feed_coordinator")
      .eq("status", "running")
      .gte("started_at", new Date(Date.now() - 90 * 60_000).toISOString())
      .limit(2);

    const otherRunning = (activeRuns || []).filter(
      (r: { id: string }) => r.id !== pipelineRun?.id,
    );

    if (otherRunning.length > 0) {
      this.logger.warn("Previous coordinator run still active — skipping");
      if (pipelineRun) {
        await supabase
          .from("pipeline_runs")
          .update({
            status: "skipped",
            completed_at: new Date().toISOString(),
            metadata: { reason: "overlap_prevention" },
          })
          .eq("id", pipelineRun.id);
      }
      return;
    }

    let totalDispatched = 0;
    let batchCount = 0;

    try {
      // ----- Dispatch Path 1: Signal feeds due for scraping -----
      const signalDispatched = await this.dispatchSignalFeeds();
      totalDispatched += signalDispatched;

      // ----- Dispatch Path 2: Smart-scheduled RSS sources via RPC -----
      const rssDispatched = await this.dispatchSmartScheduledRss();
      totalDispatched += rssDispatched;

      // ----- Dispatch Path 3: Distribute-mode RSS sources -----
      const distributeDispatched = await this.dispatchDistributeRss();
      totalDispatched += distributeDispatched;

      batchCount = Math.ceil(totalDispatched / BATCH_SIZE);

      const durationMs = Date.now() - startTime;
      this.logger.log(
        `Coordination complete: dispatched=${totalDispatched}, batches=${batchCount}, duration=${durationMs}ms`,
      );

      // Update pipeline run to completed
      if (pipelineRun) {
        await supabase
          .from("pipeline_runs")
          .update({
            status: "completed",
            completed_at: new Date().toISOString(),
            items_processed: totalDispatched,
            metadata: {
              dispatched_count: totalDispatched,
              batch_count: batchCount,
              duration_ms: durationMs,
            },
          })
          .eq("id", pipelineRun.id);
      }
    } catch (error) {
      const durationMs = Date.now() - startTime;
      const errorMsg = error instanceof Error ? error.message : "Unknown error";
      this.logger.error(`Coordination failed: ${errorMsg}`);

      if (pipelineRun) {
        await supabase
          .from("pipeline_runs")
          .update({
            status: "failed",
            completed_at: new Date().toISOString(),
            metadata: {
              error: errorMsg,
              dispatched_count: totalDispatched,
              batch_count: batchCount,
              duration_ms: durationMs,
            },
          })
          .eq("id", pipelineRun.id);
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Dispatch Path 1: Signal feeds ordered by priority and staleness
  // ---------------------------------------------------------------------------

  private async dispatchSignalFeeds(): Promise<number> {
    const supabase = this.supabaseService.getServiceRoleClient();

    const { data: feeds, error: feedsError } = await supabase
      .from("signal_feeds")
      .select("id, workspace_id, priority")
      .eq("is_active", true)
      .not("feed_url", "is", null)
      .or(
        "last_scraped_at.is.null,last_scraped_at.lt." +
          new Date(Date.now() - 60 * 60 * 1000).toISOString(),
      )
      .order("priority", { ascending: false })
      .order("last_scraped_at", { ascending: true, nullsFirst: true })
      .limit(MAX_PARALLEL_BATCHES * BATCH_SIZE);

    if (feedsError) {
      this.logger.error(`Failed to query signal feeds: ${feedsError.message}`);
      return 0;
    }

    if (!feeds || feeds.length === 0) {
      this.logger.debug("No signal feeds due for refresh");
      return 0;
    }

    this.logger.log(`${feeds.length} signal feeds due for refresh`);

    // Batch feeds and dispatch with stagger
    const batches = this.chunkArray(feeds, BATCH_SIZE);
    const maxBatches = Math.min(batches.length, MAX_PARALLEL_BATCHES);

    for (let i = 0; i < maxBatches; i++) {
      const batch = batches[i];
      // Enqueue as pg-boss jobs or process directly
      if (this.pgBoss) {
        for (const feed of batch) {
          await this.pgBoss.send("feed-poll", {
            type: "signal_feed",
            feed_id: feed.id,
            workspace_id: feed.workspace_id,
          });
        }
      } else {
        // Direct processing fallback (no pg-boss)
        for (const feed of batch) {
          await this.feedWorker.processSignalFeed(feed.id);
        }
      }

      // Stagger between batches
      if (i < maxBatches - 1) {
        await delay(STAGGER_DELAY_MS);
      }
    }

    return feeds.length;
  }

  // ---------------------------------------------------------------------------
  // Dispatch Path 2: Smart-scheduled RSS sources via RPC
  // ---------------------------------------------------------------------------

  private async dispatchSmartScheduledRss(): Promise<number> {
    const supabase = this.supabaseService.getServiceRoleClient();

    let rssFeedsDue: { id: string; workspace_id?: string }[] = [];
    try {
      const { data: rssFeeds, error: rssError } = await supabase.rpc(
        "get_feeds_due_for_scrape",
      );
      if (rssError) {
        this.logger.error(
          `get_feeds_due_for_scrape RPC error: ${rssError.message}`,
        );
        return 0;
      }
      if (rssFeeds && rssFeeds.length > 0) {
        rssFeedsDue = rssFeeds.map(
          (f: { id: string; workspace_id?: string }) => ({
            id: f.id,
            workspace_id: f.workspace_id,
          }),
        );
        this.logger.log(
          `${rssFeedsDue.length} RSS sources due for scrape (smart scheduling)`,
        );
      }
    } catch (error) {
      this.logger.error(
        `get_feeds_due_for_scrape failed: ${error instanceof Error ? error.message : "Unknown"}`,
      );
      return 0;
    }

    if (rssFeedsDue.length === 0) return 0;

    // Dispatch in batches of 10
    const batches = this.chunkArray(rssFeedsDue, 10);
    for (let i = 0; i < batches.length; i++) {
      const batch = batches[i];
      if (this.pgBoss) {
        for (const source of batch) {
          await this.pgBoss.send("feed-poll", {
            type: "rss_source",
            source_id: source.id,
            workspace_id: source.workspace_id,
          });
        }
      } else {
        for (const source of batch) {
          await this.feedWorker.processRssSource(source.id);
        }
      }

      if (i < batches.length - 1) {
        await delay(STAGGER_DELAY_MS);
      }
    }

    return rssFeedsDue.length;
  }

  // ---------------------------------------------------------------------------
  // Dispatch Path 3: Distribute-mode RSS sources (round-robin distribution)
  // ---------------------------------------------------------------------------

  private async dispatchDistributeRss(): Promise<number> {
    const supabase = this.supabaseService.getServiceRoleClient();

    const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString();

    const { data: distributeSources, error: distError } = await supabase
      .from("rss_sources")
      .select("id, feed_url, workspace_id")
      .eq("feed_mode", "distribute")
      .eq("is_active", true)
      .or(`last_fetched_at.is.null,last_fetched_at.lt.${oneHourAgo}`)
      .limit(20);

    if (distError) {
      this.logger.error(
        `Failed to query distribute sources: ${distError.message}`,
      );
      return 0;
    }

    if (!distributeSources || distributeSources.length === 0) {
      return 0;
    }

    this.logger.log(
      `${distributeSources.length} distribute-mode RSS sources due for refresh`,
    );

    for (const source of distributeSources) {
      if (this.pgBoss) {
        await this.pgBoss.send("feed-poll", {
          type: "rss_source",
          source_id: source.id,
          workspace_id: source.workspace_id,
        });
      } else {
        await this.feedWorker.processRssSource(source.id);
      }
    }

    return distributeSources.length;
  }

  // ---------------------------------------------------------------------------
  // Utility
  // ---------------------------------------------------------------------------

  private chunkArray<T>(array: T[], size: number): T[][] {
    const chunks: T[][] = [];
    for (let i = 0; i < array.length; i += size) {
      chunks.push(array.slice(i, i + size));
    }
    return chunks;
  }
}
