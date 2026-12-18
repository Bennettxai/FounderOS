import { expect, test, vi } from 'vitest';
import type { RemoteResult } from '../src/shared/workspace-data';
import { createDevices } from '../src/renderer/terminal/devices';

const local = { id: 'mac', name: 'MacBook', online: true, local: true };
const mini = { id: 'mini', name: 'Mac mini', online: true, local: false };
const studio = { ...mini, id: 'studio', name: 'Studio' };
const ws = { id: 'ws', name: 'Drafts', projectId: 'p', projectName: 'OS', type: 'worktree', branch: 'drafts', exists: true, path: '/remote', lastActivityAt: null };
const result = (id: string): RemoteResult => ({
  ok: true, projects: [{ id: 'p', name: 'OS', workspaces: [ws] }],
  terminals: [{ workspaceId: 'ws', terminalId: id, title: 'Shell', state: 'active', agent: null }],
});
function slowRead() {
  let resolve!: (result: RemoteResult) => void;
  const promise = new Promise<RemoteResult>(done => { resolve = done; });
  return { resolve, promise };
}
async function setup() {
  const api = {
    hosts: vi.fn(async () => ({ ok: true as const, hosts: [local, mini, studio] })),
    remote: vi.fn(async (id: string) => result(id)),
    createRemote: vi.fn(async () => ({ ok: true as const, terminalId: 'new' })),
    closeTerminal: vi.fn(async () => ({ ok: true as const })),
  };
  const devices = createDevices(api);
  await devices.read('manual');
  return { devices, api };
}

test('starts local, restores remote canvas sources once, and never starts a terminal on device change', async () => {
  const { devices, api } = await setup();
  expect(devices.getState().selected).toBeNull();
  expect(api.remote).not.toHaveBeenCalled();
  await devices.watch(['mini', 'mini', 'not-registered']);
  expect(api.remote).toHaveBeenCalledTimes(1);
  await devices.select('studio');
  expect(devices.getState().selected?.name).toBe('Studio');
  expect(devices.getState().remotes.get('studio')?.workspaces[0]?.cwd).toEqual({ hostId: 'studio', workspaceId: 'ws' });
  await devices.select(null);
  expect(devices.getState().selected).toBeNull();
  expect(devices.getState().remotes.get('mini')?.terminals).toHaveLength(1);
  expect(api.createRemote).not.toHaveBeenCalled();
  expect(api.closeTerminal).not.toHaveBeenCalled();
});

test('late results are scoped to their host and a failed read keeps its saved cards', async () => {
  const { devices, api } = await setup();
  const slow = slowRead();
  api.remote.mockReturnValueOnce(slow.promise);
  const first = devices.select('mini');
  await devices.select('studio');
  slow.resolve(result('fromMini'));
  await first;
  expect(devices.getState().selected?.id).toBe('studio');
  expect(devices.getState().remotes.get('mini')?.terminals[0]?.terminalId).toBe('fromMini');
  api.remote.mockRejectedValueOnce(new Error('Lost connection'));
  await devices.read('manual');
  expect(devices.getState().remotes.get('studio')).toMatchObject({
    error: 'Lost connection', current: false, terminals: [{ terminalId: 'studio' }],
  });
  api.hosts.mockResolvedValueOnce({ ok: true, hosts: [local, mini] });
  await devices.read('manual');
  expect(devices.getState().selected).toMatchObject({ id: 'studio', online: false });
  await expect(devices.start('studio', 'ws', 'codex')).rejects.toThrow();
  expect(api.createRemote).not.toHaveBeenCalled();
});

test('only creates in the chosen remote workspace, and a stale refresh cannot erase a new shell', async () => {
  const { devices, api } = await setup();
  await devices.select('mini');
  await expect(devices.start('studio', 'ws', 'codex')).rejects.toThrow();
  await expect(devices.start('mini', 'missing', 'claude')).rejects.toThrow();
  const slow = slowRead();
  api.remote.mockReturnValueOnce(slow.promise);
  const reading = devices.refresh('mini');
  expect(await devices.start('mini', 'ws', 'shell')).toBe('paradev/mini/ws/new');
  slow.resolve(result('before'));
  await reading;
  expect(api.createRemote.mock.calls).toEqual([[{ hostId: 'mini', workspaceId: 'ws', preset: 'shell' }]]);
  expect(devices.getState().remotes.get('mini')?.terminals.map(t => t.terminalId)).toEqual(['mini', 'new']);
  const ref = { hostId: 'mini', workspaceId: 'ws', terminalId: 'new' };
  await devices.end(ref);
  expect(api.closeTerminal).toHaveBeenCalledWith(ref);
  expect(devices.getState().remotes.get('mini')?.terminals.map(t => t.terminalId)).toEqual(['mini']);
  await devices.select('studio');
  await expect(devices.end({ ...ref, terminalId: 'mini' })).rejects.toThrow();
  expect(api.closeTerminal).toHaveBeenCalledTimes(1);
});

test('an old read cannot overwrite a second refresh after a shell has launched', async () => {
  const { devices, api } = await setup();
  await devices.select('mini');
  const stale = slowRead(), latest = slowRead();
  api.remote.mockReturnValueOnce(stale.promise).mockReturnValueOnce(latest.promise);
  const first = devices.refresh('mini');
  await devices.start('mini', 'ws', 'shell');
  const second = devices.refresh('mini');
  stale.resolve(result('old'));
  await first;
  latest.resolve(result('new'));
  await second;
  expect(devices.getState().remotes.get('mini')?.terminals[0]?.terminalId).toBe('new');
});

test('same-named remote workspaces lead with their distinct branch dates or short identities without renaming anything', async () => {
  const { devices, api } = await setup();
  const rows = [
    { ...ws, id: 'first', branch: 'drafts-2026-12-12-15-01-06' },
    { ...ws, id: 'later', branch: 'drafts-2026-12-11-15-01-06' },
    { ...ws, id: 'a1', name: 'App', branch: 'same' },
    { ...ws, id: 'b2', name: 'App', branch: 'same' },
    { ...ws, id: 'c3', name: 'Design' },
  ];
  api.remote.mockResolvedValueOnce({ ok: true, projects: [{ id: 'p', name: 'OS', workspaces: rows }], terminals: [] });
  await devices.select('mini');
  const names = devices.getState().remotes.get('mini')!.workspaces.map(w => w.name);
  expect(names).toEqual(['2026-12-12 · Drafts', '2026-12-11 · Drafts', 'a1 · App', 'b2 · App', 'Design']);
  expect(rows[0]?.name).toBe('Drafts');
});
