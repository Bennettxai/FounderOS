import { describe, expect, test, vi } from 'vitest';
import { readJson } from '../src/main/workspaces/paradev';
import { createWorkspaceData } from '../src/main/workspaces/service';
import {
  HostsResultSchema, LocalTerminalRefSchema, RemoteCreateResultSchema, RemoteCreateSchema, RemoteResultSchema,
} from '../src/shared/workspace-data';

const home = '/Users/example';
const cli = '/bin/paradev';
const hostId = 'mini-id';
const workspaceId = 'ws-1';
const terminalId = 'term-1';
const ref = { hostId, workspaceId, terminalId };
const target = ['--host', hostId, '--workspace', workspaceId, '--terminal', terminalId];
const checkout = { hostId, id: workspaceId, worktreePath: '/Users/remote/one', worktreeExists: true, projectName: 'Atlas' };

function setup() {
  const answers: Record<string, unknown> = {
    'hosts list': [
      { id: hostId, name: 'Mini', online: 'yes' },
      { id: 'here', name: 'Laptop', online: 'no' },
      { id: 'studio-id', name: 'Studio', online: 'no' },
    ],
    status: { running: false, stale: true, hostId: 'here' },
    'ws list': [checkout],
    snapshot: { workspaces: [{ id: workspaceId, terminals: [{ id: terminalId, title: null, agent: null }] }] },
    'terminals read': { terminalId, text: 'previous\n\x1b[31mready\x1b[0m' },
    'terminals close': { terminalId, status: 'disposed' },
    'terminals create': { terminalId: 'created', status: 'active' },
  };
  const calls: string[][] = [];
  const isDir = vi.fn(() => false);
  const data = createWorkspaceData({
    home, repoPath: home + '/repo', isDir, reveal: vi.fn(), openUrl: vi.fn(),
    tools: async () => ({ env: {}, git: 'git', paradev: cli, searched: [] }),
    exec: async (file, args, options) => {
      calls.push([...args]);
      expect(file).toBe(cli);
      expect(options.cwd).toBe(home);
      const key = args.slice(0, args.findIndex(a => a.startsWith('--'))).join(' ');
      const stdout = Buffer.from(JSON.stringify(answers[key] ?? null));
      return { code: 0, stdout, stderr: '', timedOut: false, overflow: false, error: null };
    },
  });
  return { data, answers, calls, isDir };
}

describe('Paradev devices', () => {
  test('a notice before a status or receipt object does not cause an uncertain result', () => {
    expect(readJson('Update available\n{"terminalId":"t","status":"active"}')).toEqual({ terminalId: 't', status: 'active' });
  });

  test('an incomplete workspace list cannot be used to remove a card whose terminal is live', async () => {
    const { data, answers } = setup();
    expect(await data.remote(hostId)).toMatchObject({ ok: true });
    for (const missing of [[], [{ ...checkout, worktreeExists: undefined }], [{ ...checkout, worktreePath: null }]]) {
      answers['ws list'] = missing;
      expect(await data.remote(hostId)).toMatchObject({ ok: false });
    }
  });

  test('another workspace failing to load does not block an exact validated attachment or close', async () => {
    const { data, answers } = setup();
    answers['ws list'] = [checkout, { ...checkout, id: 'unrelated' }];
    answers.snapshot = { workspaces: [
      { id: workspaceId, terminals: [{ id: terminalId }] },
      { id: 'unrelated', layoutError: 'unknown', terminals: [] },
    ] };
    expect(await data.remote(hostId)).toMatchObject({ ok: false });
    expect(await data.remoteTerminalRoot(ref)).toMatchObject({ ok: true });
    expect(await data.closeTerminal(ref)).toMatchObject({ ok: true });
    answers.snapshot = { workspaces: [{ id: workspaceId, layoutError: 'unknown', terminals: [{ id: terminalId }] }] };
    expect(await data.remoteTerminalRoot(ref)).toMatchObject({ ok: false });
  });

  test('identifies this Mac even when the standalone daemon is stale and lists offline hosts', async () => {
    const { data, calls } = setup();
    const result = HostsResultSchema.parse(await data.hosts());
    expect(result).toEqual({ ok: true, hosts: expect.arrayContaining([
      { id: hostId, name: 'Mini', local: false, online: true },
      { id: 'here', name: 'Laptop', local: true, online: true },
      { id: 'studio-id', name: 'Studio', local: false, online: false },
    ]) });
    expect(calls).toContainEqual(['hosts', 'list', '--json']);
    expect(calls).toContainEqual(['status', '--json']);
  });

  test('never routes an ambiguous device or a missing local identity', async () => {
    const { data, answers, calls } = setup();
    answers.status = { hostId: 'not-listed' };
    expect(await data.hosts()).toMatchObject({ ok: false });
    answers.status = { hostId: 'here' };
    (answers['hosts list'] as unknown[]).push({ id: hostId, name: 'Another Mini', online: 'no' });
    expect(await data.remote(hostId)).toMatchObject({ ok: false });
    expect(calls.every(a => a[0] === 'hosts' || a[0] === 'status')).toBe(true);
  });

  test('lists only usable remote workspaces and their session metadata without registering local roots', async () => {
    const { data, answers, calls, isDir } = setup();
    answers['ws list'] = [
      checkout, { ...checkout, id: 'old', archivedAt: 123 }, { ...checkout, id: 'gone', worktreeExists: false },
      { ...checkout, id: 'unknown', worktreeExists: undefined }, { ...checkout, id: 'relative', worktreePath: '~/here' },
    ];
    answers.snapshot = { workspaces: [
      { id: workspaceId, terminals: [{ id: terminalId, title: 'Build', agent: { id: 'codex', state: 'idle' }, output: 'private' }] },
      { id: 'old', terminals: [{ id: 'hidden' }] },
    ] };
    const result = RemoteResultSchema.parse(await data.remote(hostId));
    expect(result).toEqual({ ok: true,
      projects: [{ id: 'name:Atlas', name: 'Atlas', workspaces: [
        expect.objectContaining({ id: workspaceId, path: checkout.worktreePath, exists: true }),
      ] }],
      terminals: [{ workspaceId, terminalId, title: 'Build', agent: 'codex', state: 'idle' }],
    });
    expect(calls).toContainEqual(['ws', 'list', '--host', hostId, '--json']);
    expect(calls).toContainEqual(['snapshot', '--host', hostId, '--json']);
    expect(isDir).not.toHaveBeenCalled();
    expect(data.knownRoots()).toEqual([home, home + '/repo']);
    expect(await data.terminalRoot(checkout.worktreePath)).toMatchObject({ ok: false });
    expect(await data.openInParadev(workspaceId)).toMatchObject({ ok: false });
  });

  test('stacked remote views share in-flight metadata reads but never screens or subsequent checks', async () => {
    const { data, calls, answers } = setup();
    const second = { ...ref, workspaceId: 'ws-2', terminalId: 'term-2' };
    answers['ws list'] = [checkout, { ...checkout, id: second.workspaceId }];
    answers.snapshot = { workspaces: [ref, second].map(t => ({ id: t.workspaceId, terminals: [{ id: t.terminalId }] })) };
    const opened = await Promise.all([data.remoteTerminalRoot(ref), data.remoteTerminalRoot(second)]);
    expect(opened.map(o => o.ok)).toEqual([true, true]);
    expect(opened[0]).toMatchObject({ attach: { screen: 'previous\r\nready' } });
    expect(opened[1]).not.toHaveProperty('attach.screen');
    for (const cmd of ['hosts', 'status', 'ws', 'snapshot']) expect(calls.filter(a => a[0] === cmd)).toHaveLength(1);
    expect(calls.filter(a => a[0] === 'terminals' && a[1] === 'read')).toHaveLength(2);
    answers.snapshot = { workspaces: [] };
    expect(await data.remoteTerminalRoot(ref)).toMatchObject({ ok: false });
    expect(calls.filter(a => a[0] === 'snapshot')).toHaveLength(2);
  });

  test('the host follows the attachment, sanitized screen read, and explicit end', async () => {
    const { data, calls } = setup();
    expect(await data.remoteTerminalRoot(LocalTerminalRefSchema.parse(ref))).toEqual({
      ok: true, cwd: home, attach: { file: cli, args: ['terminals', 'attach', ...target], screen: 'previous\r\nready' },
    });
    expect(await data.closeTerminal(ref)).toEqual({ ok: true });
    expect(calls.filter(a => a[0] === 'terminals')).toEqual([
      ['terminals', 'read', ...target, '--max-lines', '80', '--json'],
      ['terminals', 'close', ...target, '--json'],
    ]);
    for (const cmd of ['hosts', 'status', 'ws', 'snapshot']) expect(calls.filter(a => a[0] === cmd)).toHaveLength(2);
    expect(await data.remoteTerminalRoot({ workspaceId, terminalId })).toMatchObject({ ok: false });
    expect(calls.some(a => a.includes('--local'))).toBe(false);
  });

  test.each(['shell', 'claude', 'codex'] as const)('creates a %s only in the selected remote workspace', async preset => {
    const { data, calls } = setup();
    const result = await data.createRemote(RemoteCreateSchema.parse({ hostId, workspaceId, preset }));
    expect(RemoteCreateResultSchema.parse(result)).toEqual({ ok: true, terminalId: 'created' });
    expect(calls.filter(a => a[0] === 'terminals')).toEqual([
      ['terminals', 'create', '--host', hostId, '--workspace', workspaceId, ...(preset === 'shell' ? [] : ['--command', preset]), '--json'],
    ]);
  });

  test('no arbitrary commands, CLI flags, path substitutions or inconclusive receipts', async () => {
    const { data, answers, calls } = setup();
    const request = { hostId, workspaceId, preset: 'shell' } as const;
    for (const invalid of [{ hostId: '--local' }, { workspaceId: '../other' }, { preset: 'run arbitrary' }, { cwd: '/' }]) {
      expect(RemoteCreateSchema.safeParse({ ...request, ...invalid }).success).toBe(false);
    }
    expect(LocalTerminalRefSchema.safeParse({ ...ref, hostId: '--local' }).success).toBe(false);
    answers['terminals create'] = { terminalId: 'another', status: 'inactive' };
    answers['terminals close'] = { terminalId: 'another', status: 'disposed' };
    expect(await data.createRemote(request)).toMatchObject({ ok: false });
    expect(await data.closeTerminal(ref)).toMatchObject({ ok: false });
    expect(calls.filter(a => a[0] === 'terminals')).toHaveLength(2);
  });

  test.each(['here', 'studio-id', 'guessed', '', '--local'])('rejects local, offline, unknown or malformed target %j before routing', async id => {
    const { data, calls } = setup();
    const targetRef = { ...ref, hostId: id };
    expect(await data.remote(id)).toMatchObject({ ok: false });
    expect(await data.remoteTerminalRoot(targetRef)).toMatchObject({ ok: false });
    expect(await data.createRemote({ hostId: id, workspaceId, preset: 'shell' })).toMatchObject({ ok: false });
    expect(await data.closeTerminal(targetRef)).toMatchObject({ ok: false });
    expect(calls.every(a => a[0] === 'hosts' || a[0] === 'status')).toBe(true);
  });

  test('an unknown local identity, mismatched host, incomplete snapshot or stale pair never grants access', async () => {
    const { data, calls, answers } = setup();
    expect((await data.remote(hostId)).ok).toBe(true);
    for (const change of [{ hostId: 'here' }, { hostId: null }, { worktreeExists: false }, { archivedAt: 1 }, { id: 'other' }]) {
      answers['ws list'] = [{ ...checkout, ...change }];
      expect(await data.createRemote({ hostId, workspaceId, preset: 'shell' })).toMatchObject({ ok: false });
      expect(await data.remoteTerminalRoot(ref)).toMatchObject({ ok: false });
      expect(await data.closeTerminal(ref)).toMatchObject({ ok: false });
    }
    answers['ws list'] = [checkout];
    answers.snapshot = { workspaces: [] };
    expect(await data.remote(hostId)).toMatchObject({ ok: false });
    answers.snapshot = { workspaces: [{ id: workspaceId, layoutError: 'offline', terminals: [] }] };
    expect(await data.remote(hostId)).toMatchObject({ ok: false });
    answers.snapshot = { workspaces: [{ id: workspaceId, terminals: [{ id: 'other' }] }] };
    expect(await data.remoteTerminalRoot(ref)).toMatchObject({ ok: false });
    expect(await data.closeTerminal(ref)).toMatchObject({ ok: false });
    answers.status = { running: false };
    expect(await data.remote(hostId)).toMatchObject({ ok: false });
    expect(calls.some(a => a[0] === 'terminals' || a.includes('--local'))).toBe(false);
  });
});
