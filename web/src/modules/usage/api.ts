import { queryOptions } from '@tanstack/react-query';
import { api } from '@/api/client';
import type { components } from '@/api/schema';
import { getWorkspaceId } from '@/api/workspace';
import { ApiError, errorBodyMessage, reach } from '@/lib/api-error';

/**
 * M11 Usage data (spec/modules/M11-usage.md §5), typed from
 * docs/founderos/openapi.yaml. Every key starts with 'usage', so the event
 * stream's `usage` topic refreshes them all.
 */
type S = components['schemas'];
export type Money = S['UsageMoney'];
export type Period = S['UsagePeriod'];
export type Summary = S['UsageSummary'];
export type Breakdown = S['UsageBreakdown'];
export type BreakdownRow = S['UsageBreakdownRow'];
export type Series = S['UsageSeries'];
export type UsageEvent = S['UsageEvent'];
export type EventPage = S['UsageEventPage'];
export type LLM = S['UsageLLM'];
export type Credits = S['UsageCredits'];
export type Owner = S['UsageOwner'];
export type Billing = S['UsageBilling'];
export type Invoice = S['UsageInvoice'];
export type InvoicePage = S['UsageInvoicePage'];
export type BudgetStatus = S['UsageBudgetStatus'];
export type BudgetInput = S['UsageBudgetInput'];
export type BudgetPatch = S['UsageBudgetPatch'];
export type CheckoutConfirm = S['UsageCheckoutConfirm'];

export type PeriodKind = 'day' | 'week' | 'month';
export type Dim = 'agent' | 'computer' | 'module' | 'person' | 'kind' | 'provider' | 'model';
export type Filters = Partial<Record<Dim, string>>;
export type PeriodParams = { period?: PeriodKind; at?: string };

/** A failed Usage call with its status, code, detail and Set up href. */
export class UsageError extends ApiError {
  readonly detail: unknown;
  constructor(message: string, status: number, code?: string, detail?: unknown) {
    super(message, status, code);
    this.name = 'UsageError';
    this.detail = detail;
  }
}

function toError(status: number, body: unknown, what: string): UsageError {
  const { message, code } = errorBodyMessage(body);
  const inner = body && typeof body === 'object' ? (body as { error?: { detail?: unknown } }).error : undefined;
  return new UsageError(message ?? `${what} failed (HTTP ${status}).`, status, code, inner && typeof inner === 'object' ? inner.detail : undefined);
}

type Result<T> = { data?: T; error?: unknown; response: Response };

async function call<T>(what: string, run: () => Promise<Result<T>>): Promise<T> {
  const { data, error, response } = await reach(run);
  if (!response.ok) throw toError(response.status, error, what);
  return data as T;
}

function ws() {
  return { 'X-Workspace-ID': getWorkspaceId() ?? '' };
}

export function newKey(): string {
  return globalThis.crypto?.randomUUID?.() ?? `k-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

const P = '/api/v1/fos/usage' as const;

function filterQuery(f: Filters = {}): Record<string, string> {
  const q: Record<string, string> = {};
  for (const [k, v] of Object.entries(f)) if (v !== undefined) q[`filter[${k}]`] = v;
  return q;
}

export const usageKeys = {
  all: ['usage'] as const,
  summary: (p: PeriodParams) => ['usage', 'summary', p] as const,
  breakdown: (p: PeriodParams, by: Dim, f: Filters) => ['usage', 'breakdown', p, by, f] as const,
  series: (p: PeriodParams, by: 'kind' | 'module') => ['usage', 'series', p, by] as const,
  events: (p: PeriodParams, f: Filters, cursor: string | null) => ['usage', 'events', p, f, cursor] as const,
  llm: (p: PeriodParams, by: string) => ['usage', 'llm', p, by] as const,
  budgets: ['usage', 'budgets'] as const,
  credits: ['usage', 'credits'] as const,
  owner: ['usage', 'owner'] as const,
  billing: ['usage', 'billing'] as const,
  invoices: ['usage', 'invoices'] as const,
};

export const summaryQuery = (p: PeriodParams) =>
  queryOptions({ queryKey: usageKeys.summary(p), queryFn: () => call('Loading spend', () => api.GET(`${P}/summary`, { params: { header: ws(), query: p } })) });

export const breakdownQuery = (p: PeriodParams, by: Dim, f: Filters = {}) =>
  queryOptions({
    queryKey: usageKeys.breakdown(p, by, f),
    queryFn: () => call('Loading the breakdown', () => api.GET(`${P}/breakdown`, { params: { header: ws(), query: { ...p, by, ...filterQuery(f) } } })),
  });

export const seriesQuery = (p: PeriodParams, by: 'kind' | 'module' = 'kind') =>
  queryOptions({ queryKey: usageKeys.series(p, by), queryFn: () => call('Loading spend over time', () => api.GET(`${P}/series`, { params: { header: ws(), query: { ...p, by } } })) });

export const eventsQuery = (p: PeriodParams, f: Filters = {}, cursor: string | null = null) =>
  queryOptions({
    queryKey: usageKeys.events(p, f, cursor),
    queryFn: () => call('Loading events', () => api.GET(`${P}/events`, { params: { header: ws(), query: { ...p, ...filterQuery(f), limit: 50, ...(cursor ? { cursor } : {}) } } })),
  });

export const llmQuery = (p: PeriodParams, by: 'model' | 'agent' | 'module' | 'person' = 'model') =>
  queryOptions({ queryKey: usageKeys.llm(p, by), queryFn: () => call('Loading model use', () => api.GET(`${P}/llm`, { params: { header: ws(), query: { ...p, by } } })) });

export const budgetsQuery = queryOptions({
  queryKey: usageKeys.budgets,
  queryFn: async () => (await call('Loading budgets', () => api.GET(`${P}/budgets`, { params: { header: ws() } }))).items,
});

export const creditsQuery = queryOptions({ queryKey: usageKeys.credits, queryFn: () => call('Loading credits', () => api.GET(`${P}/credits`, { params: { header: ws() } })) });

export const ownerQuery = queryOptions({ queryKey: usageKeys.owner, queryFn: () => call('Loading the owner view', () => api.GET(`${P}/owner`, { params: { header: ws() } })) });

export const billingQuery = queryOptions({ queryKey: usageKeys.billing, queryFn: () => call('Loading billing', () => api.GET(`${P}/billing`, { params: { header: ws() } })) });

export const invoicesQuery = queryOptions({
  queryKey: usageKeys.invoices,
  queryFn: () => call('Loading invoices', () => api.GET(`${P}/billing/invoices`, { params: { header: ws(), query: { limit: 50 } } })),
});

export function createBudget(body: BudgetInput) {
  return call('Adding the budget', () => api.POST(`${P}/budgets`, { params: { header: { ...ws(), 'Idempotency-Key': newKey() } }, body }));
}

export function updateBudget(id: string, body: BudgetPatch) {
  return call('Saving the budget', () => api.PATCH(`${P}/budgets/{id}`, { params: { header: ws(), path: { id } }, body }));
}

export async function deleteBudget(id: string): Promise<void> {
  await call('Deleting the budget', () => api.DELETE(`${P}/budgets/{id}`, { params: { header: ws(), path: { id } } }));
}

export async function refreshCredits(): Promise<void> {
  await call('Reading credits', () => api.POST(`${P}/credits/refresh`, { params: { header: ws() } }));
}

export function openPortal(returnTo = '/usage/billing') {
  return call('Opening billing', () => api.POST(`${P}/billing/portal`, { params: { header: ws() }, body: { return_to: returnTo } }));
}

/** POST /billing/checkout: 412 with the plan's price until the token is sent back. */
export function checkout(plan: 'pro' | 'growth' | 'business', confirmToken?: string, key = newKey()) {
  return call('Opening Stripe Checkout', () =>
    api.POST(`${P}/billing/checkout`, { params: { header: { ...ws(), 'Idempotency-Key': key } }, body: confirmToken ? { plan, confirm_token: confirmToken } : { plan } }),
  );
}

/** The 412 detail of a checkout. */
export function checkoutConfirm(e: unknown): CheckoutConfirm | null {
  if (e instanceof UsageError && e.status === 412 && e.detail && typeof e.detail === 'object' && 'confirm_token' in e.detail) return e.detail as CheckoutConfirm;
  return null;
}
