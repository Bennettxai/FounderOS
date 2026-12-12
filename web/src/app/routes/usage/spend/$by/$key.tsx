import { createFileRoute, notFound } from '@tanstack/react-router';
import type { Dim } from '@/modules/usage/api';
import { DrillSheet, isDim, type SpendSearch } from '@/modules/usage/spend';

/** /usage/spend/$by/$key (M11 §3.2): the drilldown sheet over the table; "~" is a key that's absent. */
export const Route = createFileRoute('/usage/spend/$by/$key')({
  staticData: { connections: [] },
  // An unknown dimension in the URL is a 404, not a crash on its label lookup.
  beforeLoad: ({ params }) => {
    if (!isDim(params.by)) throw notFound();
  },
  component: DrillRoute,
});

function DrillRoute() {
  const { by, key } = Route.useParams();
  const search = Route.useSearch() as SpendSearch;
  return <DrillSheet key={`${by}:${key}:${search.f ?? ''}`} by={by as Dim} keyId={key} search={search} />;
}
