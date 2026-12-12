import { createFileRoute } from '@tanstack/react-router';
import { StylePage } from '@/modules/studio/library/style-page';

/** /studio/library/styles/:id: one style (W09-29). */
export const Route = createFileRoute('/studio/library/styles/$id')({
  // A linked Final plays from Google Drive (W09-44).
  staticData: { connections: ['googledrive'] },
  component: StyleRoute,
});

function StyleRoute() {
  const { id } = Route.useParams();
  return <StylePage key={id} id={id} />;
}
