import { useSyncExternalStore } from 'react';

/**
 * The current workspace. Every API call sends it as `X-Workspace-ID`; streams,
 * which cannot set headers, send it as `workspace_id`. The P1 workspace
 * switcher writes it with setWorkspaceId.
 */
export const WORKSPACE_STORAGE_KEY = 'fos-workspace-id';

const listeners = new Set<() => void>();
let current: string | null = read();

function read(): string | null {
  try {
    return globalThis.localStorage?.getItem(WORKSPACE_STORAGE_KEY) || null;
  } catch {
    return null;
  }
}

export function getWorkspaceId(): string | null {
  return current;
}

export function setWorkspaceId(id: string | null): void {
  current = id || null;
  try {
    if (current) localStorage.setItem(WORKSPACE_STORAGE_KEY, current);
    else localStorage.removeItem(WORKSPACE_STORAGE_KEY);
  } catch {
    /* storage unavailable: keep it in memory */
  }
  listeners.forEach((l) => l());
}

export function subscribeWorkspace(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useWorkspaceId(): string | null {
  return useSyncExternalStore(subscribeWorkspace, getWorkspaceId, () => null);
}
