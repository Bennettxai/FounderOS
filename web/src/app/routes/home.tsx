import { createFileRoute } from '@tanstack/react-router';
import { z } from 'zod';
import { homeQuery } from '@/modules/home/api';
import { HomeScreen } from '@/modules/home/home';
import { glanceQuery, PhoneHome } from '@/modules/home/phone/glance';
import { isPhoneNow, usePhone } from '@/app/frame/phone/use-phone';

/**
 * /home (M01 Home, spec/modules/M01-home.md §3): the owner view, moved from / in
 * 2.2 (P-apps.md §7: / redirects to the landing). ?sample=1 shows
 * invented fixtures, badged, with every action disabled. The aggregate is
 * the one request on the critical path; the team graph and thumbnails load
 * after first paint.
 */
const searchSchema = z.object({
  sample: z.literal(1).optional().catch(undefined),
});

export const Route = createFileRoute('/home')({
  validateSearch: searchSchema,
  staticData: { connections: ['miosa', 'stripe', 'llm'] },
  loaderDeps: ({ search }) => ({ sample: search.sample === 1 }),
  loader: ({ context, deps }) => {
    // W14-05: below 600 px Home is the phone glance, one lean read.
    if (isPhoneNow() && !deps.sample) void context.queryClient.prefetchQuery(glanceQuery);
    else void context.queryClient.prefetchQuery(homeQuery(deps.sample));
  },
  component: HomeRoute,
});

function HomeRoute() {
  const search = Route.useSearch();
  const phone = usePhone();
  return phone && search.sample !== 1 ? <PhoneHome /> : <HomeScreen sample={search.sample === 1} />;
}
