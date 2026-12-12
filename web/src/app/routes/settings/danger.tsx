import { createFileRoute } from '@tanstack/react-router';
import { membersQuery } from '@/modules/settings/api';
import { prefetch } from '@/modules/settings/frame';
import { DangerTab } from '@/modules/settings/tabs/danger';

export const Route = createFileRoute('/settings/danger')({
  loader: ({ context }) => prefetch(context.queryClient, membersQuery),
  component: DangerTab,
});
