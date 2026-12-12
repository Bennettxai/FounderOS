import { createFileRoute } from '@tanstack/react-router';
import { departmentsQuery, membersQuery, modulesQuery, profileQuery } from '@/modules/settings/api';
import { prefetch } from '@/modules/settings/frame';
import { WorkspaceTab } from '@/modules/settings/tabs/workspace';

export const Route = createFileRoute('/settings/')({
  loader: ({ context }) => prefetch(context.queryClient, profileQuery, modulesQuery, departmentsQuery, membersQuery),
  component: WorkspaceTab,
});
