/**
 * Analysis worker — pg-boss consumer for the 'analysis' queue.
 *
 * Ported from supabase/functions/analyze-post/index.ts.
 *
 * Behaviours:
 * - Supports queue-driven (pg-boss job) and direct invocation modes.
 * - Grates credits before processing each post.
 * - Plan tier determines analysis depth (free → BASIC, pro+ → FULL).
 * - 429 rate limit → reschedules job in 5 minutes.
 * - 402 credit exhaustion → halts batch processing.
 */
import {
  Injectable,
  Logger,
  OnModuleInit,
  OnModuleDestroy,
  Inject,
} from "@nestjs/common";
import type { SupabaseClient } from "@supabase/supabase-js";
import type PgBoss from "pg-boss";
import { SupabaseService } from "../supabase/supabase.service";
import { GeminiService } from "./gemini.service";
import { PG_BOSS_TOKEN, QUEUE_NAMES } from "../../config/constants";
import {
  consumeCredit,
  getWorkspacePlanTier,
  isFullAnalysisTier,
} from "../../shared/utils/credit-utils";
import type { PlanTier } from "../../shared/types/plan";
import {
  BASIC_SYSTEM_MSG,
  FULL_SYSTEM_MSG,
  buildBasicPrompt,
  buildFullPrompt,
} from "./prompts/analysis-prompts";
import { BASIC_TOOLS, FULL_TOOLS, TOOL_CHOICE } from "./prompts/analysis-tools";
import type { AnalysisResult } from "./prompts/types";
import { labHooks } from "../lab/hooks";
import { calculateViralScore as sharedViralScore } from "../../shared/utils/viral-score";

const QUEUE_NAME = QUEUE_NAMES.ANALYSIS; // W1: was "analysis" here and "ai-analyze" in constants

export interface AnalysisJobData {
  run_id?: string;
  post_id?: string;
  post_ids?: string[];
  workspace_id?: string;
  from_queue?: boolean;
  batch_size?: number;
}

// Plan tier cache — avoids repeated lookups within a batch
const planTierCache = new Map<string, PlanTier>();

@Injectable()
export class AnalysisWorker implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AnalysisWorker.name);
  private workerRegistered = false;

  constructor(
    private readonly supabase: SupabaseService,
    private readonly gemini: GeminiService,
    @Inject(PG_BOSS_TOKEN) private readonly boss: unknown,
  ) {}

  async onModuleInit(): Promise<void> {
    if (!this.boss) {
      this.logger.warn("pg-boss not available — analysis worker not started");
      return;
    }
    await this.registerWorker();
  }

  async onModuleDestroy(): Promise<void> {
    this.workerRegistered = false;
  }

  private async registerWorker(): Promise<void> {
    const boss = this.boss as PgBoss;
    await boss.work(
      QUEUE_NAME,
      { teamSize: 2, teamConcurrency: 1 },
      async (job: { id: string; data: AnalysisJobData }) => {
        this.logger.log(`Processing analysis job ${job.id}`);
        await this.processJob(job.data);
      },
    );
    this.workerRegistered = true;
    this.logger.log(`Analysis worker listening on '${QUEUE_NAME}' queue`);
  }

  /**
   * Direct invocation — used by HTTP endpoints and tests.
   */
  async processJob(data: AnalysisJobData): Promise<{
    analyzed: number;
    failed: number;
    results: unknown[];
  }> {
    // W2: jobs from a FounderOS run (they carry run_id) take the Lab path:
    // RLS-scoped writes, the real model id (W9), tokens to the outbox, no
    // CINTEL credits (W14).
    if (data.run_id && data.workspace_id && labHooks.analyze) {
      const ids = data.post_ids ?? (data.post_id ? [data.post_id] : []);
      const r = await labHooks.analyze(data.workspace_id, data.run_id, ids);
      return { analyzed: r.analyzed, failed: r.skipped, results: [] };
    }
    const client = this.supabase.getServiceRoleClient();
    const idsToProcess = data.post_ids ?? (data.post_id ? [data.post_id] : []);

    if (idsToProcess.length === 0) {
      return { analyzed: 0, failed: 0, results: [] };
    }

    const apiKey = await this.gemini.resolveApiKey(data.workspace_id);

    const { data: posts, error: fetchError } = await client
      .from("posts")
      .select("*")
      .in("id", idsToProcess);

    if (fetchError) {
      this.logger.error("Error fetching posts:", fetchError);
      throw fetchError;
    }

    let processed = 0;
    let failed = 0;
    const results: unknown[] = [];

    for (const post of posts ?? []) {
      try {
        const postWorkspaceId: string | null =
          post.workspace_id ?? data.workspace_id ?? null;

        if (postWorkspaceId) {
          const creditResult = await consumeCredit(
            client,
            postWorkspaceId,
            "analysis",
            1,
            `Post analysis: ${post.id as string}`,
            post.id as string,
          );

          if (!creditResult.allowed) {
            this.logger.log(
              `Credits exhausted for workspace ${postWorkspaceId}, skipping post ${post.id as string}`,
            );
            // 402 → halt batch
            const err = new Error("Credits exhausted") as Error & {
              status: number;
            };
            err.status = 402;
            throw err;
          }
        }

        const tier: PlanTier = postWorkspaceId
          ? await this.getCachedPlanTier(client, postWorkspaceId)
          : "free";

        const result = await this.analyzePost(post, apiKey, client, tier);
        if (result) {
          results.push(result);
          processed++;
        }
      } catch (err: unknown) {
        failed++;
        const httpErr = err as Error & { status?: number };
        this.logger.error(
          `Error analyzing post ${post.id as string}:`,
          httpErr,
        );

        if (httpErr.status === 429) {
          // Rate limited — bubble up so pg-boss can reschedule
          throw Object.assign(new Error("Rate limited"), { status: 429 });
        }
        if (httpErr.status === 402) {
          // Credit exhaustion — halt entire batch
          this.logger.error(
            "CRITICAL: Credit exhaustion (402). Halting batch.",
          );
          break;
        }
        // Other errors — continue to next post
      }
    }

    return { analyzed: processed, failed, results };
  }

  // ── Core analysis logic ──────────────────────────────────────────────

  private async analyzePost(
    post: Record<string, unknown>,
    apiKey: string,
    client: SupabaseClient,
    tier: PlanTier,
  ): Promise<unknown | null> {
    const useFullAnalysis = isFullAnalysisTier(tier);
    this.logger.log(
      `Analyzing post ${post.id as string} (tier: ${tier}, full: ${useFullAnalysis})`,
    );

    const caption = ((post.caption as string) || "").trim();
    const transcript = ((post.transcript as string) || "").trim();

    if (!caption && !transcript) {
      this.logger.log(
        `Skipping post ${post.id as string} — no content to analyze`,
      );
      return null;
    }

    let transcriptContent = transcript;

    if (transcript.length > 5000 && useFullAnalysis) {
      const summary = await this.gemini.summarizeTranscript(
        transcript,
        post.platform as string,
        apiKey,
      );
      transcriptContent = summary;

      await client
        .from("posts")
        .update({ transcript_summary: summary })
        .eq("id", post.id as string);
    }

    const contentParts: string[] = [];
    if (caption) contentParts.push(`CAPTION: ${caption}`);
    if (transcriptContent)
      contentParts.push(`TRANSCRIPT: ${transcriptContent}`);
    const contentToAnalyze = contentParts.join("\n\n");

    const postCtx = {
      platform: post.platform as string,
      content_type: post.content_type as string | null,
      caption,
      views: post.views as number,
      likes: post.likes as number,
      comments: post.comments as number,
      shares: post.shares as number,
      saves: post.saves as number,
      hashtags: post.hashtags as string[] | undefined,
      posted_at: post.posted_at as string | null,
    };

    const effectivePrompt = useFullAnalysis
      ? buildFullPrompt(postCtx, contentToAnalyze)
      : buildBasicPrompt(postCtx);
    const effectiveSystemMsg = useFullAnalysis
      ? FULL_SYSTEM_MSG
      : BASIC_SYSTEM_MSG;
    const effectiveTools = useFullAnalysis ? FULL_TOOLS : BASIC_TOOLS;

    const result = await this.gemini.generateWithTools(
      [{ role: "user", content: effectivePrompt }],
      effectiveTools as Parameters<typeof this.gemini.generateWithTools>[1],
      effectiveSystemMsg,
      TOOL_CHOICE as Parameters<typeof this.gemini.generateWithTools>[3],
      {},
      apiKey,
    );

    if (!result.tool_calls?.length) {
      this.logger.error(
        `No tool call in response for post ${post.id as string}`,
      );
      return null;
    }

    let analysis: AnalysisResult;
    try {
      analysis = JSON.parse(
        result.tool_calls[0].function.arguments,
      ) as AnalysisResult;
    } catch (e) {
      this.logger.error(
        `Failed to parse analysis for post ${post.id as string}:`,
        e,
      );
      return null;
    }

    const viralScore = this.calculateViralScore(post);
    const isTopPerformer = viralScore >= 75;

    await client
      .from("posts")
      .update({ viral_score: viralScore, is_top_performer: isTopPerformer })
      .eq("id", post.id as string);

    await client.from("content_analysis").upsert(
      {
        post_id: post.id as string,
        overall_sentiment: analysis.overall_sentiment,
        sentiment_score: analysis.sentiment_score,
        hook_text: analysis.hook_text,
        hook_style: analysis.hook_style,
        content_structure: analysis.content_structure,
        target_audience: analysis.target_audience,
        topics: analysis.topics,
        key_insights: analysis.key_insights,
        common_questions: analysis.common_questions ?? [],
        tool_mentions: analysis.tool_mentions ?? [],
        cta_type: analysis.cta_type,
        content_format_notes: JSON.stringify({
          notes: analysis.content_format_notes ?? null,
          content_format: analysis.primary_content_format ?? null,
          audience_persona: analysis.target_audience_persona ?? null,
          content_pillar: analysis.content_pillar ?? null,
          notable_quotes: analysis.notable_quotes ?? null,
          pain_points: analysis.pain_points ?? null,
          audience_sentiment_confidence:
            analysis.audience_sentiment_confidence ?? null,
          actionable_takeaways: analysis.actionable_takeaways ?? null,
          content_audience_fit_score:
            analysis.content_audience_fit_score ?? null,
          replicate_this: analysis.replicate_this ?? null,
        }),
        content_type_classification: analysis.content_type_classification,
        framework: analysis.framework ?? null,
        analyzed_at: new Date().toISOString(),
      },
      { onConflict: "post_id" },
    );

    this.logger.log(
      `Analyzed post ${post.id as string} — Viral Score: ${viralScore}, Type: ${analysis.content_type_classification}, Framework: ${analysis.framework?.type ?? "unknown"}`,
    );

    return {
      post_id: post.id as string,
      viral_score: viralScore,
      is_top_performer: isTopPerformer,
      content_type_classification: analysis.content_type_classification,
      framework_type: analysis.framework?.type,
      analysis,
    };
  }

  private calculateViralScore(post: Record<string, unknown>): number {
    // Delegate to the shared utility; the inline formula is the fallback if it throws.
    try {
      // The row is untyped; the shared scorer reads views/likes/comments/shares/saves/platform.
      return sharedViralScore(post as unknown as Parameters<typeof sharedViralScore>[0]);
    } catch {
      const views = (post.views as number) || 0;
      const likes = (post.likes as number) || 0;
      const comments = (post.comments as number) || 0;
      const shares = (post.shares as number) || 0;
      if (views === 0) return 0;
      const engagementRate = ((likes + comments + shares) / views) * 100;
      return Math.min(100, Math.round(engagementRate * 10));
    }
  }

  private async getCachedPlanTier(
    client: SupabaseClient,
    workspaceId: string,
  ): Promise<PlanTier> {
    const cached = planTierCache.get(workspaceId);
    if (cached) return cached;
    const tier = await getWorkspacePlanTier(client, workspaceId);
    planTierCache.set(workspaceId, tier);
    return tier;
  }
}
