import { createFileRoute } from '@tanstack/react-router';
import { z } from 'zod';
import { FootageScreen, FOOTAGE_TABS, type FootageTab } from '@/modules/studio/footage';

/** /studio/footage?tab=search|sources|dump|ingest&shot= (M02 §3.12, manager+). */
export const Route = createFileRoute('/studio/footage')({
  validateSearch: z.object({ shot: z.string().max(80).optional().catch(undefined) }),
  staticData: { connections: ['optimalengine'] },
  component: FootageRoute,
});

function FootageRoute() {
  const search = Route.useSearch() as { tab?: string; shot?: string };
  const navigate = Route.useNavigate();
  const tab: FootageTab = (FOOTAGE_TABS as readonly string[]).includes(search.tab ?? '') ? (search.tab as FootageTab) : 'search';
  return (
    <FootageScreen
      tab={tab}
      shot={search.shot}
      onTab={(t) => void navigate({ search: (s) => ({ ...s, tab: t }), replace: true })}
      onShot={(shot) => void navigate({ search: (s) => ({ ...s, shot }) })}
    />
  );
}
