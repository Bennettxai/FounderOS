import * as React from 'react';
import { createFileRoute } from '@tanstack/react-router';
import { z } from 'zod';
import { graphQuery, prefsQuery } from '@/modules/blueprint/api';
import { BlueprintScreen } from '@/modules/blueprint/screen';

/** `/blueprint` (M09 §3.1): the system drawn from itself. */
const searchSchema = z.object({
  level: z.coerce.number().int().min(1).max(3).optional().catch(undefined),
  focus: z.string().max(300).optional().catch(undefined),
  q: z.string().max(200).optional().catch(undefined),
  hide: z.string().max(200).optional().catch(undefined),
  inspector: z.coerce.number().int().min(0).max(1).optional().catch(undefined),
});

export const Route = createFileRoute('/blueprint/')({
  validateSearch: searchSchema,
  staticData: { connections: ['llm'] },
  loader: ({ context }) => {
    void context.queryClient.prefetchQuery(graphQuery);
    void context.queryClient.prefetchQuery(prefsQuery);
  },
  component: BlueprintRoute,
});

function BlueprintRoute() {
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const onSearch = React.useCallback((next: Partial<typeof search>) => void navigate({ search: (s) => ({ ...s, ...next }), replace: true }), [navigate]);
  return <BlueprintScreen search={search} onSearch={onSearch} />;
}
