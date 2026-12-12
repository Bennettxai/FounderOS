import { createFileRoute, Outlet } from '@tanstack/react-router';
import { statusQuery } from '@/modules/lab/api';
import { LabLayout } from '@/modules/lab/frame';
import { labSearchSchema } from '@/modules/lab/search';

/**
 * /lab and its six routes (M03 §3.1): the header, the mode banner, the run
 * strip, and the one sheet open over any Lab route from the URL (?post=,
 * ?event=, ?idea=, ?script=, ?test=, ?ask=, ?setup=; Back and Escape close).
 */
export const Route = createFileRoute('/lab')({
  validateSearch: labSearchSchema,
  staticData: { connections: ['apify', 'contentlab'] },
  loader: ({ context }) => void context.queryClient.prefetchQuery(statusQuery),
  component: LabRoute,
});

function LabRoute() {
  return (
    <LabLayout>
      <Outlet />
    </LabLayout>
  );
}
