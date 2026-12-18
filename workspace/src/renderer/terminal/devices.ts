import type { FounderosApi } from '../../shared/channels';
import { presetLabel, type PresetId } from '../../shared/presets';
import type { DeviceHost, LocalTerminal, LocalTerminalRef } from '../../shared/workspace-data';
import { externalPaneId } from '../space/sessions';
import { shouldRead, type ReadReason } from './workspace-list';
import { workspacesFromList, type Workspace } from './workspaces';

export type RemoteWorkspaces = {
  device: DeviceHost;
  workspaces: Workspace[];
  terminals: LocalTerminal[];
  target: string | null;
  current: boolean;
  reading: symbol | null;
  creating: boolean;
  ending: string | null;
  error: string | null;
};

type DevicesState = {
  hosts: DeviceHost[];
  selected: DeviceHost | null;
  remotes: Map<string, RemoteWorkspaces>;
  reading: boolean;
  error: string | null;
};

type Api = Pick<FounderosApi['workspaces'], 'hosts' | 'remote' | 'createRemote' | 'closeTerminal'>;
const message = (err: unknown) => err instanceof Error ? err.message : String(err);

/** Only the selected device and devices with cards on the canvas need a fresh session list. */
export function createDevices(api: Api) {
  let state: DevicesState = { hosts: [], selected: null, remotes: new Map(), reading: false, error: null };
  const listeners = new Set<() => void>();
  let lastStartedAt: number | null = null;
  let watched = new Set<string>();
  const set = (patch: Partial<DevicesState>) => {
    state = { ...state, ...patch };
    for (const notify of listeners) notify();
  };
  const update = (device: DeviceHost, patch: Partial<RemoteWorkspaces>) => {
    const next = {
      workspaces: [], terminals: [], target: null, error: null, current: false, reading: null, creating: false, ending: null,
      ...state.remotes.get(device.id), device, ...patch,
    };
    set({ remotes: new Map(state.remotes).set(device.id, next) });
  };
  const find = (id: string) => state.hosts.find(d => d.id === id && !d.local && d.online);

  async function refresh(id: string) {
    const device = find(id);
    const before = state.remotes.get(id);
    if (!device || before?.reading || before?.creating || before?.ending) return;
    const reading = Symbol();
    update(device, { reading });
    try {
      const result = await api.remote(id);
      const active = state.remotes.get(id)!;
      // A create or close that overtook this read owns the newer list.
      if (active.reading !== reading || !find(id)) return;
      if (!result.ok) throw new Error(result.error);
      const workspaces = workspacesFromList({ source: 'paradev', builtins: [], projects: result.projects }, id);
      update(device, {
        reading: null, workspaces, terminals: result.terminals, current: true, error: null,
        target: workspaces.some(w => w.id === active.target && w.exists) ? active.target : null,
      });
    } catch (err) {
      if (state.remotes.get(id)?.reading === reading) update(device, { reading: null, current: false, error: message(err) });
    }
  }

  async function read(reason: ReadReason) {
    const now = Date.now();
    if (!shouldRead(reason, { reading: state.reading, lastStartedAt, now })) return;
    lastStartedAt = now;
    set({ reading: true });
    try {
      const result = await api.hosts();
      if (!result.ok) throw new Error(result.error);
      const { selected } = state;
      const hosts = result.hosts;
      const match = (d: DeviceHost) => hosts.find(h => !h.local && h.id === d.id) ?? { ...d, online: false };
      set({ hosts, selected: selected && match(selected), error: null });
      for (const { device } of state.remotes.values()) {
        const next = match(device);
        if (!next.online) update(next, { reading: null, current: false, error: next.name + ' is offline.' });
      }
      const ids = new Set(watched);
      if (selected) ids.add(selected.id);
      await Promise.all(Array.from(ids, refresh));
    } catch (err) {
      set({ error: message(err) });
    } finally {
      set({ reading: false });
    }
  }

  function checked(id: string, workspaceId: string) {
    const data = state.remotes.get(id);
    if (state.selected?.id !== id || !find(id) || !data?.current ||
      !data.workspaces.some(w => w.id === workspaceId && w.exists)) throw new Error('Choose an available workspace on this device.');
    if (data.creating || data.ending) throw new Error('Wait for the current terminal change to finish.');
    return data;
  }

  return {
    getState: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    read, refresh,
    async watch(ids: string[]) {
      watched = new Set(ids);
      await Promise.all([...watched].filter(id => !state.remotes.has(id)).map(refresh));
    },
    async select(id: string | null) {
      const selected = id === null ? null : find(id);
      if (selected === undefined) return;
      set({ selected });
      if (selected) await refresh(selected.id);
    },
    target(hostId: string, target: string | null) {
      const data = state.remotes.get(hostId);
      if (data && state.selected?.id === hostId) update(data.device, { target });
    },
    async start(hostId: string, workspaceId: string, preset: PresetId) {
      const { device, terminals } = checked(hostId, workspaceId);
      update(device, { reading: null, creating: true, target: workspaceId });
      try {
        const result = await api.createRemote({ hostId, workspaceId, preset });
        if (!result.ok) throw new Error(result.error);
        const ref = { hostId, workspaceId, terminalId: result.terminalId };
        const created = { ...ref, title: presetLabel(preset), state: 'live', agent: preset === 'shell' ? null : preset };
        update(device, { terminals: [...terminals, created] });
        return externalPaneId(ref);
      } finally {
        update(device, { creating: false });
      }
    },
    async end(ref: LocalTerminalRef) {
      const { device, terminals } = checked(ref.hostId ?? '', ref.workspaceId);
      const remaining = terminals.filter(t => t.workspaceId !== ref.workspaceId || t.terminalId !== ref.terminalId);
      if (remaining.length === terminals.length) throw new Error('The session has already ended.');
      update(device, { reading: null, ending: externalPaneId(ref) });
      try {
        const result = await api.closeTerminal(ref);
        if (!result.ok) throw new Error(result.error);
        update(device, { terminals: remaining });
      } finally {
        update(device, { ending: null });
      }
    },
  };
}
