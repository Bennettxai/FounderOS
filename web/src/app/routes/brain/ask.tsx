import { createFileRoute } from '@tanstack/react-router';
import { z } from 'zod';
import { asksQuery, brainGraphQuery, stateQuery } from '@/modules/brain/api';
import { BrainScreen, preloadStage } from '@/modules/brain/page';

/** `/brain/ask?q=` (W06-23): the Brain page, scrolled to Ask; a question from Cmd K is asked there once. */
const brainAskSearch = z.object({
  q: z.string().trim().min(1).optional().catch(undefined),
});

export const Route = createFileRoute('/brain/ask')({
  validateSearch: brainAskSearch,
  staticData: { connections: ['optimalengine', 'llm'] },
  loader: ({ context }) => {
    void preloadStage();
    void context.queryClient.prefetchQuery(stateQuery);
    void context.queryClient.prefetchQuery(brainGraphQuery);
    void context.queryClient.prefetchQuery(asksQuery);
  },
  component: AskRoute,
});

function AskRoute() {
  const { q } = Route.useSearch();
  return <BrainScreen section="ask" question={q} />;
}
