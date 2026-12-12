import { createFileRoute } from '@tanstack/react-router';
import { z } from 'zod';
import { skillsGraphQuery, skillsQuery, viewPrefsQuery } from '@/modules/skills/api';
import { SkillsListScreen } from '@/modules/skills/list';
import { SkillsTreeScreen } from '@/modules/skills/tree/screen';

/**
 * `/skills` (W07): the skill tree by default, the library list at ?view=list.
 * `?skill=<slug>` opens the reader; `?replay=1&t=<ISO date>` opens "Watch it
 * grow" paused at that date.
 */
const searchSchema = z.object({
  view: z.enum(['list']).optional().catch(undefined),
  skill: z.string().min(1).max(80).optional().catch(undefined),
  replay: z.coerce.number().int().min(1).max(1).optional().catch(undefined),
  t: z.string().max(40).optional().catch(undefined),
});

export const Route = createFileRoute('/skills/')({
  validateSearch: searchSchema,
  staticData: { connections: ['optimalengine'] },
  loaderDeps: ({ search }) => ({ view: search.view }),
  loader: ({ context, deps }) => {
    if (deps.view === 'list') void context.queryClient.prefetchQuery(skillsQuery({ status: 'all' }));
    else {
      void context.queryClient.prefetchQuery(skillsGraphQuery);
      void context.queryClient.prefetchQuery(viewPrefsQuery);
    }
  },
  component: SkillsRoute,
});

function SkillsRoute() {
  const { view } = Route.useSearch();
  return view === 'list' ? <SkillsListScreen /> : <SkillsTreeScreen />;
}
