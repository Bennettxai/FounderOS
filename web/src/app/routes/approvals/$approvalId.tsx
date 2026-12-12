import { createFileRoute } from '@tanstack/react-router';
import { approvalQuery, approvalsQuery } from '@/modules/approvals/api';
import { ApprovalsScreen } from '@/modules/approvals/screen';

/** /approvals/:id (W14-07): one approval with its cost line, one tap to decide; settled shows who and when. */
export const Route = createFileRoute('/approvals/$approvalId')({
  staticData: { connections: [] },
  loader: ({ context, params }) => {
    void context.queryClient.prefetchQuery(approvalsQuery);
    void context.queryClient.prefetchQuery(approvalQuery(params.approvalId));
  },
  component: ApprovalRoute,
});

function ApprovalRoute() {
  const { approvalId } = Route.useParams();
  return <ApprovalsScreen key={approvalId} selectedId={approvalId} />;
}
