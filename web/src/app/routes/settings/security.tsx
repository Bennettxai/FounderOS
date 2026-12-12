import { createFileRoute } from '@tanstack/react-router';
import { sessionsQuery } from '@/modules/settings/api';
import { prefetch } from '@/modules/settings/frame';
import { SecurityTab } from '@/modules/settings/tabs/security';

export const Route = createFileRoute('/settings/security')({
  loader: ({ context }) => prefetch(context.queryClient, sessionsQuery),
  component: SecurityTab,
});
