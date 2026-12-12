import { createFileRoute } from '@tanstack/react-router';
import { CreditsScreen } from '@/modules/usage/credits';

/** /usage/credits (M11 §3.4). */
export const Route = createFileRoute('/usage/credits')({
  staticData: { connections: ['miosa'] },
  component: CreditsRoute,
});

function CreditsRoute() {
  const search = Route.useSearch();
  return <CreditsScreen sample={!!search.sample} />;
}
