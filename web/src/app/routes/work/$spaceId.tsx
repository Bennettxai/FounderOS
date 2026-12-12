import { createFileRoute } from '@tanstack/react-router';
import { WorkPage } from '@/modules/work/work-page';

/** /work/$spaceId: one space on the canvas (C §3.11). */
export const Route = createFileRoute('/work/$spaceId')({
  // As /work: MIOSA windows (computer, cloud browser) read the connection.
  staticData: { connections: ['miosa'] },
  component: WorkSpaceRoute,
});

function WorkSpaceRoute() {
  const { spaceId } = Route.useParams();
  return <WorkPage spaceId={spaceId} />;
}
