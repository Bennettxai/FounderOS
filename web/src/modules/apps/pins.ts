import * as React from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from '@/components/ui/toast';
import { appsKeys, putPins, useAppsState, useModules, type AppsState } from './api';
import { rowsOf, type AppRow } from './drawer-model';

/**
 * Pins (P-apps.md §3, Q-P-6): modules a member puts in the rail under Apps,
 * in pin order, at most 6, per member (GET /apps/state, PUT /apps/pins).
 * C's rail reads `useAppPins()`; the drawer toggles them.
 */
export const MAX_PINS = 6;

/** The next pin list after toggling id; null when pinning would pass the cap. */
export function togglePin(current: readonly string[], id: string): string[] | null {
  if (current.includes(id)) return current.filter((m) => m !== id);
  if (current.length >= MAX_PINS) return null;
  return [...current, id];
}

/** Pinned rows in pin order, skipping ids the registry doesn't list (switched off). */
export function pinnedRows(state: Pick<AppsState, 'pins'> | undefined, rows: readonly AppRow[]): AppRow[] {
  if (!state) return [];
  const byId = new Map(rows.map((r) => [r.id, r]));
  return [...state.pins]
    .sort((a, b) => a.position - b.position)
    .map((p) => byId.get(p.module))
    .filter((r): r is AppRow => !!r);
}

export type AppPins = {
  /** The pinned modules, in rail order (at most 6). */
  pins: AppRow[];
  ids: string[];
  isPinned: (id: string) => boolean;
  /** Pin or unpin; pinning a 7th says why and changes nothing. */
  toggle: (id: string) => void;
  pending: boolean;
};

/** The rail's pins (C §3.11) and the drawer's Pin and Unpin. */
export function useAppPins(): AppPins {
  const qc = useQueryClient();
  const state = useAppsState();
  const modules = useModules();
  const rows = React.useMemo(() => rowsOf(modules.data?.modules ?? []), [modules.data]);
  const pins = React.useMemo(() => pinnedRows(state.data, rows), [state.data, rows]);
  const ids = React.useMemo(() => pins.map((p) => p.id), [pins]);
  const m = useMutation({
    mutationFn: putPins,
    onMutate: async (next: string[]) => {
      await qc.cancelQueries({ queryKey: appsKeys.state });
      const prev = qc.getQueryData<AppsState>(appsKeys.state);
      if (prev) qc.setQueryData<AppsState>(appsKeys.state, { ...prev, pins: next.map((module, position) => ({ module, position })) });
      return { prev };
    },
    onError: (err, _next, ctx) => {
      if (ctx?.prev) qc.setQueryData(appsKeys.state, ctx.prev);
      toast({ title: 'The pins were not saved', description: (err as Error).message, tone: 'warn', id: 'apps-pins' });
    },
    onSuccess: (st) => qc.setQueryData(appsKeys.state, st),
  });
  const toggle = React.useCallback(
    (id: string) => {
      const next = togglePin(ids, id);
      if (!next) {
        toast({ title: `At most ${MAX_PINS} apps can be pinned`, description: 'Unpin one first.', tone: 'warn', id: 'apps-pins-cap' });
        return;
      }
      m.mutate(next);
    },
    [ids, m],
  );
  return { pins, ids, isPinned: (id) => ids.includes(id), toggle, pending: m.isPending };
}
