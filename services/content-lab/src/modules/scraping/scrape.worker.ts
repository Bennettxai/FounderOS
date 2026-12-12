import { Inject, Injectable, Logger } from "@nestjs/common";
import PgBoss from "pg-boss";
import { BaseWorker } from "../jobs/base.worker";
import { ApifyService } from "./apify.service";
import { SupabaseService } from "../supabase/supabase.service";
import {
  normalizeApifyResults,
  matchPostToCreator,
  extractAvatarUrls,
} from "../../shared/utils/post-normalizer";
import {
  calculateViralScore,
  calculateEngagementRate,
} from "../../shared/utils/viral-score";
import { QUEUE_NAMES, CRON_SCHEDULES, PG_BOSS_TOKEN } from "../../config/constants";
import { fosMode } from "../lab/hooks";
import type { ScrapeJobPayload } from "../../shared/types/jobs";
import type { ScrapingPlatform } from "../../shared/types/platform";

@Injectable()
export class ScrapeWorker extends BaseWorker<ScrapeJobPayload> {
  protected readonly queueName = QUEUE_NAMES.SCRAPE;
  protected readonly logger = new Logger(ScrapeWorker.name);

  constructor(
    private readonly apify: ApifyService,
    private readonly supabase: SupabaseService,
    // Fix (2026-11-23): without @Inject the subclass inherited BaseWorker's
    // parameter metadata (PG_BOSS at index 0), so Nest could not build the
    // worker and CINTEL's backend did not boot.
    @Inject(PG_BOSS_TOKEN) boss: PgBoss,
  ) {
    super(boss);
  }

  async onModuleInit(): Promise<void> {
    // W4: under FOS_MODE=1 Go starts every money run after a reservation, so
    // CINTEL's own 6-hourly scrape is not scheduled (and any old one is removed).
    if (fosMode()) await this.boss.unschedule(this.queueName).catch(() => undefined);
    else await this.boss.schedule(this.queueName, CRON_SCHEDULES.SCRAPE_SIGNALS, {});
    await super.onModuleInit();
  }

  protected async process(job: PgBoss.Job<ScrapeJobPayload>): Promise<void> {
    const { workspace_id, creator_id, platform, handle, limit = 30 } = job.data;

    this.logger.log(
      `[scrape] Processing: ${platform}/${handle} for workspace ${workspace_id}`,
    );

    const db = this.supabase.getServiceRoleClient();

    // Run Apify actor
    const rawResults = await this.apify.scrapeCreator(
      platform as ScrapingPlatform,
      [handle],
      limit,
    );

    if (rawResults.length === 0) {
      this.logger.warn(`[scrape] No results for ${platform}/${handle}`);
      return;
    }

    // Normalize to unified schema
    const normalized = normalizeApifyResults(
      platform as ScrapingPlatform,
      rawResults,
    );

    // Extract avatar URLs
    const avatarMap = extractAvatarUrls(
      platform as ScrapingPlatform,
      rawResults,
    );
    const avatarUrl = avatarMap.get(handle.toLowerCase());

    if (avatarUrl) {
      await db
        .from("creators")
        .update({ avatar_url: avatarUrl, updated_at: new Date().toISOString() })
        .eq("id", creator_id);
    }

    // Match each post to the creator
    const creatorRef = {
      id: creator_id,
      handle,
      platform,
      workspace_id,
    };

    let insertedCount = 0;
    let errorCount = 0;

    for (const post of normalized) {
      try {
        const matched = matchPostToCreator(post, [creatorRef]);
        if (!matched) continue;

        const viralScore = calculateViralScore(post);
        const engagementRate = calculateEngagementRate(post);

        const { error } = await db.from("posts").upsert(
          {
            creator_id: matched.id,
            workspace_id,
            platform,
            external_id: post.external_id,
            post_url: post.post_url,
            caption: post.caption ?? "",
            content_type: post.content_type ?? "post",
            views: post.views ?? 0,
            likes: post.likes ?? 0,
            comments: post.comments ?? 0,
            shares: post.shares ?? 0,
            saves: post.saves ?? null, // W10: absent stays null
            thumbnail_url: post.thumbnail_url,
            media_url: post.media_url,
            posted_at: post.posted_at,
            duration_seconds: post.duration_seconds,
            hashtags: post.hashtags ?? [],
            mentions: post.mentions ?? [],
            viral_score: viralScore,
            engagement_rate: engagementRate,
            scraped_at: new Date().toISOString(),
          },
          {
            onConflict: "external_id,platform",
            ignoreDuplicates: false,
          },
        );

        if (error) {
          this.logger.error(
            `[scrape] Insert failed for ${post.post_url}: ${error.message}`,
          );
          errorCount++;
        } else {
          insertedCount++;
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.logger.error(`[scrape] Error processing post: ${msg}`);
        errorCount++;
      }
    }

    this.logger.log(
      `[scrape] ${platform}/${handle}: inserted ${insertedCount}, errors ${errorCount}`,
    );
  }
}
