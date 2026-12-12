/**
 * Daily report worker — pg-boss cron + single-workspace mode.
 *
 * Ported from supabase/functions/daily-report/index.ts.
 *
 * Behaviours:
 * - Cron mode (no workspace_id): iterates all active workspaces.
 * - Single mode (workspace_id provided): runs report for that workspace.
 * - Credit gating per workspace (1 report credit).
 * - AI summary: executive summary, opportunities, trend narrative, 3 actions.
 * - Integrates detectTrends() and formatTrendsForReport() from shared util.
 */
import {
  Injectable,
  Logger,
  OnModuleInit,
  OnModuleDestroy,
  Inject,
} from "@nestjs/common";
import type PgBoss from "pg-boss";
import { SupabaseService } from "../supabase/supabase.service";
import { GeminiService } from "./gemini.service";
import { PG_BOSS_TOKEN, QUEUE_NAMES, CRON_SCHEDULES } from "../../config/constants";
import { consumeCredit } from "../../shared/utils/credit-utils";
import { fosMode, labHooks } from "../lab/hooks";
import {
  detectTrends,
  formatTrendsForReport,
  type TrendSignal,
} from "../../shared/utils/trend-detection";

// W1, W4: the queue name comes from QUEUE_NAMES; the brief runs at 06:00 in
// LAB_TZ (default UTC) and is free (FOS_MODE never makes it a money job).
const QUEUE_NAME = QUEUE_NAMES.DAILY_REPORT;
const CRON_SCHEDULE = CRON_SCHEDULES.DAILY_REPORT;

export interface DailyReportJobData {
  workspace_id?: string;
  report_date?: string;
  hours_back?: number;
  generate_images?: boolean;
}

interface TopPost {
  id: string;
  platform: string;
  caption: string;
  viral_score: number;
  views: number;
  likes: number;
  comments: number;
  creator_name: string;
  creator_handle: string;
  post_url: string;
  thumbnail_url?: string;
}

interface ContentAnalysisResult {
  hook_style: string;
  hook_text: string;
  content_structure: string;
  target_audience: string;
  topics: string[];
  key_insights: string[];
  common_questions: string[];
  tool_mentions: string[];
  cta_type: string;
  sentiment: string;
  sentiment_score: number;
}

interface RecommendedAction {
  action: string;
  reason: string;
  priority: "high" | "medium" | "low";
}

export interface DailyReportResult {
  report_date: string;
  total_posts_analyzed: number;
  avg_viral_score: number | null;
  top_posts: Array<{
    post_id: string;
    title: string;
    viral_score: number;
    platform: string;
    generated_image: string | null;
  }>;
  trending_topics: string[];
  top_hooks: string[];
  platform_breakdown: Record<
    string,
    {
      post_count: number;
      avg_engagement: number;
      top_performer_count: number;
    }
  >;
  platform_comparison: Array<{
    platform: string;
    avg_engagement: number;
    delta_percent: number;
    top_creator: string;
  }>;
  creator_leaderboard: Array<{
    creator_id: string;
    name: string;
    total_viral_score: number;
    post_count: number;
  }>;
  content_opportunities: string[];
  ai_summary: string;
  trend_narrative: string;
  recommended_actions: RecommendedAction[];
  trend_signals: Array<{
    topic: string;
    platforms: string[];
    velocity: string;
    current_daily: number;
    avg_daily: number;
    confidence: number;
  }>;
  generated_at: string;
  content_drop_summary: unknown;
}

@Injectable()
export class DailyReportWorker implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(DailyReportWorker.name);

  constructor(
    private readonly supabase: SupabaseService,
    private readonly gemini: GeminiService,
    @Inject(PG_BOSS_TOKEN) private readonly boss: unknown,
  ) {}

  async onModuleInit(): Promise<void> {
    if (!this.boss) {
      this.logger.warn(
        "pg-boss not available — daily-report worker not started",
      );
      return;
    }
    await this.registerWorker();
  }

  async onModuleDestroy(): Promise<void> {
    // nothing needed
  }

  private async registerWorker(): Promise<void> {
    const boss = this.boss as PgBoss;

    // Register cron schedule
    await boss.schedule(QUEUE_NAME, CRON_SCHEDULE, {}, { tz: process.env["LAB_TZ"] || "UTC" });

    // Register worker
    await boss.work(
      QUEUE_NAME,
      { teamSize: 1, teamConcurrency: 1 },
      async (job: { id: string; data: DailyReportJobData }) => {
        // W4: under FOS_MODE the brief is the free, deterministic Lab brief (§6.5).
        if (fosMode() && labHooks.brief) {
          await labHooks.brief();
          return;
        }
        this.logger.log(`Processing daily-report job ${job.id}`);
        await this.processJob(job.data ?? {});
      },
    );

    this.logger.log(`Daily report worker registered (cron: ${CRON_SCHEDULE})`);
  }

  /**
   * Entry point — routes to cron mode or single workspace mode.
   */
  async processJob(data: DailyReportJobData): Promise<unknown> {
    if (!data.workspace_id) {
      return this.runCronMode(data);
    }
    return this.runSingleWorkspace(data.workspace_id, data);
  }

  // ── Cron mode: iterate all active workspaces ──────────────────────

  private async runCronMode(data: DailyReportJobData): Promise<{
    mode: string;
    workspaces_processed: number;
    results: unknown[];
  }> {
    this.logger.log("No workspace_id — running for all active workspaces");
    const client = this.supabase.getServiceRoleClient();

    const { data: activeWorkspaces, error: wsError } = await client
      .from("creators")
      .select("workspace_id")
      .eq("is_active", true)
      .not("workspace_id", "is", null);

    if (wsError || !activeWorkspaces) {
      throw new Error(
        `Failed to find active workspaces: ${wsError?.message ?? "Unknown"}`,
      );
    }

    const uniqueWorkspaceIds = [
      ...new Set(
        (activeWorkspaces as Array<{ workspace_id: string }>).map(
          (w) => w.workspace_id,
        ),
      ),
    ];

    this.logger.log(`Found ${uniqueWorkspaceIds.length} active workspaces`);

    const results: Array<{
      workspace_id: string;
      success: boolean;
      error?: string;
    }> = [];

    for (const wsId of uniqueWorkspaceIds) {
      try {
        const result = await this.runSingleWorkspace(wsId, data);
        results.push({ workspace_id: wsId, success: true, ...result });
      } catch (err) {
        this.logger.error(`Error for workspace ${wsId}:`, err);
        results.push({
          workspace_id: wsId,
          success: false,
          error: String(err),
        });
      }
    }

    return {
      mode: "cron-multi-workspace",
      workspaces_processed: results.length,
      results,
    };
  }

  // ── Single workspace report ───────────────────────────────────────

  async runSingleWorkspace(
    workspaceId: string,
    data: DailyReportJobData,
  ): Promise<DailyReportResult> {
    const client = this.supabase.getServiceRoleClient();
    const startTime = Date.now();

    // Credit gating
    const creditResult = await consumeCredit(
      client,
      workspaceId,
      "report",
      1,
      `Daily report: ${new Date().toISOString().split("T")[0]}`,
    );
    if (!creditResult.allowed) {
      const err = new Error(
        "Report credits exhausted. Upgrade your plan for more credits.",
      ) as Error & { code: string; status: number };
      err.code = "CREDITS_EXHAUSTED";
      err.status = 402;
      throw err;
    }

    const rawHoursBack = Number(data.hours_back) || 24;
    const hoursBack = Math.min(168, Math.max(1, rawHoursBack));
    const reportDate =
      data.report_date ?? new Date().toISOString().split("T")[0];
    const cutoffTime = new Date(
      Date.now() - hoursBack * 60 * 60 * 1000,
    ).toISOString();

    this.logger.log(
      `Generating report for ${reportDate}, looking back ${hoursBack}h`,
    );

    const apiKey = await this.gemini.resolveApiKey(workspaceId);

    // 1. Top posts
    const { data: topPostsRaw } = await client
      .from("posts")
      .select(
        `id, platform, post_url, caption, views, likes, comments, shares, saves,
        viral_score, is_top_performer, posted_at, thumbnail_url, transcript,
        creators!inner(id, name, handle, platform, avatar_url)`,
      )
      .eq("workspace_id", workspaceId)
      .gte("created_at", cutoffTime)
      .order("viral_score", { ascending: false, nullsFirst: false })
      .limit(20);

    const processedTopPosts: TopPost[] = (topPostsRaw ?? []).map(
      (p: Record<string, unknown>) => {
        const creator = p.creators as Record<string, unknown> | null;
        return {
          id: p.id as string,
          platform: p.platform as string,
          caption: ((p.caption as string) ?? "").substring(0, 300),
          viral_score: (p.viral_score as number) || 0,
          views: (p.views as number) || 0,
          likes: (p.likes as number) || 0,
          comments: (p.comments as number) || 0,
          creator_name: (creator?.name as string) ?? "",
          creator_handle: (creator?.handle as string) ?? "",
          post_url: p.post_url as string,
          thumbnail_url: p.thumbnail_url as string | undefined,
        };
      },
    );

    // 2. Analysis of top posts
    const topPostsForAnalysis = processedTopPosts.slice(0, 5);
    const analysisResults: Record<string, ContentAnalysisResult> = {};

    for (const post of topPostsForAnalysis) {
      const { data: existingAnalysis } = await client
        .from("content_analysis")
        .select("*")
        .eq("workspace_id", workspaceId)
        .eq("post_id", post.id)
        .single();

      if (existingAnalysis) {
        const ea = existingAnalysis as Record<string, unknown>;
        analysisResults[post.id] = {
          hook_style: (ea.hook_style as string) || "",
          hook_text: (ea.hook_text as string) || "",
          content_structure: (ea.content_structure as string) || "",
          target_audience: (ea.target_audience as string) || "",
          topics: (ea.topics as string[]) || [],
          key_insights: (ea.key_insights as string[]) || [],
          common_questions: (ea.common_questions as string[]) || [],
          tool_mentions: (ea.tool_mentions as string[]) || [],
          cta_type: (ea.cta_type as string) || "",
          sentiment: (ea.overall_sentiment as string) || "neutral",
          sentiment_score: (ea.sentiment_score as number) || 0,
        };
      } else if (post.caption) {
        const analysis = await this.analyzeContent(
          post.caption,
          post.platform,
          apiKey,
        );
        if (analysis) {
          analysisResults[post.id] = analysis;
          await client.from("content_analysis").upsert(
            {
              workspace_id: workspaceId,
              post_id: post.id,
              hook_style: analysis.hook_style,
              hook_text: analysis.hook_text,
              content_structure: analysis.content_structure,
              target_audience: analysis.target_audience,
              topics: analysis.topics,
              key_insights: analysis.key_insights,
              common_questions: analysis.common_questions,
              tool_mentions: analysis.tool_mentions,
              cta_type: analysis.cta_type,
              overall_sentiment: analysis.sentiment,
              sentiment_score: analysis.sentiment_score,
              analyzed_at: new Date().toISOString(),
              analyzed_by: "daily-report",
            },
            { onConflict: "post_id" },
          );
        }
      }
    }

    // 3. Trending topics + hooks
    const allTopics: string[] = [];
    const hookStyleCounts: Record<string, number> = {};

    for (const analysis of Object.values(analysisResults)) {
      if (analysis.topics) allTopics.push(...analysis.topics);
      if (analysis.hook_style) {
        hookStyleCounts[analysis.hook_style] =
          (hookStyleCounts[analysis.hook_style] || 0) + 1;
      }
    }

    const { data: existingAnalyses } = await client
      .from("content_analysis")
      .select("topics, hook_style")
      .eq("workspace_id", workspaceId)
      .gte("created_at", cutoffTime);

    for (const a of (existingAnalyses ?? []) as Array<{
      topics: string[] | null;
      hook_style: string | null;
    }>) {
      if (a.topics) allTopics.push(...a.topics);
      if (a.hook_style) {
        hookStyleCounts[a.hook_style] =
          (hookStyleCounts[a.hook_style] || 0) + 1;
      }
    }

    const topicCounts: Record<string, number> = {};
    for (const topic of allTopics) {
      topicCounts[topic] = (topicCounts[topic] || 0) + 1;
    }

    const trendingTopics = Object.entries(topicCounts)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 10)
      .map(([topic]) => topic);

    const topHooks = Object.entries(hookStyleCounts)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([style]) => style);

    // 4. Platform breakdown
    const { data: platformStats } = await client
      .from("posts")
      .select("platform, viral_score, views, likes, comments")
      .eq("workspace_id", workspaceId)
      .gte("created_at", cutoffTime);

    const platformBreakdown: DailyReportResult["platform_breakdown"] = {};
    for (const p of (platformStats ?? []) as Array<{
      platform: string;
      viral_score: number;
      views: number;
      likes: number;
      comments: number;
    }>) {
      if (!platformBreakdown[p.platform]) {
        platformBreakdown[p.platform] = {
          post_count: 0,
          avg_engagement: 0,
          top_performer_count: 0,
        };
      }
      platformBreakdown[p.platform].post_count++;
      const engagement =
        (((p.likes || 0) + (p.comments || 0)) / Math.max(p.views || 1, 1)) *
        100;
      platformBreakdown[p.platform].avg_engagement += engagement;
      if ((p.viral_score || 0) >= 75) {
        platformBreakdown[p.platform].top_performer_count++;
      }
    }
    for (const stats of Object.values(platformBreakdown)) {
      stats.avg_engagement =
        Math.round((stats.avg_engagement / stats.post_count) * 100) / 100;
    }

    // Previous period for comparison
    const prevCutoff = new Date(
      Date.now() - hoursBack * 2 * 60 * 60 * 1000,
    ).toISOString();
    const { data: prevPlatformStats } = await client
      .from("posts")
      .select(
        "platform, viral_score, views, likes, comments, creators!inner(name, handle)",
      )
      .eq("workspace_id", workspaceId)
      .gte("created_at", prevCutoff)
      .lt("created_at", cutoffTime);

    const prevPlatformBreakdown: Record<
      string,
      {
        post_count: number;
        avg_engagement: number;
        top_creator: string;
        top_score: number;
      }
    > = {};

    for (const p of (prevPlatformStats ?? []) as Array<
      Record<string, unknown>
    >) {
      const platform = p.platform as string;
      if (!prevPlatformBreakdown[platform]) {
        prevPlatformBreakdown[platform] = {
          post_count: 0,
          avg_engagement: 0,
          top_creator: "",
          top_score: 0,
        };
      }
      prevPlatformBreakdown[platform].post_count++;
      const eng =
        ((((p.likes as number) || 0) + ((p.comments as number) || 0)) /
          Math.max((p.views as number) || 1, 1)) *
        100;
      prevPlatformBreakdown[platform].avg_engagement += eng;
      const creator = p.creators as Record<string, unknown> | null;
      if (
        (p.viral_score as number) > prevPlatformBreakdown[platform].top_score
      ) {
        prevPlatformBreakdown[platform].top_score = p.viral_score as number;
        prevPlatformBreakdown[platform].top_creator =
          (creator?.name as string) || (creator?.handle as string) || "";
      }
    }
    for (const stats of Object.values(prevPlatformBreakdown)) {
      if (stats.post_count > 0) {
        stats.avg_engagement =
          Math.round((stats.avg_engagement / stats.post_count) * 100) / 100;
      }
    }

    const platformComparison = Object.entries(platformBreakdown)
      .map(([platform, stats]) => {
        const prev = prevPlatformBreakdown[platform];
        const prevEng = prev?.avg_engagement || 0;
        const deltaPercent =
          prevEng > 0
            ? Math.round(((stats.avg_engagement - prevEng) / prevEng) * 10000) /
              100
            : 0;

        let topCreator = "";
        let topScore = 0;
        for (const p of processedTopPosts) {
          if (p.platform === platform && p.viral_score > topScore) {
            topScore = p.viral_score;
            topCreator = p.creator_name || p.creator_handle;
          }
        }

        return {
          platform,
          avg_engagement: stats.avg_engagement,
          delta_percent: deltaPercent,
          top_creator: topCreator,
        };
      })
      .sort((a, b) => b.delta_percent - a.delta_percent);

    // 4b. Cross-platform trend detection (7-day lookback)
    let detectedTrends: TrendSignal[] = [];
    try {
      const trendCutoff = new Date(
        Date.now() - 7 * 24 * 60 * 60 * 1000,
      ).toISOString();
      const { data: trendPosts } = await client
        .from("posts")
        .select(
          "id, platform, posted_at, created_at, content_analysis!inner(topics)",
        )
        .eq("workspace_id", workspaceId)
        .gte("created_at", trendCutoff);

      if (trendPosts && trendPosts.length > 0) {
        const postsWithTopics = (
          trendPosts as Array<Record<string, unknown>>
        ).map((p) => {
          const analysis = Array.isArray(p.content_analysis)
            ? (p.content_analysis[0] as Record<string, unknown>)
            : (p.content_analysis as Record<string, unknown>);
          return {
            id: p.id as string,
            platform: p.platform as string,
            posted_at: (p.posted_at as string) || (p.created_at as string),
            created_at: p.created_at as string,
            topics: (analysis?.topics as string[]) || [],
          };
        });
        detectedTrends = detectTrends(postsWithTopics, 7);
        this.logger.log(`Detected ${detectedTrends.length} trending topics`);
      }
    } catch (trendErr) {
      this.logger.error("Trend detection error:", trendErr);
    }

    // 4c. Today's content drop
    const { data: todaysDrop } = await client
      .from("content_drops")
      .select("*")
      .eq("workspace_id", workspaceId)
      .eq("drop_date", reportDate)
      .is("niche", null)
      .maybeSingle();

    // 5. Creator leaderboard
    const { data: creatorStats } = await client
      .from("posts")
      .select(
        "creator_id, viral_score, creators!inner(id, name, handle, avatar_url, platform)",
      )
      .eq("workspace_id", workspaceId)
      .gte("created_at", cutoffTime);

    const creatorScores: Record<
      string,
      {
        creator_id: string;
        name: string;
        total_viral_score: number;
        post_count: number;
      }
    > = {};

    for (const p of (creatorStats ?? []) as Array<Record<string, unknown>>) {
      const creatorId = p.creator_id as string;
      const creator = p.creators as Record<string, unknown> | null;
      if (!creatorScores[creatorId]) {
        creatorScores[creatorId] = {
          creator_id: creatorId,
          name: (creator?.name as string) || "",
          total_viral_score: 0,
          post_count: 0,
        };
      }
      creatorScores[creatorId].post_count++;
      creatorScores[creatorId].total_viral_score +=
        (p.viral_score as number) || 0;
    }

    const creatorLeaderboard = Object.values(creatorScores)
      .sort((a, b) => b.total_viral_score - a.total_viral_score)
      .slice(0, 10);

    // 6. Overall stats
    const totalPostsAnalyzed = platformStats?.length ?? 0;
    const avgViralScore =
      totalPostsAnalyzed > 0
        ? Math.round(
            (platformStats ?? []).reduce(
              (sum, p: Record<string, unknown>) =>
                sum + ((p.viral_score as number) || 0),
              0,
            ) / totalPostsAnalyzed,
          )
        : null;

    // 7. AI summary
    let aiSummary = "";
    let contentOpportunities: string[] = [];
    let trendNarrative = "";
    let recommendedActions: RecommendedAction[] = [];

    if (processedTopPosts.length > 0) {
      const platformComparisonText = platformComparison
        .map(
          (p) =>
            `- ${p.platform}: ${p.avg_engagement}% avg engagement (${p.delta_percent > 0 ? "+" : ""}${p.delta_percent}% vs prev), top: ${p.top_creator || "N/A"}`,
        )
        .join("\n");

      const drop = todaysDrop as Record<string, unknown> | null;

      const summaryPrompt = `You are a content intelligence analyst providing a daily briefing. Based on the following data from the last ${hoursBack} hours, provide actionable insights.

TOP PERFORMING CONTENT:
${processedTopPosts
  .slice(0, 5)
  .map(
    (p) =>
      `- "${p.caption?.substring(0, 100)}..." (${p.platform}, viral score: ${p.viral_score}, ${p.views.toLocaleString()} views)`,
  )
  .join("\n")}

TRENDING TOPICS:
${trendingTopics.slice(0, 5).join(", ")}

CROSS-PLATFORM TREND SIGNALS (7-day velocity analysis):
${detectedTrends.length > 0 ? formatTrendsForReport(detectedTrends, 5) : "No breakout trends detected in the last 7 days."}

TOP HOOK STYLES:
${topHooks.join(", ")}

PLATFORM BREAKDOWN (current vs previous period):
${platformComparisonText}

PLATFORM STATS:
${Object.entries(platformBreakdown)
  .map(
    ([p, s]) =>
      `- ${p}: ${s.post_count} posts, ${s.avg_engagement}% avg engagement, ${s.top_performer_count} top performers`,
  )
  .join("\n")}
${
  drop
    ? `
CONTENT DROP HIGHLIGHTS:
Today's content drop generated ${((drop.ideas as unknown[]) || []).length} content ideas based on ${(drop.source_post_count as number) || 0} analyzed posts.

Top Trending Topics: ${((drop.trending_topics as string[]) || []).join(", ") || "N/A"}

Content Gaps Identified: ${((drop.content_gaps as string[]) || []).join(", ") || "N/A"}

Top 3 Ideas:
${((drop.ideas as Array<Record<string, unknown>>) || [])
  .slice(0, 3)
  .map(
    (idea, i) =>
      `${i + 1}. ${idea.topic as string} — Hook: "${(idea.suggested_hook as string) || "N/A"}" — Framework: ${(idea.framework as string) || "N/A"}`,
  )
  .join("\n")}`
    : ""
}

Respond with a JSON object containing these fields:
{
  "executive_summary": "2-3 sentence executive summary of the content landscape",
  "content_opportunities": ["opportunity 1", "opportunity 2", ...],
  "trend_narrative": "2-3 sentence narrative of key trends with specific numbers and comparisons to previous period",
  "recommended_actions": [
    { "action": "specific action text", "reason": "why this matters", "priority": "high|medium|low" },
    { "action": "...", "reason": "...", "priority": "..." },
    { "action": "...", "reason": "...", "priority": "..." }
  ]
}

Rules:
- Be direct, specific, and actionable. Use data to back up insights.
- trend_narrative must reference specific numbers and platform comparisons
- recommended_actions must have exactly 3 items with concrete next steps
- content_opportunities should have 3-5 items
- No hedging words ("perhaps", "might", "could")
- ONLY return the JSON object. No markdown, no extra text.`;

      try {
        const rawContent = await this.gemini.generateContent(
          summaryPrompt,
          "You are a content intelligence analyst.",
          { temperature: 0.7, max_tokens: 2000 },
          apiKey,
        );

        const jsonMatch = rawContent.match(/\{[\s\S]*\}/);
        if (jsonMatch) {
          const parsed = JSON.parse(jsonMatch[0]) as {
            executive_summary?: string;
            content_opportunities?: string[];
            trend_narrative?: string;
            recommended_actions?: RecommendedAction[];
          };
          aiSummary = parsed.executive_summary ?? rawContent;
          contentOpportunities = Array.isArray(parsed.content_opportunities)
            ? parsed.content_opportunities.slice(0, 5)
            : [];
          trendNarrative = parsed.trend_narrative ?? "";
          recommendedActions = Array.isArray(parsed.recommended_actions)
            ? parsed.recommended_actions
                .filter(
                  (a): a is RecommendedAction =>
                    typeof a.action === "string" &&
                    typeof a.reason === "string" &&
                    ["high", "medium", "low"].includes(a.priority),
                )
                .slice(0, 3)
            : [];
        } else {
          aiSummary = rawContent;
        }
      } catch (aiError) {
        this.logger.error("AI summary error:", aiError);
        aiSummary = "AI summary generation failed — see data below.";
      }
    }

    // 8. Build and save report
    const reportPayload: DailyReportResult = {
      report_date: reportDate,
      total_posts_analyzed: totalPostsAnalyzed,
      avg_viral_score: avgViralScore,
      top_posts: processedTopPosts.slice(0, 10).map((p) => ({
        post_id: p.id,
        title: p.caption?.substring(0, 100) || "",
        viral_score: p.viral_score,
        platform: p.platform,
        generated_image: null,
      })),
      trending_topics: trendingTopics,
      top_hooks: topHooks,
      platform_breakdown: platformBreakdown,
      platform_comparison: platformComparison,
      creator_leaderboard: creatorLeaderboard,
      content_opportunities: contentOpportunities,
      ai_summary: aiSummary,
      trend_narrative: trendNarrative,
      recommended_actions: recommendedActions,
      trend_signals: detectedTrends.slice(0, 10).map((t) => ({
        topic: t.topic,
        platforms: t.platforms,
        velocity: t.velocity,
        current_daily: t.current_daily,
        avg_daily: t.avg_daily,
        confidence: t.confidence,
      })),
      generated_at: new Date().toISOString(),
      content_drop_summary: todaysDrop
        ? {
            content_drop_id: (todaysDrop as Record<string, unknown>).id,
            ideas_count:
              ((todaysDrop as Record<string, unknown>).ideas as unknown[])
                ?.length ?? 0,
            trending_topics:
              (todaysDrop as Record<string, unknown>).trending_topics || [],
            content_gaps:
              (todaysDrop as Record<string, unknown>).content_gaps || [],
            source_post_count:
              (todaysDrop as Record<string, unknown>).source_post_count || 0,
          }
        : null,
    };

    const insightsPayload: Record<string, unknown> = {
      trend_narrative: trendNarrative,
      platform_comparison: platformComparison,
      recommended_actions: recommendedActions,
      trend_signals: reportPayload.trend_signals,
    };
    if (todaysDrop) {
      insightsPayload.content_drop_summary = reportPayload.content_drop_summary;
    }

    const { error: saveError } = await client.from("daily_reports").upsert(
      {
        workspace_id: workspaceId,
        report_date: reportDate,
        total_posts_analyzed: totalPostsAnalyzed,
        avg_viral_score: avgViralScore,
        top_posts: reportPayload.top_posts,
        trending_topics: trendingTopics,
        top_hooks: topHooks,
        platform_breakdown: platformBreakdown,
        creator_leaderboard: creatorLeaderboard,
        content_opportunities: contentOpportunities,
        ai_summary: aiSummary,
        generated_at: reportPayload.generated_at,
        insights: insightsPayload,
      },
      { onConflict: "workspace_id,report_date" },
    );

    if (saveError) {
      this.logger.error("Error saving report:", saveError);
    }

    const duration = Date.now() - startTime;
    this.logger.log(`Report generated in ${duration}ms`);

    return reportPayload;
  }

  // ── AI helpers ────────────────────────────────────────────────────

  private async analyzeContent(
    caption: string,
    platform: string,
    apiKey: string,
  ): Promise<ContentAnalysisResult | null> {
    try {
      const prompt = `Analyze this ${platform} content and extract structured data:

"${caption}"

Provide analysis in this exact JSON format:
{
  "hook_style": "question|statistic|story|controversial|how_to|list|quote|challenge|trending|personal",
  "hook_text": "the opening hook text (first 1-2 sentences)",
  "content_structure": "brief description of content flow",
  "target_audience": "primary audience description",
  "topics": ["topic1", "topic2", "topic3"],
  "key_insights": ["insight1", "insight2"],
  "common_questions": ["question1", "question2"],
  "tool_mentions": ["tool1", "tool2"],
  "cta_type": "description of call-to-action",
  "sentiment": "very_positive|positive|neutral|negative|very_negative",
  "sentiment_score": 0.8,
  "midjourney_prompt": "a visual prompt to recreate this content's theme (50 words)"
}`;

      const rawContent = await this.gemini.generateContent(
        prompt,
        "You are a viral content analyst. Analyze social media content and extract structured insights.",
        { temperature: 0.3, max_tokens: 1000 },
        apiKey,
      );

      const jsonMatch = rawContent.match(/\{[\s\S]*\}/);
      if (jsonMatch) {
        return JSON.parse(jsonMatch[0]) as ContentAnalysisResult;
      }
      return null;
    } catch (error) {
      this.logger.error("Content analysis error:", error);
      return null;
    }
  }

  // ── Public helper for HTTP controller use ─────────────────────────

  async generateForWorkspace(
    workspaceId: string,
    options: Omit<DailyReportJobData, "workspace_id"> = {},
  ): Promise<DailyReportResult> {
    return this.runSingleWorkspace(workspaceId, {
      workspace_id: workspaceId,
      ...options,
    });
  }
}
