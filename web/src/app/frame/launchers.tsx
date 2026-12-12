import * as React from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { toast } from '@/components/ui/toast';
import { getWorkspaceId } from '@/api/workspace';
import { canopyKeys, canopyStatusQuery, openCanopy, openDesktop } from '@/lib/launch';
import type { LauncherId } from '../nav';

/**
 * The launchers (W13 §4.5): Desktop and Canopy open a window, never a route.
 * In 2.2 they are rows in P's Apps drawer (D49, CR80), no longer sidebar
 * items. What a launcher click does. Desktop: Electron's window, or a new tab on
 * the desktop's own origin. Canopy: only in the FounderOS app on this Mac,
 * only when ready. A Canopy that can't open says why in a toast (with Set up
 * for not_set_up), unless the caller already shows why (`quiet`).
 */
export function useLaunch() {
  const qc = useQueryClient();
  const router = useRouter();
  return React.useCallback(
    /** `quiet`: the caller already shows why, so a launch that can't open says nothing more. */
    async (id: LauncherId, opts: { quiet?: boolean } = {}) => {
      if (id === 'desktop') {
        const r = await openDesktop();
        if (!r.ok) toast({ title: 'The desktop did not open', description: r.reason, tone: 'warn', id: 'launch-desktop' });
        return;
      }
      const ws = getWorkspaceId();
      const r = await openCanopy(ws, () => qc.fetchQuery(canopyStatusQuery(ws)));
      if (r.ok) return;
      // The hint follows the state this launch just read.
      void qc.invalidateQueries({ queryKey: canopyKeys.status(ws) });
      if (opts.quiet) return;
      toast({
        title: 'Canopy did not open',
        description: r.reason,
        tone: 'warn',
        id: 'launch-canopy',
        action: r.state === 'not_set_up' ? { label: 'Set up', onClick: () => void router.navigate({ href: '/compute#canopy' }) } : undefined,
      });
    },
    [qc, router],
  );
}
