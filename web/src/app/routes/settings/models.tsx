import { createFileRoute } from '@tanstack/react-router';
import { modelsQuery, membersQuery } from '@/modules/settings/api';
import { prefetch } from '@/modules/settings/frame';
import { ModelsTab } from '@/modules/settings/tabs/models';

export const Route = createFileRoute('/settings/models')({
  loader: ({ context }) => prefetch(context.queryClient, modelsQuery, membersQuery),
  component: ModelsTab,
});
