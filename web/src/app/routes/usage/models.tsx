import { createFileRoute } from '@tanstack/react-router';
import { ModelsScreen } from '@/modules/usage/models';

/** /usage/models (M11 §3.5). */
export const Route = createFileRoute('/usage/models')({
  staticData: { connections: ['llm'] },
  component: ModelsRoute,
});

function ModelsRoute() {
  const search = Route.useSearch();
  return <ModelsScreen search={search} />;
}
