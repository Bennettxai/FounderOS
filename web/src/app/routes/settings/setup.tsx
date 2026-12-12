import { createFileRoute } from '@tanstack/react-router';
import { setupQuery, membersQuery } from '@/modules/settings/api';
import { prefetch } from '@/modules/settings/frame';
import { SetupTab } from '@/modules/settings/tabs/setup';

export const Route = createFileRoute('/settings/setup')({
  loader: ({ context }) => prefetch(context.queryClient, setupQuery, membersQuery),
  component: SetupTab,
});
