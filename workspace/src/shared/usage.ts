export type UsageWindow = { id?: string; label: string; usedPercent: number; resetsAt: string | null };

export type UsagePlan = {
  provider: string;
  source?: 'device' | 'profile' | 'paradev';
  label: string;
  account: string | null;
  plan: string | null;
  /** Paradev's default account or the active CLI account when no match was found. */
  active: boolean;
  loginActive?: boolean;
  status: 'ok' | 'unavailable' | 'expired' | 'offline' | 'stale' | 'signed_out';
  windows: UsageWindow[];
  capturedAt: string | null;
};

/** An explicit CLI login wins over Paradev's default for new agents. */
export function activeLogins(plans: UsagePlan[]) {
  return plans.filter(p => p.source === 'paradev' ? p.loginActive : p.active);
}

export type UsageDay = {
  day: string;
  in: number;
  out: number;
  cacheRead: number;
  cacheWrite: number;
  costUsd: number | null;
};

/** A provider's daily totals cover all reporting machines, once across all accounts. */
export type UsageHistory = { provider: string; days: UsageDay[] };

export type UsageRange = 7 | 30 | 90;
type LocalAmount = { tokens: number; usd: number };
export type LocalHistory = {
  days: UsageRange;
  buckets: { day: string; agents: Record<string, LocalAmount> }[];
  models?: (LocalAmount & { agent: string; model: string; approximate: boolean })[];
  projects?: (LocalAmount & { project: string })[];
  totals: {
    tokens?: number; usd?: number;
    uncachedInput: number; cachedInput: number; cacheWrite: number; output: number;
    cacheSavingsUsd: number; approximate: boolean;
  };
};

export type UsageReport = {
  fetchedAt: string;
  localHistoryAvailable: boolean;
  plans: UsagePlan[];
  history: UsageHistory[];
  machine: { name: string; cores: number; totalBytes: number; freeBytes: number; load: number; uptimeSeconds: number };
  warnings: string[];
};
