import { createFileRoute } from '@tanstack/react-router';
import { z } from 'zod';
import { editQuery } from '@/modules/studio/api';
import { WatchScreen } from '@/modules/studio/watch';

/** /studio/videos/:id?v=&t=: Watch, the edit page (M02 §3.11). */
export const Route = createFileRoute('/studio/videos/$id')({
  validateSearch: z.object({
    v: z.coerce.number().int().min(1).optional().catch(undefined),
    t: z.coerce.number().int().min(0).optional().catch(undefined),
  }),
  staticData: { connections: ['zernio'] },
  loader: ({ context, params }) => void context.queryClient.prefetchQuery(editQuery(params.id)),
  component: WatchRoute,
});

function WatchRoute() {
  const { id } = Route.useParams();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  return <WatchScreen key={id} id={id} version={search.v} at={search.t} onVersion={(v) => void navigate({ search: (s) => ({ ...s, v, t: undefined }), replace: true })} />;
}
