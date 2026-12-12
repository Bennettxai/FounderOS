import { createFileRoute } from '@tanstack/react-router';
import { notificationPrefsQuery, pushQuery } from '@/modules/settings/api';
import { prefetch } from '@/modules/settings/frame';
import { NotificationsTab } from '@/modules/settings/tabs/notifications';

export const Route = createFileRoute('/settings/notifications')({
  loader: ({ context }) => prefetch(context.queryClient, notificationPrefsQuery, pushQuery),
  component: NotificationsTab,
});
