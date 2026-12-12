import { useQuery } from '@tanstack/react-query';
import { agentsQuery, directThreadQuery, type AgentSummary } from '../api';

/**
 * The conductor thread (2.2 A §3.1, A-01): one private thread per user per
 * space, an M05 direct thread with the Conductor whose context_key is
 * "space:<space_id>". Go builds the same key (agents.ConductorContextKey);
 * POST /threads opens it, and M05's private-row policy keeps it to its owner.
 */
export const CONDUCTOR_KEY_PREFIX = 'space:';

export function conductorContextKey(spaceId: string): string {
  return `${CONDUCTOR_KEY_PREFIX}${spaceId}`;
}

/** The workspace's Conductor: the built-in agent with the slug "conductor" (the roster shape has no builtin_key; dialogs.tsx matches it the same way). */
export function findConductor(agents: readonly AgentSummary[] | undefined): AgentSummary | null {
  return agents?.find((a) => a.builtin && a.slug === 'conductor') ?? null;
}

/** The caller's conductor thread for a space, opened on first use. */
export function useConductorThread(spaceId: string | null) {
  const agents = useQuery(agentsQuery);
  const conductor = findConductor(agents.data);
  const thread = useQuery({
    ...directThreadQuery(conductor?.id ?? '', spaceId ? conductorContextKey(spaceId) : null),
    enabled: !!conductor && !!spaceId,
  });
  return {
    conductor,
    thread: thread.data ?? null,
    // The roster loaded and has no Conductor: nothing to talk to.
    missing: agents.isSuccess && !conductor,
    isPending: agents.isPending || (!!conductor && !!spaceId && thread.isPending),
    error: agents.error ?? thread.error,
    retry: () => {
      if (agents.error) void agents.refetch();
      else void thread.refetch();
    },
  };
}
