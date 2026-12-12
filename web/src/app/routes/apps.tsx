import { createFileRoute } from '@tanstack/react-router';
import { modulesQuery, appsStateQuery } from '@/modules/apps/api';
import { AppsPage } from '@/modules/apps/apps-page';

/** /apps (P-apps.md §3): the Apps list as a page, for the phone and for links. */
export const Route = createFileRoute('/apps')({
  staticData: { connections: [] },
  loader: ({ context }) => {
    void context.queryClient.prefetchQuery(modulesQuery);
    void context.queryClient.prefetchQuery(appsStateQuery);
  },
  component: AppsPage,
});
