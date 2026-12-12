import { createFileRoute } from '@tanstack/react-router';
import { RadarScreen } from '@/modules/lab/radar';

/** /lab/radar?class=&state=: launches, pings, the topic tide (M03 §3.3). */
export const Route = createFileRoute('/lab/radar')({
  staticData: { connections: ['apify', 'contentlab'] },
  component: RadarRoute,
});

function RadarRoute() {
  const search = Route.useSearch();
  return <RadarScreen search={search} />;
}
