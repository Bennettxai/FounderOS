// First: no eval under the page's CSP (W01-SEC-05c).
import './lib/zod-config';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { RouterProvider } from '@tanstack/react-router';
import { onlineManager } from '@tanstack/react-query';
import './index.css';
// Shell rules (W02): drag regions, the traffic-light inset, which mark shows where.
import './styles/shell.css';
import './styles/workspace.css';
import { syncAppearanceMirror } from './app/appearance';
import { startWindowBackgroundSync } from './app/shell/window-background';
import { createQueryClient } from './app/query-client';
import { createAppRouter } from './app/router';
import { Providers } from './app/providers';
import { restoreAtBoot } from './pwa/persist';
import { registerServiceWorker } from './pwa/register';

syncAppearanceMirror();
// W02-18: the Mac window's background follows the ground (no-op in a browser).
startWindowBackgroundSync();

// W14-20: TanStack Query assumes online until an event says otherwise; a
// phone opened offline must start offline, so reads pause on their last data.
if (typeof navigator !== 'undefined' && navigator.onLine === false) onlineManager.setOnline(false);

const queryClient = createQueryClient();
const router = createAppRouter(queryClient);

const root = document.getElementById('root');
if (!root) throw new Error('FounderOS: #root is missing from index.html');

// W06-11: the graph engine's spike page, in test builds only (VITE_FOS_TEST_HOOKS=1).
// A production build drops this branch and the page's chunk with it.
if (import.meta.env.VITE_FOS_TEST_HOOKS === '1' && location.pathname === '/__kg-spike') {
  void import('./graph/scene/spike/mount').then((m) => m.mountSpike(root));
} else if (import.meta.env.VITE_FOS_TEST_HOOKS === '1' && location.pathname === '/__instrument-lookdev') {
  // B-02: the Instrument look-dev page, in test builds only, like the spike.
  void import('./instrument/proto/mount').then((m) => m.mountLookdev(root));
} else if (import.meta.env.VITE_FOS_TEST_HOOKS === '1' && location.pathname === '/__canvas-engine') {
  // C-33 to C-35: the canvas engine's perf page, in test builds only, like the spike.
  void import('./canvas/testing/bench').then((m) => m.mountBench(root));
} else {
  // W14-20: the phone's last reads come back before the first route runs, so
  // an offline reload has them; W14-16: the service worker (production
  // builds on https or 127.0.0.1, never in Electron).
  void restoreAtBoot(queryClient)
    .catch(() => null)
    .then(() => {
      createRoot(root).render(
        <StrictMode>
          <Providers queryClient={queryClient}>
            <RouterProvider router={router} />
          </Providers>
        </StrictMode>,
      );
      void registerServiceWorker();
    });
}
