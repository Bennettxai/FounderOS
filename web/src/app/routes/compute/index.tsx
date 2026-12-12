import { createFileRoute } from '@tanstack/react-router';
import { z } from 'zod';
import { computersQuery, summaryQuery } from '@/modules/compute/api';
import { ComputeListScreen } from '@/modules/compute/list';
import { PhoneComputeList } from '@/modules/compute/phone/compute';
import { usePhone } from '@/app/frame/phone/use-phone';

/**
 * /compute (M06 §3.1): ?kind=, ?tag= and ?assigned=<kind>:<id> filter;
 * ?add=mac opens Add a Mac (with &role=studio_worker, as Studio's Register a
 * Mac sends it, Studio worker is chosen), ?make=1 Make a computer, ?import=1
 * the Import sheet.
 */
const searchSchema = z.object({
  kind: z.enum(['miosa_computer', 'miosa_sandbox', 'own_machine']).optional().catch(undefined),
  add: z.enum(['mac']).optional().catch(undefined),
  role: z.enum(['general', 'studio_worker']).optional().catch(undefined),
  make: z.literal(1).optional().catch(undefined),
  import: z.literal(1).optional().catch(undefined),
  tag: z.string().regex(/^[a-z0-9][a-z0-9-]{0,31}$/).optional().catch(undefined),
  assigned: z.string().regex(/^(none|agent|studio|person):[A-Za-z0-9._-]*$/).optional().catch(undefined),
});

export const Route = createFileRoute('/compute/')({
  validateSearch: searchSchema,
  staticData: { connections: ['miosa'] },
  loader: ({ context }) => {
    void context.queryClient.prefetchQuery(computersQuery());
    void context.queryClient.prefetchQuery(summaryQuery);
  },
  component: ComputeRoute,
});

function ComputeRoute() {
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  // W14-15: on a phone, Compute is status: a summary row and machine cards.
  if (usePhone()) return <PhoneComputeList />;
  return <ComputeListScreen search={search} onSearch={(s) => void navigate({ search: s, replace: true })} />;
}
