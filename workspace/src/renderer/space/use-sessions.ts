import { useEffect, useMemo, useReducer, useState, useSyncExternalStore } from 'react';
import type { AppConfig } from '../../shared/channels';
import type { DeviceHost, LocalTerminal } from '../../shared/workspace-data';
import { founderos } from '../api';
import { createDevices } from '../terminal/devices';
import type { Workspace } from '../terminal/workspaces';
import { hasOpenPanes } from '../terminal/sidebar-model';
import { terminalSignals } from '../terminal/terminal-runtime';
import { sharedWorkspaceList, useWorkspaceListState, useWorkspaceRereads } from '../terminal/workspace-list';
import type { WorkspaceStores } from '../terminal/workspace-stores';
import { sessionsFor, watchSessions, type BuildSession } from './sessions';

export type SessionFeed = ReturnType<typeof useSessions> & {
  device?: DeviceHost;
  target?: Workspace;
  creating?: boolean;
  choose?(id: string | null): void;
};

export type Devices = ReturnType<typeof useDevices>;

export function useDevices(active: boolean) {
  const [store] = useState(() => createDevices(founderos.workspaces));
  useWorkspaceRereads(store, active);
  const state = useSyncExternalStore(store.subscribe, store.getState);
  const [revision, notify] = useReducer(n => n + 1, 0);
  useEffect(() => state.remotes.size ? terminalSignals.subscribeAll(notify) : undefined, [state.remotes.size]);
  const byId = useMemo(() => {
    const sessions = [...state.remotes.values()].flatMap(d => sessionsFor(d.workspaces, [], d.terminals, terminalSignals, d.device));
    return new Map(sessions.map(s => [s.paneId, s]));
  }, [state.remotes, revision]);
  const device = state.selected;
  const data = device && state.remotes.get(device.id);
  const remote: SessionFeed | null = device ? {
    device, byId, sessions: [...byId.values()].filter(s => s.attach?.hostId === device.id),
    workspaces: data?.workspaces ?? [],
    target: data?.workspaces.find(w => w.id === data.target),
    choose: id => store.target(device.id, id),
    creating: data?.creating,
    end: session => store.end(session.attach!),
    ending: data?.ending ?? null,
    refresh: () => void store.read('manual'),
    loading: !!data?.reading || !data,
    error: data?.error ?? state.error,
    current: data?.current ?? false,
  } : null;
  return { ...state, store, remote, byId };
}

/** Follow the shared workspace refresh clock. A failed refresh never closes a running session. */
export function useSessions(config: AppConfig, active: boolean, stores: WorkspaceStores, mapVisible = false) {
  const list = sharedWorkspaceList(config);
  useEffect(() => list.setKeep(id => hasOpenPanes(stores.peek(id)?.getState().tabs)), [list, stores]);
  useWorkspaceRereads(list, active);
  const state = useWorkspaceListState(list);
  const panes = useSyncExternalStore(stores.subscribe, stores.terminals);
  const [revision, notify] = useReducer(n => n + 1, 0);
  useEffect(() => terminalSignals.subscribeAll(notify), []);
  const [external, setExternal] = useState<LocalTerminal[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [synced, setSynced] = useState<number | null>(null);
  const [reading, setReading] = useState(false);
  const [ending, setEnding] = useState<string | null>(null);

  useEffect(() => {
    if (!active || state.source !== 'paradev' || ending) return;
    let live = true;
    const read = async () => {
      setReading(true);
      try {
        const result = await founderos.workspaces.terminals();
        if (!live) return;
        if (!result.ok) return setError(result.error);
        setExternal(result.terminals);
        setSynced(state.readAt);
        setError(null);
      } catch (err) {
        if (live) setError(String(err));
      } finally {
        if (live) setReading(false);
      }
    };
    const stop = mapVisible ? watchSessions(read, () => !document.hidden) : void read();
    return () => { live = false; stop?.(); };
  }, [active, mapVisible, state.readAt, state.source, ending]);

  const sessions = useMemo(() => sessionsFor(state.workspaces, panes, external, terminalSignals),
    [state.workspaces, panes, external, revision]);
  const byId = useMemo(() => new Map(sessions.map(s => [s.paneId, s])), [sessions]);

  async function end(session: BuildSession) {
    if (!session.attach) {
      stores.endTerminal(session.paneId);
      return;
    }
    const ref = session.attach;
    setEnding(session.paneId);
    try {
      const result = await founderos.workspaces.closeTerminal(ref);
      if (!result.ok) throw new Error(result.error);
      setExternal(old => old.filter(t => t.workspaceId !== ref.workspaceId || t.terminalId !== ref.terminalId));
    } finally {
      setEnding(null);
    }
  }

  return {
    sessions, byId, end, ending,
    workspaces: state.workspaces,
    refresh: () => void list.read('manual'),
    loading: state.reading || (reading && state.source === 'paradev' && active),
    error: state.error ?? state.paradevError ?? error,
    current: !error && synced !== null && synced === state.readAt && state.source === 'paradev',
  };
}
