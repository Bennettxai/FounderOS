import { MutationCache, QueryClient } from '@tanstack/react-query';
import { isViewOnly, ViewOnlyError } from '@/pwa/write-guard';

export function createQueryClient(): QueryClient {
  return new QueryClient({
    // W14-03: no mutation starts from a view-only screen at phone width. The
    // API client's guard (src/api/client.ts) refuses the request itself; this
    // stops the mutation before its optimistic update. The phone's allowed
    // writes (capture, mark read, the avatar picker) mark themselves
    // meta.phoneWrite.
    mutationCache: new MutationCache({
      onMutate: (_vars, mutation) => {
        if (isViewOnly() && mutation.options.meta?.phoneWrite !== true) throw new ViewOnlyError('MUTATION', String(mutation.options.mutationKey ?? ''));
      },
    }),
    defaultOptions: {
      queries: {
        // The event stream (§6.5) invalidates by topic, so data stays fresh without polling.
        staleTime: 30_000,
        retry: 1,
        refetchOnWindowFocus: false,
      },
    },
  });
}
