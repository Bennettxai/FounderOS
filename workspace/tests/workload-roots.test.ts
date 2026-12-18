import { expect, test, vi } from 'vitest';
import { workloadRoots } from '../src/main/hardware/roots';

test('a shell and its local Paradev workspace match by PID, then by unambiguous working directory', async () => {
  const rows = [
    { id: '1', name: 'Website', path: '/work/shop', projectName: 'Store' },
    { id: '2', name: 'Prod', path: '/work/art', projectName: 'Store' },
    { id: '3', name: 'Dev', path: '/work/art', projectName: 'Gallery' },
  ];
  const sessions = vi.fn(async () => [{ pid: 15, workspaceId: '2' }, { pid: 16, workspaceId: 'unknown' }]);
  const terminals = () => [{ pid: 12, cwd: '/work/shop', title: 'Shell' }, { pid: 13, cwd: '/work/art', title: 'Claude' }];
  const list = vi.fn(async () => rows);
  let time = 1000;
  const read = workloadRoots({ list, sessions, terminals, now: () => time });
  const values = await read();
  expect(values.get(15)).toEqual({ name: 'Prod', project: 'Store' });
  expect(values.get(12)).toEqual({ name: 'Website', project: 'Store' });
  expect(values.has(16)).toBe(false);
  expect(values.get(13)).toEqual({ name: 'Claude' });
  time += 2000;
  await read();
  expect(sessions).toHaveBeenCalledTimes(1);
  expect(list).toHaveBeenCalledTimes(1);
  sessions.mockResolvedValue([]);
  time += 35_000;
  expect((await read()).has(15)).toBe(false);
  expect(sessions).toHaveBeenCalledTimes(2);
  expect(list).toHaveBeenCalledTimes(2);
});

test('no Paradev service or failed refresh cannot hide FounderOS terminals or mislabel new ones', async () => {
  const read = workloadRoots({
    list: async () => { throw Error('unavailable'); },
    sessions: async () => { throw Error('unavailable'); },
    terminals: () => [{ pid: 2, cwd: '/private/home', title: 'Codex' }],
  });
  expect([...(await read())]).toEqual([[2, { name: 'Codex' }]]);
});
