import * as React from 'react';
import { QueryClientProvider, type QueryClient } from '@tanstack/react-query';
import { AppProvider } from '@/components/ui/app-provider';
import { AppErrorBoundary } from './errors';

/**
 * Root providers: appearance and ground (library), Query and the error
 * boundary. The workspace event stream opens inside the signed-in frame
 * (frame/app-frame.tsx), once a workspace is confirmed.
 */
export function Providers({ queryClient, children }: { queryClient: QueryClient; children: React.ReactNode }) {
  return (
    <AppProvider>
      <AppErrorBoundary>
        <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
      </AppErrorBoundary>
    </AppProvider>
  );
}
