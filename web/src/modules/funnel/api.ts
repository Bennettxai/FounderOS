import { infiniteQueryOptions, queryOptions } from '@tanstack/react-query';
import { api } from '@/api/client';
import type { components } from '@/api/schema';
import { getWorkspaceId } from '@/api/workspace';
import { ApiError, errorBodyMessage, reach } from '@/lib/api-error';
import type { MagnetStatus } from './model';

/**
 * M04 Funnel data (spec/modules/M04-funnel.md §5), typed from
 * docs/founderos/openapi.yaml. Query keys start with ['funnel'], so the
 * workspace stream's funnel topic invalidates every one of them. The sample
 * world is its own key (sample: true) and is never mixed with live reads.
 */
type S = components['schemas'];
export type SourceStatus = S['FunnelSourceStatus'];
export type SourceFailure = S['FunnelSourceFailure'];
export type FunnelStatus = S['FunnelStatus'];
export type Overview = S['FunnelOverview'];
export type StageRow = S['FunnelStageRow'];
export type AttentionItem = S['FunnelAttentionItem'];
export type Journey = S['FunnelJourney'];
export type JourneyList = S['FunnelJourneyList'];
export type Touch = S['FunnelTouch'];
export type JourneyEvent = S['FunnelEvent'];
export type Archive = S['FunnelArchive'];
export type Attribution = S['FunnelAttribution'];
export type ContentItem = S['FunnelContentItem'];
export type Channel = S['FunnelChannel'];
export type Lead = S['FunnelLead'];
export type LeadList = S['FunnelLeadList'];
export type LeadMagnet = S['LeadMagnet'];
export type LeadMagnetInput = S['LeadMagnetInput'];
export type LeadMagnetPatch = S['LeadMagnetPatch'];
export type LeadMagnetList = S['LeadMagnetList'];
export type LeadMagnetCharts = S['LeadMagnetCharts'];
export type Captures = S['FunnelCaptures'];
export type CardMeta = S['FunnelCardMeta'];
export type OverviewCards = S['FunnelOverviewCards'];
export type AttentionPage = S['FunnelAttentionPage'];
export type StatusCounts = S['FunnelStatusCounts'];

/** The source slugs (M10 catalogue) behind each view. */
export const CRM_SLUGS = ['attio', 'gohighlevel'] as const;
export const TRAKYO_SLUG = 'trakyo';

/** A failed Funnel call with its status, code, detail and Set up href. */
export class FunnelError extends ApiError {
  readonly detail: Record<string, unknown> | undefined;
  readonly setup: string | undefined;
  constructor(message: string, status: number, code?: string, detail?: Record<string, unknown>, setup?: string) {
    super(message, status, code);
    this.name = 'FunnelError';
    this.detail = detail;
    this.setup = setup;
  }
  /** Seconds until a rate-limited source retries (429). */
  get retryAfter(): number | null {
    const v = this.detail?.retry_after;
    return typeof v === 'number' ? v : null;
  }
  /** The chips the error carried (503, 502, 429 answer them in detail.sources). */
  get sources(): SourceStatus[] {
    const v = this.detail?.sources;
    return Array.isArray(v) ? (v as SourceStatus[]) : [];
  }
  get scope(): string | null {
    const v = this.detail?.scope;
    return typeof v === 'string' ? v : null;
  }
}

export function toFunnelError(status: number, body: unknown, what: string): FunnelError {
  const { message, code } = errorBodyMessage(body);
  const inner = body && typeof body === 'object' ? (body as { error?: { detail?: unknown; setup?: unknown } }).error : undefined;
  const detail = inner && typeof inner.detail === 'object' && inner.detail !== null ? (inner.detail as Record<string, unknown>) : undefined;
  const setup = inner && typeof inner.setup === 'string' ? inner.setup : undefined;
  return new FunnelError(message ?? `${what} failed (HTTP ${status}).`, status, code, detail, setup);
}

type Result<T> = { data?: T; error?: unknown; response: Response };

async function call<T>(what: string, run: () => Promise<Result<T>>): Promise<T> {
  const { data, error, response } = await reach(run);
  if (!response.ok) throw toFunnelError(response.status, error, what);
  return data as T;
}

const ws = () => ({ 'X-Workspace-ID': getWorkspaceId() ?? '' });
const sampleQ = (sample: boolean) => (sample ? { sample: '1' as const } : {});

export function newKey(): string {
  return globalThis.crypto?.randomUUID?.() ?? `k-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

/** Retry a read unless it's an honest answer (not configured, not found, role). */
const retry = (n: number, e: unknown) => n < 1 && !(e instanceof FunnelError && [400, 403, 404, 409, 429, 503].includes(e.status));

export const funnelKeys = {
  all: ['funnel'] as const,
  status: (sample: boolean) => ['funnel', 'status', sample] as const,
  overview: (p: object, sample: boolean) => ['funnel', 'overview', p, sample] as const,
  journeys: (p: object, sample: boolean) => ['funnel', 'journeys', p, sample] as const,
  attention: (kind: string, sample: boolean) => ['funnel', 'attention', kind, sample] as const,
  journey: (id: string, sample: boolean) => ['funnel', 'journey', id, sample] as const,
  archive: (sample: boolean) => ['funnel', 'archive', sample] as const,
  attribution: (period: string, touch: string, sample: boolean) => ['funnel', 'attribution', period, touch, sample] as const,
  leads: (sample: boolean) => ['funnel', 'leads', sample] as const,
  events: (id: string, sample: boolean) => ['funnel', 'events', id, sample] as const,
  magnets: (status: string | undefined, sample: boolean) => ['funnel', 'magnets', status ?? 'all', sample] as const,
  charts: (sample: boolean) => ['funnel', 'charts', sample] as const,
};

export const statusQuery = (sample = false) =>
  queryOptions({
    queryKey: funnelKeys.status(sample),
    queryFn: () => call('The source states', () => api.GET('/api/v1/fos/funnel/status', { params: { header: ws(), query: sampleQ(sample) } })),
    staleTime: 15_000,
  });

export type OverviewQuery = { period: '30d' | '90d' | '365d' | 'all'; grain: 'weekly' | 'monthly'; compare: 'previous' | 'year' | 'none'; lane: 'organic' | 'ads' | 'crm' | 'all' };

export const overviewQuery = (p: OverviewQuery, sample = false) =>
  queryOptions({
    queryKey: funnelKeys.overview(p, sample),
    queryFn: () => call('The funnel', () => api.GET('/api/v1/fos/funnel/overview', { params: { header: ws(), query: { ...p, ...sampleQ(sample) } } })),
    staleTime: 30_000,
    retry,
  });

/** W11-06: one full attention queue (the Push now or Save now tab), 50 a page. */
export const attentionQuery = (kind: 'push' | 'save', sample = false) =>
  infiniteQueryOptions({
    queryKey: funnelKeys.attention(kind, sample),
    queryFn: ({ pageParam }) =>
      call('The queue', () =>
        api.GET('/api/v1/fos/funnel/attention', { params: { header: ws(), query: { kind, limit: 50, cursor: pageParam || undefined, ...sampleQ(sample) } } }),
      ),
    initialPageParam: '',
    getNextPageParam: (last: AttentionPage) => last.next_cursor ?? undefined,
    staleTime: 30_000,
    retry,
  });

export type JourneysQuery = {
  quiet?: '0-7' | '8-21' | '22-45' | '46-90';
  stage?: 'first_touch' | 'engaged' | 'nurtured' | 'opted_in' | 'converted';
  state?: 'active' | 'stalled' | 'converted';
  lane?: 'organic' | 'ads' | 'crm' | 'all';
  source?: 'attio' | 'gohighlevel';
  q?: string;
};

export const journeysQuery = (p: JourneysQuery, sample = false) =>
  queryOptions({
    queryKey: funnelKeys.journeys(p, sample),
    queryFn: () =>
      call('The journeys', () =>
        api.GET('/api/v1/fos/funnel/journeys', { params: { header: ws(), query: { ...p, q: p.q || undefined, limit: 200, ...sampleQ(sample) } } }),
      ),
    staleTime: 30_000,
    retry,
  });

export const journeyQuery = (id: string, sample = false) =>
  queryOptions({
    queryKey: funnelKeys.journey(id, sample),
    queryFn: () => call('The journey', () => api.GET('/api/v1/fos/funnel/journeys/{id}', { params: { header: ws(), path: { id }, query: sampleQ(sample) } })),
    staleTime: 30_000,
    retry,
  });

export const archiveQuery = (sample = false) =>
  queryOptions({
    queryKey: funnelKeys.archive(sample),
    queryFn: () => call('The archive', () => api.GET('/api/v1/fos/funnel/archive', { params: { header: ws(), query: { limit: 200, ...sampleQ(sample) } } })),
    staleTime: 30_000,
    retry,
  });

export const attributionQuery = (period: '7d' | '30d' | '90d', touch: 'first' | 'last', sample = false) =>
  queryOptions({
    queryKey: funnelKeys.attribution(period, touch, sample),
    queryFn: () =>
      call('Attribution', () => api.GET('/api/v1/fos/funnel/attribution', { params: { header: ws(), query: { period, touch, ...sampleQ(sample) } } })),
    staleTime: 30_000,
    retry,
  });

export const leadsQuery = (sample = false) =>
  queryOptions({
    queryKey: funnelKeys.leads(sample),
    queryFn: () =>
      call('Leads by warmth', () => api.GET('/api/v1/fos/funnel/attribution/leads', { params: { header: ws(), query: { sort: 'warmth', limit: 50, ...sampleQ(sample) } } })),
    staleTime: 30_000,
    retry,
  });

export const leadEventsQuery = (id: string, sample = false) =>
  queryOptions({
    queryKey: funnelKeys.events(id, sample),
    queryFn: () =>
      call("The lead's events", () =>
        api.GET('/api/v1/fos/funnel/attribution/leads/{id}/events', { params: { header: ws(), path: { id }, query: sampleQ(sample) } }),
      ),
    staleTime: 30_000,
    retry,
  });

export const magnetsQuery = (status: MagnetStatus | undefined, sample = false) =>
  queryOptions({
    queryKey: funnelKeys.magnets(status, sample),
    queryFn: () =>
      call('The register', () => api.GET('/api/v1/fos/funnel/lead-magnets', { params: { header: ws(), query: { status, limit: 200, ...sampleQ(sample) } } })),
    staleTime: 15_000,
    retry,
  });

export const chartsQuery = (sample = false) =>
  queryOptions({
    queryKey: funnelKeys.charts(sample),
    queryFn: () => call('The charts', () => api.GET('/api/v1/fos/funnel/lead-magnets/charts', { params: { header: ws(), query: sampleQ(sample) } })),
    staleTime: 15_000,
    retry,
  });

export function refreshFunnel() {
  return call('Refresh', () => api.POST('/api/v1/fos/funnel/refresh', { params: { header: ws() } }));
}

export function createMagnet(body: LeadMagnetInput) {
  return call('Registering', () => api.POST('/api/v1/fos/funnel/lead-magnets', { params: { header: { ...ws(), 'Idempotency-Key': newKey() } }, body }));
}

export function updateMagnet(id: string, body: LeadMagnetPatch) {
  return call('Saving', () => api.PATCH('/api/v1/fos/funnel/lead-magnets/{id}', { params: { header: ws(), path: { id } }, body }));
}

export function deleteMagnet(id: string) {
  return call('Deleting', () => api.DELETE('/api/v1/fos/funnel/lead-magnets/{id}', { params: { header: ws(), path: { id }, query: { confirm: '1' } } }));
}
