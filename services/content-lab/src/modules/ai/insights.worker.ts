/**
 * Insights worker — pg-boss consumer for the 'insights' queue.
 *
 * Ported from supabase/functions/generate-insights/index.ts.
 *
 * Behaviours:
 * - Aggregates workspace data (creators, posts, analyses, previous period).
 * - Sends data to Gemini and parses structured JSON insight array.
 * - Fallback: generates 2 static rule-based insights if AI fails.
 * - Consumes 1 analysis credit per run.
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
import { PG_BOSS_TOKEN, QUEUE_NAMES } from "../../config/constants";
import { consumeCredit } from "../../shared/utils/credit-utils";
import type { Insight, TimeRange } from "./prompts/types";

const QUEUE_NAME = QUEUE_NAMES.INSIGHTS; // W1
const VALID_TIME_RANGES: TimeRange[] = ["7d", "14d", "30d"];

function timeRangeToDays(range: string): number {
  switch (range) {
    case "14d":
      return 14;
    case "30d":
      return 30;
    default:
      return 7;
  }
}

export interface InsightsJobData {
  workspace_id: string;
  time_range?: TimeRange;
}

export interface InsightsResult {
  insights: Insight[];
  generated_at: string;
}

@Injectable()
export class InsightsWorker implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(InsightsWorker.name);

  constructor(
    private readonly supabase: SupabaseService,
    private readonly gemini: GeminiService,
    @Inject(PG_BOSS_TOKEN) private readonly boss: unknown,
  ) {}

  async onModuleInit(): Promise<void> {
    if (!this.boss) {
      this.logger.warn("pg-boss not available — insights worker not started");
      return;
    }
    await this.registerWorker();
  }

  async onModuleDestroy(): Promise<void> {
    // nothing needed
  }

  private async registerWorker(): Promise<void> {
    const boss = this.boss as PgBoss;
    await boss.work(
      QUEUE_NAME,
      { teamSize: 2, teamConcurrency: 1 },
      async (job: { id: string; data: InsightsJobData }) => {
        this.logger.log(`Processing insights job ${job.id}`);
        await this.processJob(job.data);
      },
    );
    this.logger.log(`Insights worker listening on '${QUEUE_NAME}' queue`);
  }

  /**
   * Generate insights for a workspace.
   * Called directly from HTTP endpoints or pg-boss jobs.
   */
  async processJob(data: InsightsJobData): Promise<InsightsResult> {
    const { workspace_id, time_range } = data;
    const client = this.supabase.getServiceRoleClient();

    const effectiveRange: TimeRange =
      time_range && VALID_TIME_RANGES.includes(time_range) ? time_range : "7d";
    const days = timeRangeToDays(effectiveRange);

    // Credit gating
    const creditResult = await consumeCredit(
      client,
      workspace_id,
      "analysis",
      1,
      "Generate insights",
    );
    if (!creditResult.allowed) {
      const err = new Error(
        "Analysis credits exhausted. Upgrade your plan for more credits.",
      ) as Error & { code: string; status: number };
      err.code = "CREDITS_EXHAUSTED";
      err.status = 402;
      throw err;
    }

    const apiKey = await this.gemini.resolveApiKey(workspace_id);

    const cutoffTime = new Date(
      Date.now() - days * 24 * 60 * 60 * 1000,
    ).toISOString();
    const prevCutoff = new Date(
      Date.now() - days * 2 * 24 * 60 * 60 * 1000,
    ).toISOString();

    this.logger.log(
      `Workspace ${workspace_id}, range: ${effectiveRange} (${days}d)`,
    );

    // ── Query workspace data ──────────────────────────────────────────

    const [creatorPostsRes, platformPostsRes, analysesRes, prevPostsRes] =
      await Promise.all([
        client
          .from("posts")
          .select(
            "creator_id, viral_score, platform, creators!inner(name, handle)",
          )
          .eq("workspace_id", workspace_id)
          .gte("created_at", cutoffTime),
        client
          .from("posts")
          .select("platform, views, likes, comments, shares, viral_score")
          .eq("workspace_id", workspace_id)
          .gte("created_at", cutoffTime),
        client
          .from("content_analysis")
          .select("hook_style, post_id, overall_sentiment, topics")
          .eq("workspace_id", workspace_id)
          .gte("created_at", cutoffTime),
        client
          .from("posts")
          .select("platform, views, likes, comments, viral_score")
          .eq("workspace_id", workspace_id)
          .gte("created_at", prevCutoff)
          .lt("created_at", cutoffTime),
      ]);

    // ── Aggregate ─────────────────────────────────────────────────────

    type CreatorRow = {
      creator_id: string;
      viral_score: number;
      platform: string;
      creators: { name: string; handle: string };
    };
    type PlatformRow = {
      platform: string;
      views: number;
      likes: number;
      comments: number;
      shares: number;
      viral_score: number;
    };
    type AnalysisRow = {
      hook_style: string | null;
      post_id: string;
      overall_sentiment: string | null;
      topics: string[] | null;
    };

    // Creator performance map
    const creatorMap = new Map<
      string,
      { name: string; scores: number[]; posts: number }
    >();
    for (const p of (creatorPostsRes.data ?? []) as unknown as CreatorRow[]) {
      if (!creatorMap.has(p.creator_id)) {
        creatorMap.set(p.creator_id, {
          name: p.creators?.name ?? p.creators?.handle ?? "Unknown",
          scores: [],
          posts: 0,
        });
      }
      const c = creatorMap.get(p.creator_id)!;
      c.scores.push(p.viral_score || 0);
      c.posts++;
    }

    const topCreators = [...creatorMap.entries()]
      .map(([, c]) => ({
        name: c.name,
        avg_score: Math.round(
          c.scores.reduce((a, b) => a + b, 0) / c.scores.length,
        ),
        post_count: c.posts,
      }))
      .sort((a, b) => b.avg_score - a.avg_score)
      .slice(0, 5);

    // Platform engagement map
    const platformMap = new Map<
      string,
      {
        views: number;
        likes: number;
        comments: number;
        count: number;
        scores: number[];
      }
    >();
    for (const p of (platformPostsRes.data ?? []) as PlatformRow[]) {
      if (!platformMap.has(p.platform)) {
        platformMap.set(p.platform, {
          views: 0,
          likes: 0,
          comments: 0,
          count: 0,
          scores: [],
        });
      }
      const s = platformMap.get(p.platform)!;
      s.views += p.views || 0;
      s.likes += p.likes || 0;
      s.comments += p.comments || 0;
      s.count++;
      s.scores.push(p.viral_score || 0);
    }

    const platformStats = [...platformMap.entries()].map(([name, s]) => ({
      platform: name,
      post_count: s.count,
      avg_engagement:
        s.views > 0
          ? Math.round(((s.likes + s.comments) / s.views) * 10000) / 100
          : 0,
      avg_viral_score:
        s.scores.length > 0
          ? Math.round(s.scores.reduce((a, b) => a + b, 0) / s.scores.length)
          : 0,
    }));

    // Previous period platform map for delta comparison
    const prevPlatformMap = new Map<
      string,
      { views: number; likes: number; comments: number; count: number }
    >();
    for (const p of (prevPostsRes.data ?? []) as PlatformRow[]) {
      if (!prevPlatformMap.has(p.platform)) {
        prevPlatformMap.set(p.platform, {
          views: 0,
          likes: 0,
          comments: 0,
          count: 0,
        });
      }
      const s = prevPlatformMap.get(p.platform)!;
      s.views += p.views || 0;
      s.likes += p.likes || 0;
      s.comments += p.comments || 0;
      s.count++;
    }

    // Hook style counts
    const hookCounts: Record<string, number> = {};
    for (const a of (analysesRes.data ?? []) as AnalysisRow[]) {
      if (a.hook_style) {
        hookCounts[a.hook_style] = (hookCounts[a.hook_style] || 0) + 1;
      }
    }
    const topHooks = Object.entries(hookCounts)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5);

    const totalPosts = platformPostsRes.data?.length ?? 0;
    const prevTotalPosts = prevPostsRes.data?.length ?? 0;
    const postsDelta =
      prevTotalPosts > 0
        ? Math.round(((totalPosts - prevTotalPosts) / prevTotalPosts) * 100)
        : 0;

    // ── Build prompt ──────────────────────────────────────────────────

    const prompt = `You are an intelligence analyst for a content creator monitoring platform.
Given this workspace data from the last ${days} days, generate 4-6 concise, actionable insight bullets.

Format each insight as: "[Metric/Finding] — [Why it matters] — [What to do]"

Rules:
- Be specific with numbers and percentages
- Compare to previous period when data available
- Focus on actionable intelligence, not obvious observations
- Keep each bullet under 30 words
- No filler words or hedging ("perhaps", "might", "could")

Also classify each insight into exactly one category: "trend", "opportunity", "alert", or "performance"
And assign a confidence score from 0.0 to 1.0 based on data strength.

DATA:

TOP CREATORS (by avg viral score):
${topCreators.map((c) => `- ${c.name}: avg score ${c.avg_score}, ${c.post_count} posts`).join("\n") || "No data"}

PLATFORM ENGAGEMENT:
${
  platformStats
    .map((p) => {
      const prev = prevPlatformMap.get(p.platform);
      const prevEng =
        prev && prev.views > 0
          ? Math.round(((prev.likes + prev.comments) / prev.views) * 10000) /
            100
          : null;
      const delta =
        prevEng !== null
          ? ` (${p.avg_engagement > prevEng ? "+" : ""}${Math.round((p.avg_engagement - prevEng) * 100) / 100}% vs prev period)`
          : "";
      return `- ${p.platform}: ${p.post_count} posts, ${p.avg_engagement}% avg engagement${delta}, avg viral ${p.avg_viral_score}`;
    })
    .join("\n") || "No data"
}

POSTING VOLUME:
- Current period: ${totalPosts} posts
- Previous period: ${prevTotalPosts} posts (${postsDelta > 0 ? "+" : ""}${postsDelta}%)

TOP HOOK STYLES:
${topHooks.map(([style, count]) => `- ${style}: ${count} uses`).join("\n") || "No data"}

Return your response as a JSON array of objects with the format:
[
  { "text": "...", "category": "trend|opportunity|alert|performance", "confidence": 0.0-1.0 }
]

ONLY return the JSON array. No extra text.`;

    // ── AI call ───────────────────────────────────────────────────────

    let insights: Insight[] = [];

    try {
      const rawContent = await this.gemini.generateContent(
        prompt,
        "You are an intelligence analyst for a content creator monitoring platform.",
        { temperature: 0.4, max_tokens: 1500 },
        apiKey,
      );

      const jsonMatch = rawContent.match(/\[[\s\S]*\]/);
      if (jsonMatch) {
        const parsed = JSON.parse(jsonMatch[0]) as Insight[];
        insights = parsed
          .filter(
            (item): item is Insight =>
              typeof item.text === "string" &&
              ["trend", "opportunity", "alert", "performance"].includes(
                item.category,
              ) &&
              typeof item.confidence === "number" &&
              item.confidence >= 0 &&
              item.confidence <= 1,
          )
          .slice(0, 6);
      }
    } catch (parseErr) {
      this.logger.error("Failed to parse AI response:", parseErr);
    }

    // ── Fallback rule-based insights ─────────────────────────────────

    if (insights.length === 0 && totalPosts > 0) {
      insights = [
        {
          text: `${totalPosts} posts tracked across ${platformStats.length} platforms this period — review top performers for patterns`,
          category: "performance",
          confidence: 0.9,
        },
      ];
      if (topCreators.length > 0) {
        insights.push({
          text: `${topCreators[0].name} leads with ${topCreators[0].avg_score} avg viral score — study their content frameworks`,
          category: "performance",
          confidence: 0.85,
        });
      }
    }

    const generatedAt = new Date().toISOString();

    this.logger.log(
      `Generated ${insights.length} insights for workspace ${workspace_id}`,
    );

    return { insights, generated_at: generatedAt };
  }
}
