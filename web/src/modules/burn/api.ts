import { queryOptions } from '@tanstack/react-query';
import { api } from '@/api/client';
import type { components } from '@/api/schema';
import { getWorkspaceId } from '@/api/workspace';
import { ApiError, errorBodyMessage, reach } from '@/lib/api-error';

/**
 * W04 token burn (spec/v2/workstreams/W04-home-usage.md §6), typed from
 * docs/founderos/openapi.yaml. Keys start with 'usage', so the event
 * stream's `usage` topic refreshes them with the rest of Usage.
 */
type S = components['schemas'];
export type BurnYear = S['BurnYear'];
export type BurnYearDay = S['BurnYearDay'];
export type BurnSummary = S['BurnSummary'];
export type BurnRow = S['BurnRow'];
export type BurnSources = S['BurnSources'];
export type BurnReporter = S['BurnReporter'];
export type BurnWindow = '7d' | '30d';

export class BurnError extends ApiError {
  constructor(message: string, status: number, code?: string) {
    super(message, status, code);
    this.name = 'BurnError';
  }
}

type Result<T> = { data?: T; error?: unknown; response: Response };

async function call<T>(what: string, run: () => Promise<Result<T>>): Promise<T> {
  const { data, error, response } = await reach(run);
  if (!response.ok) {
    const { message, code } = errorBodyMessage(error);
    throw new BurnError(message ?? `${what} failed (HTTP ${response.status}).`, response.status, code);
  }
  return data as T;
}

const ws = () => ({ 'X-Workspace-ID': getWorkspaceId() ?? '' });

export const burnKeys = {
  all: ['usage', 'burn'] as const,
  year: ['usage', 'burn', 'year'] as const,
  summary: (w: BurnWindow) => ['usage', 'burn', 'summary', w] as const,
  raw: ['usage', 'burn', 'raw'] as const,
  sources: ['usage', 'burn', 'sources'] as const,
};

export const yearQuery = queryOptions({
  queryKey: burnKeys.year,
  queryFn: () => call('Loading the year', () => api.GET('/api/v1/fos/usage/burn/year', { params: { header: ws() } })),
  staleTime: 30_000,
});

export const burnSummaryQuery = (w: BurnWindow) =>
  queryOptions({
    queryKey: burnKeys.summary(w),
    queryFn: () =>
      call('Loading token burn', () =>
        api.GET('/api/v1/fos/usage/burn', {
          params: { header: ws(), query: { window: w } },
        }),
      ),
    staleTime: 30_000,
  });

export const rawQuery = queryOptions({
  queryKey: burnKeys.raw,
  queryFn: () =>
    call('Loading the raw reading', () =>
      api.GET('/api/v1/fos/usage/burn/raw', {
        params: { header: ws(), query: { days: 35 } },
      }),
    ),
  staleTime: 10_000,
});

export const sourcesQuery = queryOptions({
  queryKey: burnKeys.sources,
  queryFn: () => call('Loading sources', () => api.GET('/api/v1/fos/usage/burn/sources', { params: { header: ws() } })),
  staleTime: 10_000,
});

/** Mint a reporter token: the token is in this answer only. */
export function mintReporter(name: string): Promise<{ reporter: BurnReporter; token: string }> {
  return call('Making a reporter token', () =>
    api.POST('/api/v1/fos/usage/burn/reporters', {
      params: { header: ws() },
      body: { name },
    }),
  );
}

export function revokeReporter(id: string): Promise<unknown> {
  return call('Revoking the token', () =>
    api.DELETE('/api/v1/fos/usage/burn/reporters/{id}', {
      params: { header: ws(), path: { id } },
    }),
  );
}
