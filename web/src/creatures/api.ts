/**
 * B's creature route (instrument's creatures.yaml fragment, B-52, B-53):
 * GET and PUT /api/v1/fos/agents/{id}/creature. Query keys start with
 * 'agents', so the agents topic's creature_changed event refreshes them.
 */
import { api } from '@/api/client';
import type { components } from '@/api/schema';
import { getWorkspaceId } from '@/api/workspace';
import { ApiError, errorBodyMessage, reach } from '@/lib/api-error';

export type AgentCreature = components['schemas']['AgentCreature'];

export const creatureKey = (agentId: string) => ['agents', agentId, 'creature'] as const;

const ws = () => ({ 'X-Workspace-ID': getWorkspaceId() ?? '' });

async function call<T>(what: string, run: () => Promise<{ data?: T; error?: unknown; response: Response }>): Promise<T> {
  const { data, error, response } = await reach(run);
  if (!response.ok) {
    const { message, code } = errorBodyMessage(error);
    throw new ApiError(message ?? `${what} failed (HTTP ${response.status}).`, response.status, code);
  }
  return data as T;
}

export function getCreature(agentId: string): Promise<AgentCreature> {
  return call('Loading the creature', () => api.GET('/api/v1/fos/agents/{id}/creature', { params: { header: ws(), path: { id: agentId } } }));
}

/** Pick a swatch (0..5), or null for the default (manager and up). */
export function putCreature(agentId: string, swatch: number | null): Promise<AgentCreature> {
  return call('Saving the creature', () =>
    api.PUT('/api/v1/fos/agents/{id}/creature', { params: { header: { ...ws(), 'Idempotency-Key': `creature-${agentId}-${swatch}-${Date.now()}` }, path: { id: agentId } }, body: { swatch } }),
  );
}
