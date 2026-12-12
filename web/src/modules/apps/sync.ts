import * as React from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useModuleStates } from '@/lib/modules';
import { invalidateApps } from './api';

/**
 * Manifests and pins load once and stay fresh for 5 minutes; a module
 * switch in Settings changes what the registry lists and which pins show,
 * so a change to the switches refetches both (P-apps.md §3 Speed).
 */
export function useAppsSync(): void {
  const qc = useQueryClient();
  const states = useModuleStates();
  const seen = React.useRef<number | null>(null);
  React.useEffect(() => {
    const at = states.dataUpdatedAt;
    if (!at) return;
    if (seen.current !== null && seen.current !== at) void invalidateApps(qc);
    seen.current = at;
  }, [states.dataUpdatedAt, qc]);
}
