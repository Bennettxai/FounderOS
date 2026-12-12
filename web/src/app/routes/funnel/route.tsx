import { createFileRoute } from '@tanstack/react-router';
import { statusQuery } from '@/modules/funnel/api';
import { FunnelFrame } from '@/modules/funnel/frame';

/**
 * /funnel and its five tabs (M04 §3.1): one frame (header, source chips,
 * tabs, the sample banner). The typed search params are parsed by
 * useFunnelParams (funnelSearchSchema), not by validateSearch: Funnel's
 * `period`, `source` and `status` would otherwise merge into every other
 * route's search type and clash with theirs (Usage has its own `period`).
 */
export const Route = createFileRoute('/funnel')({
  staticData: { connections: ['attio', 'gohighlevel', 'trakyo'] },
  loader: ({ context }) => {
    void context.queryClient.prefetchQuery(statusQuery(false));
  },
  component: FunnelFrame,
});
