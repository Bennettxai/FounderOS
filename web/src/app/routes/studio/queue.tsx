import { createFileRoute } from '@tanstack/react-router';
import { z } from 'zod';
import { queueQuery, workersQuery } from '@/modules/studio/api';
import { QueueScreen } from '@/modules/studio/queue';

/** /studio/queue?worker=: Queue and workers (M02 §3.13). */
export const Route = createFileRoute('/studio/queue')({
  validateSearch: z.object({ worker: z.string().max(80).optional().catch(undefined) }),
  staticData: { connections: ['miosa'] },
  loader: ({ context }) => {
    void context.queryClient.prefetchQuery(queueQuery);
    void context.queryClient.prefetchQuery(workersQuery);
  },
  component: QueueRoute,
});

function QueueRoute() {
  const { worker } = Route.useSearch();
  return <QueueScreen worker={worker} />;
}
