import { createFileRoute } from '@tanstack/react-router';
import { z } from 'zod';
import { UsageFrame } from '@/modules/usage/frame';

/**
 * /usage and its six tabs (M11 §3): ?period=day|week|month&at=YYYY-MM-DD, ?sample=1.
 * W04: Overview's ?window=7d|30d and the Raw reading sheet, ?raw=rows|sources.
 */
const searchSchema = z.object({
  period: z.enum(['day', 'week', 'month']).optional().catch(undefined),
  at: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional()
    .catch(undefined),
  sample: z.literal(1).optional().catch(undefined),
  window: z.enum(['7d', '30d']).optional().catch(undefined),
  raw: z.enum(['rows', 'sources']).optional().catch(undefined),
});

export const Route = createFileRoute('/usage')({
  validateSearch: searchSchema,
  staticData: { connections: [] },
  component: UsageRoute,
});

function UsageRoute() {
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  return <UsageFrame search={search} onSearch={(s) => void navigate({ search: (prev) => ({ ...prev, ...s }), replace: true })} />;
}
