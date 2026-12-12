import { createFileRoute } from '@tanstack/react-router';
import { z } from 'zod';
import { SpendScreen } from '@/modules/usage/spend';

/** /usage/spend (M11 §3.2): ?by=agent|computer|module|person|kind; the drilldown is a child route. */
export const Route = createFileRoute('/usage/spend')({
  validateSearch: z.object({
    by: z.enum(['agent', 'computer', 'module', 'person', 'kind']).optional().catch(undefined),
    f: z.string().max(400).optional().catch(undefined),
  }),
  staticData: { connections: [] },
  component: SpendRoute,
});

function SpendRoute() {
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  return <SpendScreen search={search as Parameters<typeof SpendScreen>[0]['search']} onSearch={(s) => void navigate({ search: (prev) => ({ ...prev, ...s }), replace: true })} />;
}
