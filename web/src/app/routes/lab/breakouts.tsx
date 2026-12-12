import { createFileRoute } from '@tanstack/react-router';
import { BreakoutsScreen } from '@/modules/lab/breakouts';

/** /lab/breakouts?platform=&format=&quadrant=&days=&dual_high=&mine=: the field and the cards (M03 §3.4). */
export const Route = createFileRoute('/lab/breakouts')({
  staticData: { connections: ['apify', 'contentlab'] },
  component: BreakoutsRoute,
});

function BreakoutsRoute() {
  const search = Route.useSearch();
  return <BreakoutsScreen search={search} />;
}
