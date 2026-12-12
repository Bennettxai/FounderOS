import { createFileRoute } from '@tanstack/react-router';
import { TerminalsPage } from '@/modules/terminals/page/terminals-page';

/** /terminals/$workspaceId (T §3.5): one terminal workspace (a worktree, a session folder or a checkout). */
export const Route = createFileRoute('/terminals/$workspaceId')({
  staticData: { connections: ['miosa'] },
  component: TerminalWorkspaceRoute,
});

function TerminalWorkspaceRoute() {
  const { workspaceId } = Route.useParams();
  return <TerminalsPage key={workspaceId} workspaceId={workspaceId} />;
}
