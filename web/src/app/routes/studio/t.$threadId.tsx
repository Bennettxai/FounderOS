import { createFileRoute } from '@tanstack/react-router';
import { StudioThreadScreen } from '@/modules/studio/thread';

/** /studio/t/:thread_id: one Studio chat (M02 §3.6), the owner's own threads only. */
export const Route = createFileRoute('/studio/t/$threadId')({
  staticData: { connections: ['llm'] },
  component: ThreadRoute,
});

function ThreadRoute() {
  const { threadId } = Route.useParams();
  return <StudioThreadScreen key={threadId} threadId={threadId} />;
}
