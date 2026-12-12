import { createFileRoute } from '@tanstack/react-router';
import { z } from 'zod';
import { connectionsQuery } from '@/modules/connections/api';
import { ConnectionsBoard } from '@/modules/connections/board';
import { CONNECTION_CATEGORIES } from '@/api/catalog.gen';
import { safeReturn } from '@/modules/connections/model';

/**
 * The typed category filter (§3.1; search and the state chips live in the
 * library's connections block); a return path is kept only when safe (§3.3).
 */
const searchSchema = z.object({
  category: z
    .string()
    .optional()
    .transform((v) => ((CONNECTION_CATEGORIES as readonly string[]).includes(v ?? '') ? v : undefined))
    .catch(undefined),
  return: z
    .string()
    .optional()
    .transform((v) => safeReturn(v))
    .catch(undefined),
});

export const Route = createFileRoute('/connections/')({
  validateSearch: searchSchema,
  staticData: { connections: [] },
  loader: ({ context }) => context.queryClient.prefetchQuery(connectionsQuery),
  component: ConnectionsRoute,
});

function ConnectionsRoute() {
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  return <ConnectionsBoard search={search} onSearch={(s) => void navigate({ search: s, hash: (h) => h ?? '', replace: true })} />;
}
