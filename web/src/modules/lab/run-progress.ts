import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { runQuery } from './api';

/**
 * Run progress polling (M03 §3.3): every 4 s, 8 s after 2 minutes, 15 s after
 * 10 minutes, paused while the tab is hidden, stopping at a finish.
 */
export function runPollInterval(elapsedMs: number): number {
  if (elapsedMs >= 10 * 60_000) return 15_000;
  if (elapsedMs >= 2 * 60_000) return 8_000;
  return 4_000;
}

export const TERMINAL = new Set(['done', 'failed', 'stopped', 'refused']);

function useHidden(): boolean {
  const [hidden, setHidden] = useState(() => typeof document !== 'undefined' && document.visibilityState === 'hidden');
  useEffect(() => {
    const on = () => setHidden(document.visibilityState === 'hidden');
    document.addEventListener('visibilitychange', on);
    return () => document.removeEventListener('visibilitychange', on);
  }, []);
  return hidden;
}

export function useRunProgress(runId: string | null, startedAt: number | null) {
  const hidden = useHidden();
  return useQuery({
    ...runQuery(runId ?? 'none'),
    enabled: Boolean(runId),
    refetchIntervalInBackground: false,
    refetchInterval: (q) => {
      const state = q.state.data?.state;
      if (hidden || (state && TERMINAL.has(state))) return false;
      const began = startedAt ?? (q.state.data?.started_at ? Date.parse(q.state.data.started_at) : Date.now());
      return runPollInterval(Date.now() - began);
    },
  });
}
