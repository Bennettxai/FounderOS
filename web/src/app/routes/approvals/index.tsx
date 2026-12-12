import { createFileRoute } from '@tanstack/react-router';
import { approvalsQuery } from '@/modules/approvals/api';
import { ApprovalsScreen } from '@/modules/approvals/screen';

/** /approvals (W14-07): pending first, then today's decided ones; at desktop width the list sits beside the detail. */
export const Route = createFileRoute('/approvals/')({
  staticData: { connections: [] },
  loader: ({ context }) => void context.queryClient.prefetchQuery(approvalsQuery),
  component: () => <ApprovalsScreen />,
});
