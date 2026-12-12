import { queryOptions, useQuery } from '@tanstack/react-query';
import { api } from '@/api/client';
import type { components } from '@/api/schema';
import { apiError, reach } from './api-error';

/**
 * The platform system report (`GET /api/v1/fos/system`, X12): which fakes are
 * on (SPEC §6.13), the live spend guard and each service's state. The shell
 * shows `Fakes on` while `fakes_on` is true. On a 404 (no route yet, or not a
 * member of the workspace) or any failure the shell shows no badge; it never
 * shows one of its own making.
 */
export type SystemStatus = components['schemas']['SystemStatus'];

export const SYSTEM_KEY = ['system'] as const;

export type Fakes = { on: boolean; names: string[] };

/** Whether any fake is on, and which. Off while the report is unknown. */
export function fakesOf(status: Pick<SystemStatus, 'fakes_on' | 'fakes'> | null | undefined): Fakes {
  if (!status?.fakes_on) return { on: false, names: [] };
  return { on: true, names: [...status.fakes] };
}

/** Null on a 404. */
export async function fetchSystem(workspaceId: string): Promise<SystemStatus | null> {
  const { data, error, response } = await reach(() => api.GET('/api/v1/fos/system', { params: { header: { 'X-Workspace-ID': workspaceId } } }));
  if (response.status === 404) return null;
  if (!response.ok || !data) throw apiError(response.status, error, `The system report failed (HTTP ${response.status}).`);
  return data;
}

export function systemQuery(workspaceId: string | null) {
  return queryOptions({
    queryKey: [...SYSTEM_KEY, workspaceId],
    queryFn: () => fetchSystem(workspaceId!),
    enabled: !!workspaceId,
    staleTime: 60_000,
    retry: false,
  });
}

/** A workspace's system report (pass the confirmed current workspace); undefined while unknown. */
export function useSystemStatus(workspaceId: string | null) {
  return useQuery(systemQuery(workspaceId));
}

export function useFakes(workspaceId: string | null): Fakes {
  return fakesOf(useSystemStatus(workspaceId).data);
}
