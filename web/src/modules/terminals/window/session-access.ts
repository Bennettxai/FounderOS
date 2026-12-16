import { useQuery } from '@tanstack/react-query';
import { useEffect } from 'react';
import type { TermGoSession } from '../api';
import type { FosTerm } from '../bridge';

/** Workspace visibility is not permission to type. Older rows with no creator fail closed. */
export function isSessionCreator(row: TermGoSession, userId: string | null): boolean {
  return !!userId && 'created_by' in row && row.created_by === userId;
}

/** The daemon lists the whole machine. Only cache live ids and status; the workspace API must also authorize each id. */
export function useLocalSessions(term: FosTerm | null, workspaceId: string | null) {
  const local = useQuery({
    queryKey: ['terminals', 'work', workspaceId],
    enabled: !!term,
    networkMode: 'always',
    // A newly opened PTY need not emit a status event. Recheck on every
    // mount even if another window just fetched the machine-wide list.
    staleTime: 0,
    gcTime: 0,
    retry: false,
    queryFn: async () => (await term!.list()).filter((s) => !s.exited && s.status !== 'exited').map(({ id, status }) => ({ id, status })),
  });
  const refreshLocal = local.refetch;
  useEffect(() => {
    if (!term) return;
    const refresh = () => void refreshLocal();
    const offExit = term.onExit(refresh);
    const offStatus = term.onStatus(refresh);
    return () => {
      offExit();
      offStatus();
    };
  }, [term, refreshLocal]);
  return local;
}
