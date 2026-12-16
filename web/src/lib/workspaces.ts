import { useEffect } from 'react';
import { queryOptions, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { api } from '@/api/client';
import type { components } from '@/api/schema';
import { getWorkspaceId, setWorkspaceId, useWorkspaceId } from '@/api/workspace';
import { apiError, reach } from './api-error';
import { SESSION_KEY } from './session';
import { MFA_KEY } from './mfa';

/**
 * Workspaces (upstream `/api/v1/workspaces`). The current one lives in the
 * workspace store (`@/api/workspace`), which every call sends as X-Workspace-ID
 * and every stream as `workspace_id`.
 */
export type Workspace = components['schemas']['Workspace'];

export const WORKSPACES_KEY = ['workspaces'] as const;

export async function fetchWorkspaces(): Promise<Workspace[]> {
  const { data, error, response } = await reach(() => api.GET('/api/v1/workspaces'));
  if (!response.ok || !data) throw apiError(response.status, error, `Loading your workspaces failed (HTTP ${response.status}).`);
  return data.workspaces ?? [];
}

export const workspacesQuery = queryOptions({ queryKey: WORKSPACES_KEY, queryFn: fetchWorkspaces, staleTime: 60_000 });

/** The stored workspace when the user still belongs to it, else their first one, else none. */
export function pickWorkspace(workspaces: readonly Pick<Workspace, 'id'>[], stored: string | null): string | null {
  if (stored && workspaces.some((w) => w.id === stored)) return stored;
  return workspaces[0]?.id ?? null;
}

export type CurrentWorkspace = {
  /** The confirmed current workspace: in the user's list. Null while loading, on error, or when they have none. */
  workspace: Workspace | null;
  workspaces: Workspace[];
  isPending: boolean;
  error: Error | null;
  refetch: () => void;
};

/** The user's workspaces and the current one. Keeps the store pointing at a workspace they belong to. */
export function useCurrentWorkspace(): CurrentWorkspace {
  const q = useQuery(workspacesQuery);
  const stored = useWorkspaceId();
  const list = q.data;
  const picked = list ? pickWorkspace(list, stored) : null;

  const queryClient = useQueryClient();
  useEffect(() => {
    if (!list || picked === stored || stored !== getWorkspaceId()) return;
    if (stored && picked) {
      void switchWorkspace(queryClient, picked);
      return;
    }
    setWorkspaceId(picked);
    // W01-SEC-06b: owning or administering a new workspace can make two-step sign-in required.
    void queryClient.invalidateQueries({ queryKey: MFA_KEY });
  }, [list, picked, stored, queryClient]);

  return {
    workspace: list && picked === stored ? (list.find((w) => w.id === picked) ?? null) : null,
    workspaces: list ?? [],
    isPending: q.isPending,
    error: q.error,
    refetch: () => void q.refetch(),
  };
}

/** Keys that are not workspace data and survive a switch. */
const ACROSS_WORKSPACES = new Set<unknown>([SESSION_KEY[0], WORKSPACES_KEY[0]]);

/** Make `id` current and refetch everything that belongs to a workspace. */
export async function switchWorkspace(queryClient: QueryClient, id: string): Promise<void> {
  if (id === getWorkspaceId()) return;
  setWorkspaceId(id);
  await queryClient.resetQueries({ predicate: (q) => !ACROSS_WORKSPACES.has(q.queryKey[0]) });
}

export async function createWorkspace(queryClient: QueryClient, name: string): Promise<Workspace> {
  const { data, error, response } = await reach(() => api.POST('/api/v1/workspaces', { body: { name } }));
  if (!response.ok || !data) throw apiError(response.status, error, `Creating the workspace failed (HTTP ${response.status}).`);
  queryClient.setQueryData<Workspace[]>(WORKSPACES_KEY, (old) => [...(old ?? []).filter((w) => w.id !== data.id), data]);
  await switchWorkspace(queryClient, data.id);
  void queryClient.invalidateQueries({ queryKey: WORKSPACES_KEY });
  return data;
}
