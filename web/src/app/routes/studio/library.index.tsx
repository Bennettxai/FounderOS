import { createFileRoute } from '@tanstack/react-router';
import { LibraryPage } from '@/modules/studio/library/page';

/** /studio/library?tab=styles|skills|assets|rules: the Library as a page (W09-27, Q-W09-3). */
export const Route = createFileRoute('/studio/library/')({
  staticData: { connections: ['googledrive'] },
  component: LibraryRoute,
});

function LibraryRoute() {
  const { tab } = Route.useSearch();
  const navigate = Route.useNavigate();
  return <LibraryPage tab={tab} onTab={(t) => void navigate({ search: (s) => ({ ...s, tab: t }), replace: true })} />;
}
