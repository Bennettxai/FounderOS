import { createFileRoute } from '@tanstack/react-router';
import { notificationsQuery } from '@/lib/notifications';
import { NotificationsPage } from '@/modules/notifications/page';

/** /notifications (W14-10): every notification, newest first; the bell on the phone opens it. */
export const Route = createFileRoute('/notifications')({
  staticData: { connections: [] },
  loader: ({ context }) => void context.queryClient.prefetchQuery(notificationsQuery),
  component: NotificationsPage,
});
