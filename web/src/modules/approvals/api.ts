import { queryOptions } from '@tanstack/react-query';
import { api } from '@/api/client';
import type { components } from '@/api/schema';
import { getWorkspaceId } from '@/api/workspace';
import { ApiError, errorBodyMessage, reach } from '@/lib/api-error';

/**
 * Approvals on every screen size (W14-07, spec/v2/workstreams/W14-mobile.md
 * §4.3): the platform's own routes (`/api/v1/fos/approvals/**`), unchanged.
 * The list persists for offline reads (read-only offline: W14-08).
 */
export type Approval = components['schemas']['Approval'];

export const approvalKeys = {
  all: ['approvals'] as const,
  list: ['approvals', 'list'] as const,
  one: (id: string) => ['approvals', 'one', id] as const,
};

function ws() {
  return { 'X-Workspace-ID': getWorkspaceId() ?? '' };
}

async function call<T>(what: string, fn: () => Promise<{ data?: T; error?: unknown; response: Response }>): Promise<T> {
  const { data, error, response } = await reach(fn);
  if (!response.ok) {
    const { message, code } = errorBodyMessage(error);
    throw new ApiError(message ?? `${what} failed (HTTP ${response.status}).`, response.status, code);
  }
  return data as T;
}

/** Pending first (oldest expiry first), then today's decided ones, newest first. */
export function orderApprovals(items: Approval[], now = new Date()): { pending: Approval[]; decided: Approval[] } {
  const startOfDay = new Date(now);
  startOfDay.setHours(0, 0, 0, 0);
  const pending = items.filter((a) => a.status === 'pending').sort((a, b) => a.expires_at.localeCompare(b.expires_at));
  const decided = items
    .filter((a) => a.status !== 'pending' && new Date(a.decided_at ?? a.created_at) >= startOfDay)
    .sort((a, b) => (b.decided_at ?? b.created_at).localeCompare(a.decided_at ?? a.created_at));
  return { pending, decided };
}

export async function fetchApprovals(): Promise<Approval[]> {
  const [pending, rest] = await Promise.all([
    call('Loading approvals', () => api.GET('/api/v1/fos/approvals', { params: { header: ws(), query: { status: 'pending', limit: 100 } } })),
    call('Loading approvals', () => api.GET('/api/v1/fos/approvals', { params: { header: ws(), query: { status: 'all', limit: 50 } } })),
  ]);
  const seen = new Set<string>();
  const out: Approval[] = [];
  for (const a of [...pending.items, ...rest.items]) {
    if (seen.has(a.id)) continue;
    seen.add(a.id);
    out.push(a);
  }
  return out;
}

export const approvalsQuery = queryOptions({
  queryKey: approvalKeys.list,
  queryFn: fetchApprovals,
  meta: { persist: true },
  refetchInterval: 30_000,
});

export const approvalQuery = (id: string) =>
  queryOptions({
    queryKey: approvalKeys.one(id),
    queryFn: () => call('Loading the approval', () => api.GET('/api/v1/fos/approvals/{id}', { params: { header: ws(), path: { id } } })),
    meta: { persist: true },
  });

/**
 * Decide once. The key is made when the screen opens, so a double tap, or a
 * retry after a lost answer, replays the first decision (platform/handlers.go
 * takes Idempotency-Key on both routes).
 */
export function decide(id: string, decision: 'approve' | 'reject', key: string, reason?: string): Promise<Approval> {
  const header = { ...ws(), 'Idempotency-Key': key };
  return decision === 'approve'
    ? call('Approving', () => api.POST('/api/v1/fos/approvals/{id}/approve', { params: { header, path: { id } }, body: {} }))
    : call('Rejecting', () => api.POST('/api/v1/fos/approvals/{id}/reject', { params: { header, path: { id } }, body: reason ? { reason } : {} }));
}

/** "About $0.42", or "Cost not given" when the estimate is null: never a guessed number (master rule 6). */
export function costLine(estimateCents: number | null | undefined): string {
  if (estimateCents == null || !Number.isFinite(estimateCents)) return 'Cost not given';
  const dollars = estimateCents / 100;
  return `About $${dollars.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function pendingCount(items: Approval[] | undefined): number {
  return (items ?? []).filter((a) => a.status === 'pending' && a.can_decide).length;
}
