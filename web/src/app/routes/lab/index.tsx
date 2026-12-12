import { createFileRoute } from '@tanstack/react-router';
import { TodayScreen } from '@/modules/lab/today';

/** /lab: Today (M03 §3.2). */
export const Route = createFileRoute('/lab/')({
  staticData: { connections: ['apify', 'contentlab'] },
  component: TodayRoute,
});

function TodayRoute() {
  const search = Route.useSearch();
  return <TodayScreen search={search} />;
}
