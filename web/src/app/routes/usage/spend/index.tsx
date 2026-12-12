import { createFileRoute } from '@tanstack/react-router';

/** /usage/spend with no drilldown open. */
export const Route = createFileRoute('/usage/spend/')({
  staticData: { connections: [] },
  component: () => null,
});
