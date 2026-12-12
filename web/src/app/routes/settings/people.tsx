import { createFileRoute } from '@tanstack/react-router';
import { membersQuery } from '@/modules/settings/api';
import { prefetch } from '@/modules/settings/frame';
import { PeopleTab } from '@/modules/settings/tabs/people';

export const Route = createFileRoute('/settings/people')({
  loader: ({ context }) => prefetch(context.queryClient, membersQuery),
  component: PeopleTab,
});
