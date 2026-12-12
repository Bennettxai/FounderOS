import { createFileRoute } from '@tanstack/react-router';
import { z } from 'zod';
import { onboardingQuery } from '@/modules/settings/api';
import { prefetch } from '@/modules/settings/frame';
import { Welcome } from '@/modules/settings/welcome';

/** /welcome (M12 §3.9): first-run onboarding. `?again=1` reopens it from Setup. */
export const Route = createFileRoute('/welcome')({
  validateSearch: z.object({ again: z.coerce.boolean().optional().catch(undefined) }),
  loader: ({ context }) => prefetch(context.queryClient, onboardingQuery),
  component: WelcomeRoute,
});

function WelcomeRoute() {
  const { again } = Route.useSearch();
  return <Welcome again={!!again} />;
}
