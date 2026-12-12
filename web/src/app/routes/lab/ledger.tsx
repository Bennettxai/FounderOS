import { createFileRoute } from '@tanstack/react-router';
import { LedgerScreen } from '@/modules/lab/ledger';

/** /lab/ledger: calibration, predictors, predictions, tests, forecasts (M03 §3.7). */
export const Route = createFileRoute('/lab/ledger')({
  staticData: { connections: ['apify', 'contentlab'] },
  component: LedgerRoute,
});

function LedgerRoute() {
  const search = Route.useSearch();
  return <LedgerScreen search={search} />;
}
