/**
 * Credit utilities for workspace plan gating.
 * Ported from supabase/functions/_shared/creditUtils.ts for Node.js/NestJS.
 * Uses SupabaseClient directly — caller provides the service-role client.
 */

import type { SupabaseClient } from "@supabase/supabase-js";

export type CreditType = "analysis" | "report" | "feed_fetch" | "api_call";
export type PlanTier =
  | "free"
  | "operator"
  | "analyst"
  | "starter"
  | "pro"
  | "business"
  | "enterprise";

export async function getWorkspaceOwnerId(
  supabase: SupabaseClient,
  workspaceId: string,
): Promise<string | null> {
  const { data, error } = await supabase
    .from("workspaces")
    .select("owner_id")
    .eq("id", workspaceId)
    .single();

  if (error || !data?.owner_id) return null;
  return data.owner_id as string;
}

export async function getWorkspacePlanTier(
  supabase: SupabaseClient,
  workspaceId: string,
): Promise<PlanTier> {
  const ownerId = await getWorkspaceOwnerId(supabase, workspaceId);
  if (!ownerId) return "free";

  const { data, error } = await supabase.rpc("get_user_subscription", {
    p_user_id: ownerId,
  });
  if (error) return "free";

  const row = Array.isArray(data) ? data[0] : data;
  return ((row as Record<string, unknown>)?.plan_slug as PlanTier) || "free";
}

/**
 * W14 (M03 §6.8): a FounderOS workspace runs on the `fos_internal` plan. Its
 * credits never move: consumeCredit allows and writes nothing, because the
 * Go ledger (fos_usage_events, fed by usage_outbox) is the only ledger.
 */
export async function isFounderOSWorkspace(supabase: SupabaseClient, workspaceId: string): Promise<boolean> {
  const { data, error } = await supabase.from("workspaces").select("settings").eq("id", workspaceId).single();
  if (error || !data) return false;
  const settings = (data as { settings?: Record<string, unknown> | null }).settings ?? {};
  return typeof settings["founderos_workspace_id"] === "string" || settings["plan"] === "fos_internal";
}

export async function consumeCredit(
  supabase: SupabaseClient,
  workspaceId: string,
  creditType: CreditType,
  amount: number = 1,
  description?: string,
  referenceId?: string,
): Promise<{ allowed: boolean; error?: string }> {
  if (await isFounderOSWorkspace(supabase, workspaceId)) return { allowed: true };
  const ownerId = await getWorkspaceOwnerId(supabase, workspaceId);
  if (!ownerId) {
    return { allowed: false, error: "Workspace owner not found" };
  }

  const { data: allowed, error } = await supabase.rpc(
    "check_and_consume_credit",
    {
      p_user_id: ownerId,
      p_credit_type: creditType,
      p_amount: amount,
      p_workspace_id: workspaceId,
      p_description: description ?? null,
      p_reference_id: referenceId ?? null,
    },
  );

  if (error) {
    return { allowed: false, error: error.message };
  }

  return { allowed: !!allowed };
}

export async function getCreditBalance(
  supabase: SupabaseClient,
  workspaceId: string,
  creditType: CreditType,
): Promise<{
  limit: number;
  used: number;
  remaining: number;
  plan: PlanTier;
}> {
  const ownerId = await getWorkspaceOwnerId(supabase, workspaceId);
  if (!ownerId) {
    return { limit: 0, used: 0, remaining: 0, plan: "free" };
  }

  const { data, error } = await supabase.rpc("get_credit_balance", {
    p_user_id: ownerId,
    p_credit_type: creditType,
  });
  if (error) return { limit: 0, used: 0, remaining: 0, plan: "free" };

  const row = Array.isArray(data) ? data[0] : (data as Record<string, unknown>);
  return {
    limit: (row?.credit_limit as number) ?? 0,
    used: (row?.credits_used as number) ?? 0,
    remaining: (row?.credits_remaining as number) ?? 0,
    plan: (row?.plan_slug as PlanTier) || "free",
  };
}

export function isFullAnalysisTier(tier: PlanTier): boolean {
  return ["operator", "analyst", "pro", "business", "enterprise"].includes(
    tier,
  );
}

const POSTS_PER_SCRAPE_LIMITS: Record<string, number> = {
  free: 15,
  starter: 30,
  operator: 30,
  pro: 50,
  business: 100,
  analyst: 100,
  enterprise: 500,
};

export interface WorkspacePlanLimits {
  plan: PlanTier;
  maxSignals: number;
  maxFeeds: number;
  maxPostsPerScrape: number;
  minRefreshInterval: string;
  analysisCreditLimit: number;
}

export async function getWorkspacePlanLimits(
  supabase: SupabaseClient,
  workspaceId: string,
): Promise<WorkspacePlanLimits> {
  const ownerId = await getWorkspaceOwnerId(supabase, workspaceId);
  if (!ownerId) {
    return {
      plan: "free",
      maxSignals: 5,
      maxFeeds: 25,
      maxPostsPerScrape: 15,
      minRefreshInterval: "24h",
      analysisCreditLimit: 100,
    };
  }

  const { data, error } = await supabase.rpc("get_user_subscription", {
    p_user_id: ownerId,
  });

  if (error || !data) {
    return {
      plan: "free",
      maxSignals: 5,
      maxFeeds: 25,
      maxPostsPerScrape: 15,
      minRefreshInterval: "24h",
      analysisCreditLimit: 100,
    };
  }

  const row = (Array.isArray(data) ? data[0] : data) as Record<string, unknown>;
  const planSlug = (row?.plan_slug as string) || "free";

  return {
    plan: planSlug as PlanTier,
    maxSignals: (row?.max_signals as number) ?? 5,
    maxFeeds: (row?.max_feeds as number) ?? 25,
    maxPostsPerScrape: POSTS_PER_SCRAPE_LIMITS[planSlug] ?? 15,
    minRefreshInterval: (row?.min_refresh_interval as string) ?? "24h",
    analysisCreditLimit: (row?.analysis_credits_monthly as number) ?? 100,
  };
}
