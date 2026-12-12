import { createFileRoute } from '@tanstack/react-router';
import { JoinWithToken } from '@/modules/settings/join';

/** /join/:token (M12 §3.10): keeps the token for this tab and moves to /join. */
export const Route = createFileRoute('/join/$token')({
  component: JoinTokenRoute,
});

function JoinTokenRoute() {
  const { token } = Route.useParams();
  return <JoinWithToken token={token} />;
}
