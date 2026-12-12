import { createFileRoute } from '@tanstack/react-router';
import { brainGraphQuery, stateQuery } from '@/modules/brain/api';
import { BrainScreen, preloadStage } from '@/modules/brain/page';

/** `/brain` (W06-23): the one Brain page. The graph, then Ask, Recently learned, Files, Coverage and Engine health. */
export const Route = createFileRoute('/brain/')({
  staticData: { connections: ['optimalengine', 'llm'] },
  loader: ({ context }) => {
    void preloadStage();
    void context.queryClient.prefetchQuery(stateQuery);
    void context.queryClient.prefetchQuery(brainGraphQuery);
  },
  component: () => <BrainScreen />,
});
