import { createFileRoute } from '@tanstack/react-router';
import { BudgetsScreen } from '@/modules/usage/budgets';

/** /usage/budgets (M11 §3.3). */
export const Route = createFileRoute('/usage/budgets')({
  staticData: { connections: [] },
  component: BudgetsRoute,
});

function BudgetsRoute() {
  const search = Route.useSearch();
  return <BudgetsScreen sample={!!search.sample} />;
}
