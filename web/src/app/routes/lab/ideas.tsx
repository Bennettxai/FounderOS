import { createFileRoute } from '@tanstack/react-router';
import { IdeasScreen } from '@/modules/lab/ideas';

/** /lab/ideas?idea=&group=&new=: the idea bank and its spread (M03 §3.6). */
export const Route = createFileRoute('/lab/ideas')({
  staticData: { connections: ['apify', 'contentlab'] },
  component: IdeasRoute,
});

function IdeasRoute() {
  const search = Route.useSearch();
  return <IdeasScreen search={search} />;
}
