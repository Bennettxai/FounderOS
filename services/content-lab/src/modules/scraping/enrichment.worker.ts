import { Inject, Injectable, Logger } from "@nestjs/common";
import PgBoss from "pg-boss";
import { BaseWorker } from "../jobs/base.worker";
import { SupabaseService } from "../supabase/supabase.service";
import { QUEUE_NAMES, CRON_SCHEDULES, PG_BOSS_TOKEN } from "../../config/constants";
import type { EnrichmentJobPayload } from "../../shared/types/jobs";
import {
  calculateViralScore,
  calculateEngagementRate,
  type EnhancedScoringParams,
} from "../../shared/utils/viral-score";

@Injectable()
export class EnrichmentWorker extends BaseWorker<EnrichmentJobPayload> {
  protected readonly queueName = QUEUE_NAMES.ENRICHMENT;
  protected readonly logger = new Logger(EnrichmentWorker.name);

  constructor(
    private readonly supabase: SupabaseService,
    // Fix (2026-11-23): without @Inject the subclass inherited BaseWorker's
    // parameter metadata (PG_BOSS at index 0), so Nest could not build the
    // worker and CINTEL's backend did not boot.
    @Inject(PG_BOSS_TOKEN) boss: PgBoss,
  ) {
    super(boss);
  }

  async onModuleInit(): Promise<void> {
    await this.boss.schedule(
      this.queueName,
      CRON_SCHEDULES.ENRICHMENT_DRAIN,
      {},
    );
    await super.onModuleInit();
  }

  protected async process(
    job: PgBoss.Job<EnrichmentJobPayload>,
  ): Promise<void> {
    const { post_id, workspace_id } = job.data;

    this.logger.log(
      `[enrichment] Processing post ${post_id} in workspace ${workspace_id}`,
    );

    const db = this.supabase.getServiceRoleClient();

    // Fetch current post data
    const { data: post, error: fetchError } = await db
      .from("posts")
      .select(
        `
        id,
        platform,
        views,
        likes,
        comments,
        shares,
        saves,
        posted_at,
        scraped_at,
        content_type
      `,
      )
      .eq("id", post_id)
      .single();

    if (fetchError || !post) {
      throw new Error(`Post ${post_id} not found: ${fetchError?.message}`);
    }

    // Fetch content_analysis for Stage 2 data (audience_sentiment, discussion_depth)
    const { data: analysis } = await db
      .from("content_analysis")
      .select("audience_sentiment, discussion_depth")
      .eq("post_id", post_id)
      .eq("analysis_stage", 2)
      .maybeSingle();

    const enhanced: EnhancedScoringParams = {
      posted_at: post.posted_at,
      scraped_at: post.scraped_at,
      content_type: post.content_type,
      audience_sentiment: analysis?.audience_sentiment,
      discussion_depth: analysis?.discussion_depth,
    };

    const metrics = {
      platform: post.platform as string,
      views: post.views as number,
      likes: post.likes as number,
      comments: post.comments as number,
      shares: post.shares as number,
      saves: post.saves as number,
    };

    const viralScore = calculateViralScore(metrics, enhanced);
    const engagementRate = calculateEngagementRate(metrics);

    // Update the post with recalculated scores
    const { error: updateError } = await db
      .from("posts")
      .update({
        viral_score: viralScore,
        engagement_rate: engagementRate,
        updated_at: new Date().toISOString(),
      })
      .eq("id", post_id);

    if (updateError) {
      throw new Error(
        `Failed to update post ${post_id}: ${updateError.message}`,
      );
    }

    this.logger.log(
      `[enrichment] Post ${post_id}: viral_score=${viralScore}, engagement_rate=${engagementRate}`,
    );
  }
}
