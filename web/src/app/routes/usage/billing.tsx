import { createFileRoute } from '@tanstack/react-router';
import { BillingScreen } from '@/modules/usage/billing';

/** /usage/billing (M11 §3.6). */
export const Route = createFileRoute('/usage/billing')({
  staticData: { connections: ['stripe'] },
  component: BillingRoute,
});

function BillingRoute() {
  const search = Route.useSearch();
  return <BillingScreen sample={!!search.sample} />;
}
