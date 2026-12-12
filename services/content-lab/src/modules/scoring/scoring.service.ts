import { Injectable, Logger } from "@nestjs/common";
import { SupabaseService } from "../supabase/supabase.service";
import {
  calculateViralScore,
  calculateEngagementRate,
  type EnhancedScoringParams,
} from "../../shared/utils/viral-score";
import { detectTrends } from "../../shared/utils/trend-detection";
import type { TrendSignal } from "../../shared/utils/trend-detection";

export interface ScoreResult {
  post_id: string;
  viral_score: number;
  engagement_rate: number;
}

export interface TrendResult {
  workspace_id: string;
  trends: TrendSignal[];
  computed_at: string;
}

@Injectable()
export class ScoringService {
  private readonly logger = new Logger(ScoringService.name);

  constructor(private readonly supabase: SupabaseService) {}

  /**
   * Recalculate the viral score for a single post.
   */
  async recalculatePostScore(postId: string): Promise<ScoreResult> {
    const db = this.supabase.getServiceRoleClient();

    const { data: post, error } = await db
      .from("posts")
      .select(
        "id, platform, views, likes, comments, shares, saves, posted_at, scraped_at, content_type",
      )
      .eq("id", postId)
      .single();

    if (error || !post) {
      throw new Error(`Post ${postId} not found: ${error?.message}`);
    }

    // Fetch Stage 2 analysis data for enhanced scoring
    const { data: analysis } = await db
      .from("content_analysis")
      .select("audience_sentiment, discussion_depth")
      .eq("post_id", postId)
      .eq("analysis_stage", 2)
      .maybeSingle();

    const enhanced: EnhancedScoringParams = {
      posted_at: post.posted_at as string | null,
      scraped_at: post.scraped_at as string | null,
      content_type: post.content_type as string | null,
      audience_sentiment: (analysis as Record<string, unknown> | null)
        ?.audience_sentiment as number | null,
      discussion_depth: (analysis as Record<string, unknown> | null)
        ?.discussion_depth as number | null,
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

    await db
      .from("posts")
      .update({
        viral_score: viralScore,
        engagement_rate: engagementRate,
        updated_at: new Date().toISOString(),
      })
      .eq("id", postId);

    return {
      post_id: postId,
      viral_score: viralScore,
      engagement_rate: engagementRate,
    };
  }

  /**
   * Recalculate scores for all posts in a workspace.
   * Processes in batches to avoid memory issues.
   */
  async recalculateWorkspaceScores(workspaceId: string): Promise<number> {
    const db = this.supabase.getServiceRoleClient();
    const BATCH_SIZE = 100;
    let offset = 0;
    let processed = 0;

    while (true) {
      const { data: posts, error } = await db
        .from("posts")
        .select("id")
        .eq("workspace_id", workspaceId)
        .range(offset, offset + BATCH_SIZE - 1);

      if (error) {
        this.logger.error(`[scoring] Batch fetch error: ${error.message}`);
        break;
      }

      if (!posts || posts.length === 0) break;

      for (const post of posts) {
        try {
          await this.recalculatePostScore(post.id as string);
          processed++;
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          this.logger.error(`[scoring] Failed post ${post.id}: ${msg}`);
        }
      }

      offset += BATCH_SIZE;
      if (posts.length < BATCH_SIZE) break;
    }

    this.logger.log(
      `[scoring] Processed ${processed} posts for workspace ${workspaceId}`,
    );
    return processed;
  }

  /**
   * Detect trending topics for a workspace.
   */
  async detectWorkspaceTrends(
    workspaceId: string,
    lookbackDays: number = 7,
  ): Promise<TrendResult> {
    const db = this.supabase.getServiceRoleClient();

    const cutoff = new Date(
      Date.now() - lookbackDays * 24 * 60 * 60 * 1000,
    ).toISOString();

    const { data: posts, error } = await db
      .from("posts")
      .select(
        `
        id,
        platform,
        posted_at,
        created_at,
        content_analysis!inner(topics, analysis_stage)
      `,
      )
      .eq("workspace_id", workspaceId)
      .gte("posted_at", cutoff)
      .eq("content_analysis.analysis_stage", 1);

    if (error) {
      throw new Error(
        `Failed to fetch posts for trend detection: ${error.message}`,
      );
    }

    // Map posts to format expected by detectTrends
    const postsWithTopics = (posts ?? []).map((p) => {
      const analysis = Array.isArray(p.content_analysis)
        ? p.content_analysis[0]
        : p.content_analysis;
      return {
        id: p.id as string,
        platform: p.platform as string,
        posted_at: (p.posted_at as string) || (p.created_at as string),
        created_at: p.created_at as string,
        topics:
          ((analysis as Record<string, unknown> | null)?.topics as string[]) ||
          [],
      };
    });

    const trends = detectTrends(postsWithTopics, lookbackDays);

    return {
      workspace_id: workspaceId,
      trends,
      computed_at: new Date().toISOString(),
    };
  }
}
