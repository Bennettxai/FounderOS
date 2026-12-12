import { Injectable, Logger, ForbiddenException } from "@nestjs/common";
import { SupabaseService } from "../supabase/supabase.service";

// ── Types ────────────────────────────────────────────────────────────────────

export interface Suggestion {
  text: string;
  action_type: "navigate" | "trigger";
  target: string;
  priority: "high" | "medium" | "low";
  icon: string;
}

export interface SuggestionsResponse {
  suggestions: Suggestion[];
}

const PRIORITY_ORDER: Record<string, number> = {
  high: 0,
  medium: 1,
  low: 2,
};

// ── Service ──────────────────────────────────────────────────────────────────

@Injectable()
export class SuggestionsService {
  private readonly logger = new Logger(SuggestionsService.name);

  constructor(private readonly supabase: SupabaseService) {}

  async getSuggestions(
    workspaceId: string,
    userId: string,
  ): Promise<SuggestionsResponse> {
    const db = this.supabase.getServiceRoleClient();

    // Verify workspace membership
    const { data: membership } = await db
      .from("workspace_members")
      .select("role")
      .eq("workspace_id", workspaceId)
      .eq("user_id", userId)
      .maybeSingle();

    if (!membership) {
      throw new ForbiddenException("Not a member of this workspace");
    }

    const suggestions: Suggestion[] = [];
    const now = new Date();

    // Run all condition checks in parallel
    const weekAgo = new Date(
      now.getTime() - 7 * 24 * 60 * 60 * 1000,
    ).toISOString();
    const twoWeeksAgo = new Date(
      now.getTime() - 14 * 24 * 60 * 60 * 1000,
    ).toISOString();
    const threeDaysAgo = new Date(
      now.getTime() - 3 * 24 * 60 * 60 * 1000,
    ).toISOString();

    const [
      staleCreatorsResult,
      viralUnreviewedResult,
      recentPlaybooksResult,
      workspaceBundlesResult,
      availableBundlesResult,
      recentReportResult,
    ] = await Promise.all([
      // 1. Stale signals (not scraped in 7+ days)
      db
        .from("creators")
        .select("id, name, last_scraped_at")
        .eq("workspace_id", workspaceId)
        .eq("is_active", true)
        .or(`last_scraped_at.is.null,last_scraped_at.lt.${weekAgo}`),

      // 2. Viral posts not reviewed
      db
        .from("posts")
        .select("id", { count: "exact", head: true })
        .eq("workspace_id", workspaceId)
        .gte("viral_score", 80)
        .gte("created_at", weekAgo)
        .is("is_top_performer", null),

      // 3. No playbooks in 14+ days
      db
        .from("content_drops")
        .select("id")
        .eq("workspace_id", workspaceId)
        .gte("created_at", twoWeeksAgo)
        .limit(1),

      // 4a. Workspace bundle subscriptions
      db
        .from("bundle_feeds")
        .select("bundle_id")
        .eq("workspace_id", workspaceId),

      // 4b. Available bundles
      db.from("bundles").select("id").limit(20),

      // 5. Recent daily report
      db
        .from("daily_reports")
        .select("id, generated_at")
        .eq("workspace_id", workspaceId)
        .gte("generated_at", threeDaysAgo)
        .order("generated_at", { ascending: false })
        .limit(1),
    ]);

    // 1. Stale signals
    const staleCount = staleCreatorsResult.data?.length || 0;
    if (staleCount > 0) {
      suggestions.push({
        text: `${staleCount} signal${staleCount > 1 ? "s" : ""} haven't been scraped recently \u2014 trigger a scrape`,
        action_type: "trigger",
        target: "scrape-trigger",
        priority: "high",
        icon: "RefreshCw",
      });
    }

    // 2. Viral posts not reviewed
    const viralCount = viralUnreviewedResult.count ?? 0;
    if (viralCount > 0) {
      suggestions.push({
        text: `${viralCount} viral post${viralCount > 1 ? "s" : ""} need your review`,
        action_type: "navigate",
        target: "/signals?filter=viral",
        priority: "high",
        icon: "TrendingUp",
      });
    }

    // 3. No playbooks in 14+ days
    const recentPlaybooks = recentPlaybooksResult.data;
    if (!recentPlaybooks || recentPlaybooks.length === 0) {
      suggestions.push({
        text: "Generate fresh playbooks from recent viral content",
        action_type: "trigger",
        target: "generate-content-drop",
        priority: "medium",
        icon: "Sparkles",
      });
    }

    // 4. Community bundles not subscribed
    const subscribedBundleIds = new Set(
      (workspaceBundlesResult.data || []).map(
        (bf: { bundle_id: string }) => bf.bundle_id,
      ),
    );
    const unsubscribedCount = (availableBundlesResult.data || []).filter(
      (b: { id: string }) => !subscribedBundleIds.has(b.id),
    ).length;

    if (unsubscribedCount > 0) {
      suggestions.push({
        text: `${unsubscribedCount} community feed${unsubscribedCount > 1 ? "s" : ""} match your niche \u2014 check them out`,
        action_type: "navigate",
        target: "/community",
        priority: "medium",
        icon: "Users",
      });
    }

    // 5. Recent daily report available
    const recentReport = recentReportResult.data;
    if (recentReport && recentReport.length > 0) {
      suggestions.push({
        text: "Your latest intelligence report is ready",
        action_type: "navigate",
        target: "/reports",
        priority: "low",
        icon: "FileText",
      });
    }

    // Sort by priority and take top 3
    suggestions.sort(
      (a, b) => PRIORITY_ORDER[a.priority] - PRIORITY_ORDER[b.priority],
    );
    const topSuggestions = suggestions.slice(0, 3);

    this.logger.log(
      `Generated ${topSuggestions.length} suggestions for workspace ${workspaceId}`,
    );

    return { suggestions: topSuggestions };
  }
}
