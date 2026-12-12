import * as React from 'react';
import { QueryClientContext, QueryObserver } from '@tanstack/react-query';
import { creatureKey, getCreature, type AgentCreature } from './api';

/**
 * The server's creature for an agent, when the agent object didn't carry
 * one (until A's agent read shapes carry `creature`, A-38). Shares one
 * cached query per agent ('agents', id, 'creature'), refreshed by the agents
 * topic. Without a QueryClient (unit tests) or when `skip`, it is null and
 * the caller uses the default rule.
 */
export function useServerCreature(agentId: string, skip: boolean): AgentCreature | null {
  const client = React.useContext(QueryClientContext);
  const [data, setData] = React.useState<AgentCreature | null>(() => (client && !skip ? (client.getQueryData<AgentCreature>(creatureKey(agentId)) ?? null) : null));
  React.useEffect(() => {
    if (!client || skip || !agentId || agentId === 'new-agent') return;
    const obs = new QueryObserver<AgentCreature>(client, { queryKey: creatureKey(agentId), queryFn: () => getCreature(agentId), staleTime: 5 * 60_000, retry: false });
    const sync = () => setData(obs.getCurrentResult().data ?? null);
    const off = obs.subscribe(sync);
    sync();
    return off;
  }, [client, agentId, skip]);
  return skip ? null : data;
}
