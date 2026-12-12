import { useEffect, useState } from 'react';
import { useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query';
import { useSession } from '@/lib/session';
import { membersQuery } from '@/modules/settings/api';
import {
  billingQuery,
  breakdownQuery,
  budgetsQuery,
  creditsQuery,
  eventsQuery,
  invoicesQuery,
  llmQuery,
  seriesQuery,
  summaryQuery,
  usageKeys,
  type Dim,
  type Filters,
  type PeriodKind,
  type PeriodParams,
} from './api';
import { SAMPLE } from './sample';

/**
 * The M11 hooks (M11-U01). Keys start with 'usage', so the `usage` topic
 * refreshes them; `useFollowCompute` adds the `compute` topic, since a
 * machine starting or stopping changes the burn and the hours left.
 * `sample` serves the invented figures of ?sample=1 without a request.
 */
export type UsageSearch = {
  period?: PeriodKind;
  at?: string;
  sample?: 1;
  window?: '7d' | '30d';
  raw?: 'rows' | 'sources';
};

export function periodOf(s: UsageSearch): PeriodParams {
  const p: PeriodParams = {};
  if (s.period) p.period = s.period;
  if (s.at) p.at = s.at;
  return p;
}

/** The real query, or (with ?sample=1) the fixture under its own key, never fetched. */
function pick<T>(sample: boolean | undefined, real: { queryKey: readonly unknown[]; queryFn?: unknown }, fixture: () => T) {
  return {
    queryKey: (sample ? ['usage-sample', ...real.queryKey] : real.queryKey) as readonly unknown[],
    queryFn: (sample ? () => Promise.resolve(fixture()) : real.queryFn) as () => Promise<T>,
    staleTime: sample ? Infinity : undefined,
  };
}

export function useUsageSummary(s: UsageSearch) {
  const p = periodOf(s);
  return useQuery(pick(!!s.sample, summaryQuery(p), () => SAMPLE.summary(p.period ?? 'month')));
}

export function useBreakdown(s: UsageSearch, by: Dim, f: Filters = {}) {
  const p = periodOf(s);
  return useQuery(pick(!!s.sample, breakdownQuery(p, by, f), () => SAMPLE.breakdown(p.period ?? 'month', by)));
}

export function useSeries(s: UsageSearch, by: 'kind' | 'module' = 'kind') {
  const p = periodOf(s);
  return useQuery(pick(!!s.sample, seriesQuery(p, by), () => SAMPLE.series(p.period ?? 'month')));
}

export function useEvents(s: UsageSearch, f: Filters = {}, cursor: string | null = null) {
  const p = periodOf(s);
  return useQuery(pick(!!s.sample, eventsQuery(p, f, cursor), () => SAMPLE.events()));
}

export function useLLM(s: UsageSearch, by: 'model' | 'agent' | 'module' | 'person' = 'model') {
  const p = periodOf(s);
  return useQuery(pick(!!s.sample, llmQuery(p, by), () => SAMPLE.llm(p.period ?? 'month')));
}

export function useBudgets(sample?: boolean) {
  return useQuery(pick(sample, budgetsQuery, () => SAMPLE.budgets()));
}

export function useCredits(sample?: boolean, enabled = true) {
  return useQuery({
    ...pick(sample, creditsQuery, () => SAMPLE.credits()),
    enabled,
  });
}

export function useBilling(sample?: boolean, enabled = true) {
  return useQuery({
    ...pick(sample, billingQuery, () => SAMPLE.billing()),
    enabled,
  });
}

export function useInvoices(sample?: boolean, enabled = true) {
  return useQuery({
    ...pick(sample, invoicesQuery, () => SAMPLE.invoices()),
    enabled,
  });
}

/**
 * The `compute` topic for Usage: when a Compute query refetches after an
 * event (the compute summary, which the Credits and Overview screens read),
 * the usage queries refetch too.
 */
export function useFollowCompute() {
  const qc = useQueryClient();
  useEffect(() => {
    let t: ReturnType<typeof setTimeout> | null = null;
    const off = qc.getQueryCache().subscribe((e) => {
      if (e.type !== 'updated' || e.action.type !== 'success' || e.query.queryKey[0] !== 'compute') return;
      if (t) clearTimeout(t);
      t = setTimeout(() => void qc.invalidateQueries({ queryKey: usageKeys.all }), 250);
    });
    return () => {
      off();
      if (t) clearTimeout(t);
    };
  }, [qc]);
}

export type Role = 'owner' | 'admin' | 'manager' | 'member';
const RANK: Record<Role, number> = {
  owner: 4,
  admin: 3,
  manager: 2,
  member: 1,
};

/** The viewer's role here (§5.1; the server enforces it, the UI explains). */
export function useMyRole(): Role | null {
  const session = useSession();
  const members = useQuery(membersQuery);
  const r = members.data?.find((m) => m.user_id === session.data?.user.id)?.role;
  return r === 'owner' || r === 'admin' || r === 'manager' || r === 'member' ? r : null;
}

export function atLeast(r: Role | null, min: Role): boolean {
  return !!r && RANK[r] >= RANK[min];
}

/** The current time, ticking every ms. */
export function useNow(ms = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

/** A query's honest view state (§3 States). */
export function viewState(q: UseQueryResult<unknown>): 'loading' | 'error' | 'ready' {
  return q.isLoading ? 'loading' : q.isError ? 'error' : 'ready';
}
