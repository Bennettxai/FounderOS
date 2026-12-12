import { createFileRoute } from '@tanstack/react-router';
import { PlaybookScreen } from '@/modules/lab/playbook';

/** /lab/playbook?format=: beat shape, lifts, your DNA (M03 §3.5). */
export const Route = createFileRoute('/lab/playbook')({
  staticData: { connections: ['apify', 'contentlab'] },
  component: PlaybookRoute,
});

function PlaybookRoute() {
  const search = Route.useSearch();
  return <PlaybookScreen search={search} />;
}
