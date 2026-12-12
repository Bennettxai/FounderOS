import { createFileRoute } from '@tanstack/react-router';
import { brainGraphQuery, ingestsQuery, stateQuery } from '@/modules/brain/api';
import { BrainScreen, preloadStage } from '@/modules/brain/page';

/** `/brain/files` (W06-23): the Brain page, scrolled to Files with focus on its heading. */
export const Route = createFileRoute('/brain/files')({
  staticData: { connections: ['optimalengine'] },
  loader: ({ context }) => {
    void preloadStage();
    void context.queryClient.prefetchQuery(stateQuery);
    void context.queryClient.prefetchQuery(brainGraphQuery);
    void context.queryClient.prefetchQuery(ingestsQuery);
  },
  component: () => <BrainScreen section="files" />,
});
