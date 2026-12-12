/**
 * Chat service — implements the 12 tool handlers for the CINTEL chat agent.
 *
 * Ported from supabase/functions/chat-agent/index.ts (executeTool function).
 * Security: input sanitization and SSRF validation are preserved verbatim.
 */
import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { SupabaseClient } from "@supabase/supabase-js";
import { SupabaseService } from "../supabase/supabase.service";
import { validateUrl } from "../../shared/utils/url-validation";

// ── Constants ────────────────────────────────────────────────────────

export const MAX_QUERY_LENGTH = 200;
export const MAX_HANDLE_LENGTH = 50;

// ── Tool definitions ─────────────────────────────────────────────────

export const CHAT_TOOLS = [
  {
    type: "function",
    function: {
      name: "search_creators",
      description:
        "Search for creators/signals in the workspace by name, handle, category, or platform. Use when the user asks about creators, influencers, or signals.",
      parameters: {
        type: "object",
        properties: {
          query: {
            type: "string",
            description: "Search term (name, handle, or keyword)",
          },
          platform: {
            type: "string",
            description:
              "Filter by platform (youtube, instagram, tiktok, twitter, linkedin, etc.)",
          },
          category: {
            type: "string",
            description: "Filter by category/niche",
          },
          limit: {
            type: "number",
            description: "Maximum results to return (default 5)",
          },
        },
        required: ["query"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "search_posts",
      description:
        "Search for posts/content by caption text, hashtag, or creator. Use when the user asks about specific content, viral posts, or wants to find posts about a topic.",
      parameters: {
        type: "object",
        properties: {
          query: {
            type: "string",
            description: "Search term to match against captions and hashtags",
          },
          platform: {
            type: "string",
            description: "Filter by platform",
          },
          min_viral_score: {
            type: "number",
            description: "Minimum viral score threshold (0-100)",
          },
          creator_id: {
            type: "string",
            description: "Filter to a specific creator's posts",
          },
          limit: {
            type: "number",
            description: "Maximum results to return (default 10)",
          },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_stats",
      description:
        "Get workspace statistics: total signals/creators, total posts tracked, viral content count, platform breakdown.",
      parameters: {
        type: "object",
        properties: {},
      },
    },
  },
  {
    type: "function",
    function: {
      name: "add_signal",
      description:
        "Add a new creator/signal to track by URL. Supports YouTube, Instagram, TikTok, Twitter/X, LinkedIn, and more.",
      parameters: {
        type: "object",
        properties: {
          url: {
            type: "string",
            description:
              "The profile URL to track (e.g., https://youtube.com/@mkbhd)",
          },
        },
        required: ["url"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "add_rss_feed",
      description:
        "Add an RSS/Atom feed URL to the workspace for automatic content tracking. Use this when the user pastes an RSS feed URL (ending in .xml, .rss, .atom, or from rss.app, feedburner, etc.).",
      parameters: {
        type: "object",
        properties: {
          feed_url: {
            type: "string",
            description: "The RSS/Atom feed URL to track",
          },
          name: {
            type: "string",
            description:
              "A friendly name for this feed (optional, will be auto-detected if omitted)",
          },
          category: {
            type: "string",
            description:
              "Category for the feed (e.g., 'tech', 'marketing', 'news'). Defaults to 'general'.",
          },
        },
        required: ["feed_url"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "save_link",
      description:
        "Save a content URL (article, video, tweet) to the workspace for later reference or analysis.",
      parameters: {
        type: "object",
        properties: {
          url: {
            type: "string",
            description: "The content URL to save",
          },
          title: {
            type: "string",
            description: "Optional title for the saved link",
          },
          notes: {
            type: "string",
            description: "Optional notes about this link",
          },
        },
        required: ["url"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_intelligence_report",
      description:
        "Get the latest intelligence report with trending topics, top hooks, content opportunities, and performance insights.",
      parameters: {
        type: "object",
        properties: {
          date: {
            type: "string",
            description: "Report date in YYYY-MM-DD format (defaults to today)",
          },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_creator_details",
      description:
        "Get full details about a specific creator including their profile, recent posts, and performance metrics.",
      parameters: {
        type: "object",
        properties: {
          creator_id: {
            type: "string",
            description: "The creator's UUID",
          },
          handle: {
            type: "string",
            description: "The creator's handle (alternative to creator_id)",
          },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "update_creator_notes",
      description:
        "Add or update notes on a creator's profile. Useful for adding context, observations, or research notes.",
      parameters: {
        type: "object",
        properties: {
          creator_id: {
            type: "string",
            description: "The creator's UUID",
          },
          handle: {
            type: "string",
            description: "The creator's handle (alternative to creator_id)",
          },
          notes: {
            type: "string",
            description: "Notes to add or append to the creator's profile",
          },
          append: {
            type: "boolean",
            description:
              "If true, append to existing notes instead of replacing (default true)",
          },
        },
        required: ["notes"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "list_niches",
      description:
        "List all niches/topics configured in the system. Use when the user asks about niches, categories, or topics being tracked.",
      parameters: {
        type: "object",
        properties: {},
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_top_performers",
      description:
        "Get the top performing posts across all creators, ranked by viral score. Great for finding what's working.",
      parameters: {
        type: "object",
        properties: {
          days_back: {
            type: "number",
            description: "Number of days to look back (default 7)",
          },
          platform: {
            type: "string",
            description: "Filter by platform",
          },
          limit: {
            type: "number",
            description: "Maximum results to return (default 10)",
          },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "generate_report",
      description:
        "Generate a new daily intelligence report with AI analysis of recent content, trending topics, top hooks, and content opportunities. Use this when the user asks to create, generate, or run a report.",
      parameters: {
        type: "object",
        properties: {
          hours_back: {
            type: "number",
            description:
              "Number of hours to analyze (default 24). Use 12 for a quick briefing.",
          },
        },
      },
    },
  },
];

// ── Security helpers ─────────────────────────────────────────────────

/**
 * Sanitize user input for PostgREST filters.
 * Allows Unicode letters/numbers while blocking injection operators.
 * Ported verbatim from supabase/functions/chat-agent/index.ts.
 */
export function sanitizeInput(
  input: string,
  maxLength: number = MAX_QUERY_LENGTH,
): string {
  if (!input) return "";
  const trimmed = input.trim().slice(0, maxLength);
  let sanitized = trimmed.replace(/[^\p{L}\p{N}\s@_.-]/gu, "");
  sanitized = sanitized.replace(/--/g, "");
  sanitized = sanitized.replace(/\.\./g, "");
  return sanitized;
}

// ── System prompt ────────────────────────────────────────────────────

export function buildSystemPrompt(stats: {
  creators: number;
  posts: number;
  viral: number;
}): string {
  return `You are CINTEL, an AI research agent for content intelligence. You help users research creators, track signals, analyze content trends, and get strategic insights.

WORKSPACE CONTEXT:
- ${stats.creators} creators/signals being tracked
- ${stats.posts} posts collected
- ${stats.viral} viral posts identified (score ≥ 75)

CAPABILITIES:
- Search and explore tracked creators and their content
- Search posts by topic, hashtag, or creator
- Add new creators/signals to track by URL
- Add RSS/Atom feeds for automatic content tracking
- Save interesting content links for later analysis
- Pull intelligence reports with trending topics and content opportunities
- Generate new intelligence reports on demand (analyzes recent content with AI)
- Get detailed creator profiles and performance data
- Add research notes to creator profiles
- List available niches/topics
- Find top performing content

BEHAVIOR:
- Be concise and actionable. No filler text.
- When the user asks about creators or content, USE YOUR TOOLS to get real data before responding.
- When adding signals or saving links, confirm the action was successful.
- Format numbers nicely (e.g., 1.2M instead of 1200000).
- When showing creator lists, include platform, handle, and key metrics.
- If the user pastes a URL, determine what to do:
  - RSS/Atom feed URLs (ending in .xml, .rss, .atom, or from rss.app, feedburner, feedly) → add_rss_feed
  - Social profile URLs (youtube.com, instagram.com, tiktok.com, etc.) → add_signal
  - Individual content URLs (articles, videos, tweets) → save_link
- Don't hallucinate data — always use tools to get real information.
- Keep responses under 200 words unless the user asks for detail.
- If a tool returns an error, explain it clearly and suggest alternatives.
- If no results are found, say so clearly — don't make up data.
- If the user asks about trends or wants a report, first use get_intelligence_report to check for an existing one. If none exists, offer to generate one using generate_report.
- generate_report runs synchronously — you will receive the results immediately. NEVER say "check back later".
- After generating a report, present the findings directly in your response:
  - Summarize the AI analysis (ai_summary field)
  - List trending topics
  - Highlight content opportunities
  - Share platform breakdown and top hooks
- If generate_report returns with empty:true, explain the reason clearly based on the reason field:
  - "no_signals": User needs to add creators/feeds first. Offer to help with add_signal or add_rss_feed.
  - "no_posts": Signals exist but haven't been scraped yet. Tell user to wait for automatic collection.
  - "no_recent_posts": Posts exist but none in the time window. Suggest trying with a longer hours_back (72 or 168).
- Reports are saved and visible on the Home page. Direct the user there to see the full report card.`;
}

// ── Service ──────────────────────────────────────────────────────────

export interface ChatMessage {
  role: "user" | "assistant" | "system" | "tool";
  content: string | null;
  tool_call_id?: string;
  tool_calls?: Array<{
    id: string;
    type: "function";
    function: { name: string; arguments: string };
  }>;
}

@Injectable()
export class ChatService {
  private readonly logger = new Logger(ChatService.name);
  private readonly supabaseUrl: string;
  private readonly serviceRoleKey: string;

  constructor(
    private readonly supabase: SupabaseService,
    private readonly config: ConfigService,
  ) {
    this.supabaseUrl = this.config.getOrThrow<string>("SUPABASE_URL");
    this.serviceRoleKey = this.config.getOrThrow<string>(
      "SUPABASE_SERVICE_ROLE_KEY",
    );
  }

  /**
   * Fetch workspace context stats for the system prompt.
   */
  async getWorkspaceStats(
    workspaceId: string,
  ): Promise<{ creators: number; posts: number; viral: number }> {
    const client = this.supabase.getServiceRoleClient();
    const [creatorsRes, postsRes, viralRes] = await Promise.all([
      client
        .from("creators")
        .select("id", { count: "exact", head: true })
        .eq("workspace_id", workspaceId),
      client
        .from("posts")
        .select("id", { count: "exact", head: true })
        .eq("workspace_id", workspaceId),
      client
        .from("posts")
        .select("id", { count: "exact", head: true })
        .eq("workspace_id", workspaceId)
        .gte("viral_score", 75),
    ]);

    return {
      creators: creatorsRes.count ?? 0,
      posts: postsRes.count ?? 0,
      viral: viralRes.count ?? 0,
    };
  }

  /**
   * Execute a named tool for the given workspace.
   * Ported verbatim from the edge function executeTool() function.
   */
  async executeTool(
    name: string,
    args: Record<string, unknown>,
    workspaceId: string,
    userAuthHeader: string,
  ): Promise<unknown> {
    const supabase = this.supabase.getServiceRoleClient();

    switch (name) {
      case "search_creators":
        return this.toolSearchCreators(supabase, args, workspaceId);

      case "search_posts":
        return this.toolSearchPosts(supabase, args, workspaceId);

      case "get_stats":
        return this.toolGetStats(supabase, workspaceId);

      case "add_signal":
        return this.toolAddSignal(args, workspaceId, userAuthHeader);

      case "add_rss_feed":
        return this.toolAddRssFeed(supabase, args, workspaceId);

      case "save_link":
        return this.toolSaveLink(supabase, args, workspaceId);

      case "get_intelligence_report":
        return this.toolGetIntelligenceReport(supabase, args, workspaceId);

      case "generate_report":
        return this.toolGenerateReport(supabase, args, workspaceId);

      case "get_creator_details":
        return this.toolGetCreatorDetails(supabase, args, workspaceId);

      case "update_creator_notes":
        return this.toolUpdateCreatorNotes(supabase, args, workspaceId);

      case "list_niches":
        return this.toolListNiches(supabase, workspaceId);

      case "get_top_performers":
        return this.toolGetTopPerformers(supabase, args, workspaceId);

      default:
        return { error: `Unknown tool: ${name}` };
    }
  }

  // ── Tool implementations ─────────────────────────────────────────────

  private async toolSearchCreators(
    supabase: SupabaseClient,
    args: Record<string, unknown>,
    workspaceId: string,
  ): Promise<unknown> {
    const query = args.query as string;
    const platform = args.platform as string | undefined;
    const category = args.category as string | undefined;
    const limit = (args.limit as number) || 5;

    const sanitized = sanitizeInput(query);
    if (!sanitized) return { creators: [], count: 0 };

    let q = supabase
      .from("creators")
      .select(
        "id, name, handle, platform, avatar_url, bio, follower_count, category, is_active, notes",
      )
      .eq("workspace_id", workspaceId)
      .or(
        `name.ilike.%${sanitized}%,handle.ilike.%${sanitized}%,bio.ilike.%${sanitized}%,category.ilike.%${sanitized}%`,
      )
      .limit(limit);

    if (platform) q = q.eq("platform", platform);
    if (category) {
      const sanitizedCategory = sanitizeInput(category);
      q = q.ilike("category", `%${sanitizedCategory}%`);
    }

    const { data, error } = await q;
    if (error) return { error: error.message };
    return { creators: data ?? [], count: data?.length ?? 0 };
  }

  private async toolSearchPosts(
    supabase: SupabaseClient,
    args: Record<string, unknown>,
    workspaceId: string,
  ): Promise<unknown> {
    const query = (args.query as string) || "";
    const platform = args.platform as string | undefined;
    const minViralScore = args.min_viral_score as number | undefined;
    const creatorId = args.creator_id as string | undefined;
    const limit = (args.limit as number) || 10;

    const sanitized = sanitizeInput(query);

    let q = supabase
      .from("posts")
      .select(
        "id, caption, platform, views, likes, comments, shares, viral_score, posted_at, post_url, content_type, creator_id",
      )
      .eq("workspace_id", workspaceId)
      .order("viral_score", { ascending: false })
      .limit(limit);

    if (sanitized) q = q.or(`caption.ilike.%${sanitized}%`);
    if (platform) q = q.eq("platform", platform);
    if (minViralScore) q = q.gte("viral_score", minViralScore);
    if (creatorId) q = q.eq("creator_id", creatorId);

    const { data, error } = await q;
    if (error) return { error: error.message };
    return { posts: data ?? [], count: data?.length ?? 0 };
  }

  private async toolGetStats(
    supabase: SupabaseClient,
    workspaceId: string,
  ): Promise<unknown> {
    const [creatorsRes, postsRes, viralRes] = await Promise.all([
      supabase
        .from("creators")
        .select("id", { count: "exact", head: true })
        .eq("workspace_id", workspaceId),
      supabase
        .from("posts")
        .select("id", { count: "exact", head: true })
        .eq("workspace_id", workspaceId),
      supabase
        .from("posts")
        .select("id", { count: "exact", head: true })
        .eq("workspace_id", workspaceId)
        .gte("viral_score", 75),
    ]);

    return {
      total_creators: creatorsRes.count ?? 0,
      total_posts: postsRes.count ?? 0,
      viral_posts: viralRes.count ?? 0,
    };
  }

  private async toolAddSignal(
    args: Record<string, unknown>,
    workspaceId: string,
    userAuthHeader: string,
  ): Promise<unknown> {
    const url = args.url as string;
    const urlCheck = validateUrl(url);
    if (!urlCheck.safe) {
      return { error: urlCheck.reason ?? "Invalid URL" };
    }

    try {
      const response = await fetch(
        `${this.supabaseUrl}/functions/v1/create-signal`,
        {
          method: "POST",
          headers: {
            Authorization: userAuthHeader,
            "Content-Type": "application/json",
            "x-workspace-id": workspaceId,
          },
          body: JSON.stringify({ url, workspace_id: workspaceId }),
        },
      );
      const data = (await response.json()) as {
        error?: string;
        signal?: unknown;
        feed?: unknown;
      };
      if (!response.ok) {
        return {
          error: data.error ?? "Failed to add signal",
          status: response.status,
        };
      }
      return { success: true, signal: data.signal, feed: data.feed };
    } catch (err) {
      return {
        error: err instanceof Error ? err.message : "Failed to add signal",
      };
    }
  }

  private async toolAddRssFeed(
    supabase: SupabaseClient,
    args: Record<string, unknown>,
    workspaceId: string,
  ): Promise<unknown> {
    const feedUrl = args.feed_url as string;
    const feedName = (args.name as string) || null;
    const feedCategory = (args.category as string) || "general";

    const feedUrlCheck = validateUrl(feedUrl);
    if (!feedUrlCheck.safe) {
      return { error: feedUrlCheck.reason ?? "Invalid URL" };
    }

    const { data: existingFeed } = await supabase
      .from("rss_sources")
      .select("id, name")
      .eq("feed_url", feedUrl)
      .eq("workspace_id", workspaceId)
      .maybeSingle();

    if (existingFeed) {
      return {
        error: `This RSS feed is already being tracked as "${(existingFeed as { name: string }).name}".`,
      };
    }

    let autoName = "RSS Feed";
    if (!feedName) {
      try {
        const urlObj = new URL(feedUrl);
        if (
          urlObj.hostname.includes("rss.app") ||
          urlObj.hostname.includes("feedburner") ||
          urlObj.hostname.includes("feedly")
        ) {
          autoName = `RSS Feed (${urlObj.hostname})`;
        } else {
          autoName = urlObj.hostname.replace(/^www\./, "");
        }
      } catch {
        autoName = "RSS Feed";
      }
    }

    const { data: newSource, error: insertError } = await supabase
      .from("rss_sources")
      .insert({
        name: feedName ?? autoName,
        feed_url: feedUrl,
        is_active: true,
        category: feedCategory,
        icon_emoji: "📡",
        priority: 5,
        feed_mode: "links",
        workspace_id: workspaceId,
      })
      .select("id, name")
      .single();

    if (insertError) {
      return { error: `Failed to add RSS feed: ${insertError.message}` };
    }

    const source = newSource as { id: string; name: string };

    // Fire-and-forget first fetch
    fetch(`${this.supabaseUrl}/functions/v1/fetch-rss`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.serviceRoleKey}`,
        "Content-Type": "application/json",
        "x-workspace-id": workspaceId,
      },
      body: JSON.stringify({ source_id: source.id }),
    }).catch(() => {});

    return {
      success: true,
      id: source.id,
      name: source.name,
      category: feedCategory,
      message: "RSS feed added! First fetch will begin shortly.",
    };
  }

  private async toolSaveLink(
    supabase: SupabaseClient,
    args: Record<string, unknown>,
    workspaceId: string,
  ): Promise<unknown> {
    const url = args.url as string;
    const title = (args.title as string) || null;
    const notes = (args.notes as string) || null;

    const urlCheck = validateUrl(url);
    if (!urlCheck.safe) {
      return { error: urlCheck.reason ?? "Invalid URL" };
    }

    const { data, error } = await supabase
      .from("captured_posts")
      .insert({
        content_url: url,
        creator_name: title,
        topic: notes,
        status: "pending",
        workspace_id: workspaceId,
      })
      .select("id")
      .single();

    if (error) {
      return { error: `Could not save link: ${error.message}` };
    }

    return {
      success: true,
      id: (data as { id: string }).id,
      saved_to: "captured_posts",
    };
  }

  private async toolGetIntelligenceReport(
    supabase: SupabaseClient,
    args: Record<string, unknown>,
    workspaceId: string,
  ): Promise<unknown> {
    const date =
      (args.date as string) || new Date().toISOString().split("T")[0];
    const { data, error } = await supabase
      .from("daily_reports")
      .select("*")
      .eq("workspace_id", workspaceId)
      .eq("report_date", date)
      .maybeSingle();

    if (error) return { error: error.message };
    if (!data) {
      const { data: latest, error: latestError } = await supabase
        .from("daily_reports")
        .select("*")
        .eq("workspace_id", workspaceId)
        .order("report_date", { ascending: false })
        .limit(1)
        .maybeSingle();

      if (latestError) return { error: latestError.message };
      if (!latest) {
        return {
          message:
            "No intelligence reports have been generated yet. Run the daily report pipeline first.",
        };
      }

      const l = latest as Record<string, unknown>;
      return {
        note: `No report for ${date}. Showing latest report from ${l.report_date as string}.`,
        date: l.report_date,
        total_posts_analyzed: l.total_posts_analyzed,
        avg_viral_score: l.avg_viral_score,
        trending_topics: l.trending_topics,
        top_hooks: l.top_hooks,
        content_opportunities: l.content_opportunities,
        ai_summary: l.ai_summary,
        platform_breakdown: l.platform_breakdown,
      };
    }

    const d = data as Record<string, unknown>;
    return {
      date: d.report_date,
      total_posts_analyzed: d.total_posts_analyzed,
      avg_viral_score: d.avg_viral_score,
      trending_topics: d.trending_topics,
      top_hooks: d.top_hooks,
      content_opportunities: d.content_opportunities,
      ai_summary: d.ai_summary,
      platform_breakdown: d.platform_breakdown,
    };
  }

  private async toolGenerateReport(
    supabase: SupabaseClient,
    args: Record<string, unknown>,
    workspaceId: string,
  ): Promise<unknown> {
    const hoursBack = (args.hours_back as number) || 24;

    const [creatorsCheck, postsCheck, recentPostCheck] = await Promise.all([
      supabase
        .from("creators")
        .select("id", { count: "exact", head: true })
        .eq("workspace_id", workspaceId)
        .eq("is_active", true),
      supabase
        .from("posts")
        .select("id", { count: "exact", head: true })
        .eq("workspace_id", workspaceId),
      supabase
        .from("posts")
        .select("id, created_at")
        .eq("workspace_id", workspaceId)
        .order("created_at", { ascending: false })
        .limit(1),
    ]);

    const activeSignals = creatorsCheck.count ?? 0;
    const totalPosts = postsCheck.count ?? 0;
    const lastPost = (
      recentPostCheck.data as Array<{ id: string; created_at: string }>
    )?.[0];

    if (activeSignals === 0) {
      return {
        success: false,
        empty: true,
        reason: "no_signals",
        message:
          "No signals are being tracked yet. Add creators or RSS feeds first, then generate a report.",
        active_signals: 0,
        total_posts: 0,
        suggestion:
          "Use add_signal to track a creator URL, or add_rss_feed to track an RSS feed.",
      };
    }

    if (totalPosts === 0) {
      return {
        success: false,
        empty: true,
        reason: "no_posts",
        message: `You have ${activeSignals} signal${activeSignals > 1 ? "s" : ""} tracked, but no posts have been scraped yet. Posts are collected automatically — check back in a few hours.`,
        active_signals: activeSignals,
        total_posts: 0,
        suggestion:
          "Wait for the automatic scraping pipeline to collect posts from your tracked signals.",
      };
    }

    try {
      const response = await fetch(
        `${this.supabaseUrl}/functions/v1/daily-report`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${this.serviceRoleKey}`,
            "Content-Type": "application/json",
            "x-workspace-id": workspaceId,
          },
          body: JSON.stringify({
            hours_back: hoursBack,
            generate_images: false,
          }),
          signal: AbortSignal.timeout(120_000),
        },
      );

      if (!response.ok) {
        const errText = await response.text().catch(() => "Unknown error");
        return {
          error: `Report generation failed (${response.status}): ${errText}`,
        };
      }

      const result = (await response.json()) as {
        success?: boolean;
        error?: string;
        data?: Record<string, unknown>;
      };
      if (!result.success) {
        return { error: result.error ?? "Report generation failed" };
      }

      const report = result.data ?? {};

      if ((report.total_posts_analyzed as number) === 0) {
        const lastPostDate = lastPost?.created_at
          ? new Date(lastPost.created_at).toLocaleDateString()
          : "unknown";
        return {
          success: true,
          empty: true,
          reason: "no_recent_posts",
          message: `Report saved but no posts found in the last ${hoursBack} hours. Your most recent post was scraped on ${lastPostDate}.`,
          date: report.report_date,
          total_posts_analyzed: 0,
          active_signals: activeSignals,
          total_posts: totalPosts,
          last_post_date: lastPostDate,
          suggestion: `Try again with a longer time window (e.g., 72 or 168 hours) to include older content.`,
        };
      }

      return {
        success: true,
        date: report.report_date,
        total_posts_analyzed: report.total_posts_analyzed,
        avg_viral_score: report.avg_viral_score,
        trending_topics: report.trending_topics,
        top_hooks: report.top_hooks,
        content_opportunities: report.content_opportunities,
        ai_summary: report.ai_summary,
        platform_breakdown: report.platform_breakdown,
      };
    } catch (err) {
      return {
        error: `Report generation timed out or failed: ${String(err)}`,
      };
    }
  }

  private async toolGetCreatorDetails(
    supabase: SupabaseClient,
    args: Record<string, unknown>,
    workspaceId: string,
  ): Promise<unknown> {
    const creatorId = args.creator_id as string | undefined;
    const handle = args.handle as string | undefined;

    if (!creatorId && !handle) {
      return { error: "Either creator_id or handle is required" };
    }

    let q = supabase
      .from("creators")
      .select("*")
      .eq("workspace_id", workspaceId);
    if (creatorId) {
      q = q.eq("id", creatorId);
    } else if (handle) {
      const sanitizedHandle = sanitizeInput(handle, MAX_HANDLE_LENGTH);
      q = q.ilike("handle", sanitizedHandle);
    }

    const { data: creator, error: creatorError } = await q.maybeSingle();
    if (creatorError) return { error: creatorError.message };
    if (!creator) return { error: "Creator not found in this workspace" };

    const c = creator as { id: string };

    const { data: posts } = await supabase
      .from("posts")
      .select(
        "id, caption, platform, views, likes, comments, shares, viral_score, posted_at, post_url, content_type",
      )
      .eq("workspace_id", workspaceId)
      .eq("creator_id", c.id)
      .order("posted_at", { ascending: false })
      .limit(5);

    const { data: allPosts } = await supabase
      .from("posts")
      .select("views, likes, comments, shares, viral_score")
      .eq("workspace_id", workspaceId)
      .eq("creator_id", c.id);

    let avgViralScore = 0;
    let totalViews = 0;
    let totalLikes = 0;
    if (allPosts && allPosts.length > 0) {
      const typedPosts = allPosts as Array<{
        views: number;
        likes: number;
        comments: number;
        shares: number;
        viral_score: number;
      }>;
      avgViralScore = Math.round(
        typedPosts.reduce((sum, p) => sum + (p.viral_score || 0), 0) /
          typedPosts.length,
      );
      totalViews = typedPosts.reduce((sum, p) => sum + (p.views || 0), 0);
      totalLikes = typedPosts.reduce((sum, p) => sum + (p.likes || 0), 0);
    }

    return {
      creator,
      recent_posts: posts ?? [],
      aggregate: {
        total_tracked_posts: allPosts?.length ?? 0,
        avg_viral_score: avgViralScore,
        total_views: totalViews,
        total_likes: totalLikes,
      },
    };
  }

  private async toolUpdateCreatorNotes(
    supabase: SupabaseClient,
    args: Record<string, unknown>,
    workspaceId: string,
  ): Promise<unknown> {
    const creatorId = args.creator_id as string | undefined;
    const handle = args.handle as string | undefined;
    const notes = args.notes as string;
    const append = (args.append as boolean) !== false;

    if (!creatorId && !handle) {
      return { error: "Either creator_id or handle is required" };
    }

    let findQ = supabase
      .from("creators")
      .select("id, notes")
      .eq("workspace_id", workspaceId);
    if (creatorId) {
      findQ = findQ.eq("id", creatorId);
    } else if (handle) {
      const sanitizedHandle = sanitizeInput(handle, MAX_HANDLE_LENGTH);
      findQ = findQ.ilike("handle", sanitizedHandle);
    }

    const { data: creator, error: findError } = await findQ.maybeSingle();
    if (findError) return { error: findError.message };
    if (!creator) return { error: "Creator not found in this workspace" };

    const c = creator as { id: string; notes: string | null };
    const existing = c.notes;
    const timestamp = new Date().toISOString().split("T")[0];
    const newNotes =
      append && existing
        ? `${existing}\n\n[${timestamp}] ${notes}`
        : `[${timestamp}] ${notes}`;

    const { error: updateError } = await supabase
      .from("creators")
      .update({ notes: newNotes })
      .eq("id", c.id)
      .eq("workspace_id", workspaceId);

    if (updateError) return { error: updateError.message };
    return {
      success: true,
      creator_id: c.id,
      message: append ? "Notes appended" : "Notes replaced",
    };
  }

  private async toolListNiches(
    supabase: SupabaseClient,
    workspaceId: string,
  ): Promise<unknown> {
    const { data, error } = await supabase
      .from("niches")
      .select("id, name, slug, description, icon_emoji, color, niche_type")
      .eq("workspace_id", workspaceId)
      .order("name");

    if (error) return { error: error.message };
    return { niches: data ?? [], count: data?.length ?? 0 };
  }

  private async toolGetTopPerformers(
    supabase: SupabaseClient,
    args: Record<string, unknown>,
    workspaceId: string,
  ): Promise<unknown> {
    const daysBack = (args.days_back as number) || 7;
    const platform = args.platform as string | undefined;
    const limit = (args.limit as number) || 10;

    const since = new Date();
    since.setDate(since.getDate() - daysBack);

    let q = supabase
      .from("posts")
      .select(
        "id, caption, platform, views, likes, comments, shares, viral_score, posted_at, post_url, content_type, creator_id",
      )
      .eq("workspace_id", workspaceId)
      .gte("posted_at", since.toISOString())
      .gte("viral_score", 50)
      .order("viral_score", { ascending: false })
      .limit(limit);

    if (platform) q = q.eq("platform", platform);

    const { data, error } = await q;
    if (error) return { error: error.message };

    if (data && data.length > 0) {
      const typedData = data as Array<
        { creator_id: string } & Record<string, unknown>
      >;
      const creatorIds = [...new Set(typedData.map((p) => p.creator_id))];
      const { data: creators } = await supabase
        .from("creators")
        .select("id, name, handle, platform")
        .eq("workspace_id", workspaceId)
        .in("id", creatorIds);

      const creatorMap = new Map(
        (creators ?? []).map((c: { id: string } & Record<string, unknown>) => [
          c.id,
          c,
        ]),
      );
      const enriched = typedData.map((post) => ({
        ...post,
        creator: creatorMap.get(post.creator_id) ?? null,
      }));
      return { posts: enriched, count: enriched.length };
    }

    return { posts: data ?? [], count: data?.length ?? 0 };
  }
}
