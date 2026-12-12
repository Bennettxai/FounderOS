import { createFileRoute } from '@tanstack/react-router';
import { budgetsQuery, creditsQuery, seriesQuery, summaryQuery } from '@/modules/usage/api';
import { periodOf } from '@/modules/usage/hooks';
import { OverviewScreen } from '@/modules/usage/overview';

/** /usage Overview (M11 §3.1). */
export const Route = createFileRoute('/usage/')({
  staticData: { connections: ['miosa'] },
  loaderDeps: ({ search }) => search,
  loader: ({ context, deps }) => {
    if ((deps as { sample?: 1 }).sample) return;
    const p = periodOf(deps);
    void context.queryClient.prefetchQuery(summaryQuery(p));
    void context.queryClient.prefetchQuery(seriesQuery(p));
    void context.queryClient.prefetchQuery(budgetsQuery);
    void context.queryClient.prefetchQuery(creditsQuery);
  },
  component: OverviewRoute,
});

function OverviewRoute() {
  const search = Route.useSearch();
  return <OverviewScreen search={search} />;
}
