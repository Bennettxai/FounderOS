import { queryOptions, useQuery, type QueryClient } from '@tanstack/react-query';
import { api } from '@/api/client';
import type { components } from '@/api/schema';
import { getWorkspaceId, useWorkspaceId } from '@/api/workspace';
import { ApiError, errorBodyMessage, reach } from '@/lib/api-error';

/**
 * The module registry and the Apps drawer's state (spec/v3/workstreams/P-apps.md
 * §4, §13), typed from docs/founderos/openapi.yaml. Manifests and pins load
 * once at app start and stay fresh for 5 minutes; a module switch (Settings)
 * or a pin change refetches them (§3 Speed).
 */
type S = components['schemas'];
export type Manifest = S['ModuleManifest'];
export type ModuleWindow = S['ModuleWindow'];
export type ModuleWidget = S['ModuleWidget'];
export type ModuleList = S['ModuleList'];
export type AppsState = S['AppsState'];
export type Landing = AppsState['landing'];

export const STALE_MS = 5 * 60_000;

export const appsKeys = {
  all: ['apps'] as const,
  modules: ['apps', 'modules'] as const,
  state: ['apps', 'state'] as const,
};

type Result<T> = { data?: T; error?: unknown; response: Response };

async function call<T>(what: string, run: () => Promise<Result<T>>): Promise<T> {
  const { data, error, response } = await reach(run);
  if (!response.ok) {
    const { message, code } = errorBodyMessage(error);
    throw new ApiError(message ?? `${what} failed (HTTP ${response.status}).`, response.status, code);
  }
  return data as T;
}

function ws() {
  return { 'X-Workspace-ID': getWorkspaceId() ?? '' };
}

export function fetchModules(): Promise<ModuleList> {
  return call('Loading apps', () => api.GET('/api/v1/fos/modules', { params: { header: ws() } }));
}

export function fetchAppsState(): Promise<AppsState> {
  return call('Loading pinned apps', () => api.GET('/api/v1/fos/apps/state', { params: { header: ws() } }));
}

export function putPins(pins: string[]): Promise<AppsState> {
  return call('Saving pinned apps', () => api.PUT('/api/v1/fos/apps/pins', { params: { header: ws() }, body: { pins } }));
}

export const modulesQuery = queryOptions({ queryKey: appsKeys.modules, queryFn: fetchModules, staleTime: STALE_MS });
export const appsStateQuery = queryOptions({ queryKey: appsKeys.state, queryFn: fetchAppsState, staleTime: STALE_MS });

/** The manifests, once a workspace is picked (the routes are workspace-scoped). */
export function useModules() {
  const ws = useWorkspaceId();
  return useQuery({ ...modulesQuery, enabled: ws !== null });
}

export function useAppsState() {
  const ws = useWorkspaceId();
  return useQuery({ ...appsStateQuery, enabled: ws !== null });
}

/** A module switch changes what the drawer lists and which pins show. */
export function invalidateApps(qc: QueryClient): Promise<void> {
  return qc.invalidateQueries({ queryKey: appsKeys.all });
}
