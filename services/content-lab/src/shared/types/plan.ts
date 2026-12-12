/**
 * Plan and billing type definitions.
 */

export type PlanTier =
  | "free"
  | "operator"
  | "analyst"
  | "starter"
  | "pro"
  | "business"
  | "enterprise";

export type CreditType = "analysis" | "report" | "feed_fetch" | "api_call";

export interface PlanLimits {
  plan: PlanTier;
  maxSignals: number;
  maxFeeds: number;
  maxPostsPerScrape: number;
  minRefreshInterval: string;
  analysisCreditLimit: number;
}

export interface CreditBalance {
  limit: number;
  used: number;
  remaining: number;
  plan: PlanTier;
}

export const FULL_ANALYSIS_TIERS: readonly PlanTier[] = [
  "operator",
  "analyst",
  "pro",
  "business",
  "enterprise",
] as const;

export function isFullAnalysisTier(tier: PlanTier): boolean {
  return FULL_ANALYSIS_TIERS.includes(tier);
}
