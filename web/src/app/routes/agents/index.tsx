import { createFileRoute } from '@tanstack/react-router';
import { z } from 'zod';
import { agentsQuery, statsQuery } from '@/modules/agents/api';
import { ROSTER_TABS, RosterScreen } from '@/modules/agents/roster';

/**
 * /agents (M05 §3.4): ?tab= picks Roster, Review, Tasks, Schedules or
 * Activity; ?dept= (a department slug), ?status= and ?q= filter the roster.
 * ?agent= and ?sheet_tab= belong to the agent sheet, which opens over any page.
 */
const searchSchema = z.object({
  tab: z.enum(ROSTER_TABS).optional().catch(undefined),
  dept: z.string().max(60).optional().catch(undefined),
  status: z.enum(['running', 'idle', 'paused', 'archived', 'needs_setup', 'error']).optional().catch(undefined),
  q: z.string().max(100).optional().catch(undefined),
  agent: z.string().optional().catch(undefined),
  sheet_tab: z.string().optional().catch(undefined),
  run: z.string().optional().catch(undefined),
});

export const Route = createFileRoute('/agents/')({
  validateSearch: searchSchema,
  staticData: { connections: ['llm'] },
  loader: ({ context }) => {
    void context.queryClient.prefetchQuery(agentsQuery);
    void context.queryClient.prefetchQuery(statsQuery);
  },
  component: AgentsRoute,
});

function AgentsRoute() {
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  return <RosterScreen search={search} onSearch={(s) => void navigate({ search: (prev) => ({ ...prev, ...s }), replace: true })} />;
}
