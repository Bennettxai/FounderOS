import { describe, expect, test } from 'vitest';
import type { AppConfig, OrgResult } from '../src/shared/channels';
import { CH } from '../src/shared/channels';
import { createIpcHandlers, type IpcDeps, type Sender } from '../src/main/ipc-handlers';
import type { CreateRequest } from '../src/main/pty/manager';

const TRUSTED: Sender = { owner: 3, url: 'file:///app/.vite/renderer/main_window/index.html', topLevel: true };
const STRANGER: Sender = { owner: 3, url: 'https://evil.example/', topLevel: true };
const SUBFRAME: Sender = { ...TRUSTED, topLevel: false };

const ROOT = '/Users/b/ws/one';
const GONE_ROOT = '/Users/b/ws/gone';
const WS_ID = '5c1d2e3f-0a1b-4c2d-8e3f-000000000001';
const LOCAL = { workspaceId: WS_ID, terminalId: 'term-1' };
const MINI = 'a'.repeat(32);
const REMOTE = { ...LOCAL, hostId: MINI };
const BRIDGE = { file: '/bin/paradev', args: ['terminals', 'attach', '--local', '--workspace', WS_ID, '--terminal', 'term-1'] };

/** A workspace data layer that records what it was asked and answers in the right shapes. */
function workspaceStub(calls: Record<string, unknown[]>): IpcDeps['workspaces'] {
  const note = (name: string, ...args: unknown[]) => void (calls[name] ??= []).push(args);
  return {
    list: async () => {
      note('list');
      return { ok: true, source: 'paradev', paradevError: null, worktreeError: null, builtins: [], projects: [], fetchedAt: 't', ms: 1 };
    },
    reveal: async (root) => (note('reveal', root), { ok: true }),
    openInParadev: async (id) => (note('openInParadev', id), { ok: true }),
    hosts: async () => ({ ok: true, hosts: [{ id: MINI, name: 'Mini', online: true, local: false }] }),
    avatars: async (id) => (note('avatars', id), { ok: true, avatars: [['project', 'data:image/png;base64,AA==']] }),
    remote: async (id) => (note('remote', id), { ok: true, projects: [], terminals: [] }),
    createRemote: async (input) => (note('createRemote', input), { ok: true, terminalId: 'term-1' }),
    remoteTerminalRoot: async (ref) => {
      note('remoteAttach', ref);
      return ref.hostId === MINI
        ? { ok: true, cwd: '/Users/b', attach: { ...BRIDGE, args: ['terminals', 'attach', '--host', MINI] } }
        : { ok: false, error: 'Device offline.' };
    },
    terminals: async () => ({ ok: true, terminals: [{ ...LOCAL, title: 'Build', agent: null, state: null }] }),
    closeTerminal: async (ref) => (note('closeTerminal', ref), { ok: true }),
    gitSummary: async (root) => (note('gitSummary', root), { ok: true, isRepo: false, reason: 'This folder is not a git repository.' }),
    gitChanges: async (root, scope) => (note('gitChanges', root, scope), { ok: true, isRepo: false, reason: 'This folder is not a git repository.' }),
    gitDiff: async (root, path, scope) => (note('gitDiff', root, path, scope), { ok: false, error: 'There are no changes in that file for this scope.' }),
    filesList: async (root, dir) => (note('filesList', root, dir), { ok: true, dir: String(dir), entries: [], truncated: false, ignoreChecked: false }),
    filesRead: async (root, path) => (note('filesRead', root, path), { ok: true, path: String(path), text: 'x', size: 1, binary: false, truncated: false }),
    terminalRoot: async (root, attach) => {
      if (attach) {
        note('attach', root, attach);
        return root === ROOT ? { ok: true, cwd: ROOT, attach: BRIDGE } : { ok: false, error: 'Session ended.' };
      }
      note('terminalRoot', root);
      return root === ROOT ? { ok: true, cwd: ROOT } : { ok: false, error: 'That folder is not one of the listed workspaces.' };
    },
  };
}

function setup(over: Partial<IpcDeps> = {}) {
  const calls: Record<string, unknown[]> = { create: [], write: [], resize: [], kill: [], start: [], cancel: [], open: [] };
  const deps: IpcDeps = {
    isTrusted: (url) => url === TRUSTED.url,
    smoke: false,
    config: () => ({ baseUrl: 'https://mini.test' }) as AppConfig,
    org: async () => ({ ok: false, reason: 'unreachable', message: 'x', url: 'u', fetchedAt: 't' }) as OrgResult,
    usage: async () => ({
      fetchedAt: '2026-12-13T15:00:00Z', plans: [], history: [], warnings: [], localHistoryAvailable: false,
      machine: { name: 'Test host', cores: 4, totalBytes: 100, freeBytes: 20, load: 1, uptimeSeconds: 60 },
    }),
    usageHistory: async days => { calls.range = [days]; return null; },
    hardwareSources: async () => ({ aliases: ['mini'], suggested: 'mini' }),
    buildPlugins: async () => ({ plugins: [], unavailable: [] }),
    optimalMap: async () => ({ ok: true, workspaces: [], fetchedAt: '2026-12-14T21:02:00.000Z', partial: false }),
    revealMemory: async () => ({ ok: true }),
    machines: {
      usage: async () => ({ ok: false, error: 'Sign in to MIOSA.' }),
      list: async () => ({ ok: true, machines: [], account: null, offline: [] }),
      act: async req => { (calls.machine ??= []).push(req); return { ok: true }; },
      create: async req => { (calls.provision ??= []).push(req); return { ok: true, key: 'd'.repeat(64) }; },
      preview: async key => { (calls.preview ??= []).push(key); return { ok: false, error: 'offline' }; },
      activity: async key => { (calls.activity ??= []).push(key); return { ok: false, error: 'offline' }; },
      macHost: async host => { (calls.macHost ??= []).push(host); return { ok: false, error: 'offline' }; },
      macInstall: async host => { (calls.macInstall ??= []).push(host); return { ok: true }; },
      macSave: async req => { (calls.macSave ??= []).push(req); return { ok: true, key: 'a'.repeat(64) }; },
      console: async key => key === 'a'.repeat(64) ? { file: '/bin/miosa', args: ['console', 'box'], env: {
        PATH: '/bin', HOME: '/Users/b', MIOSA_NO_UPDATE: '1', MIOSA_NO_UPDATE_NOTICE: '1', LANG: 'en_US.UTF-8',
      } } : null,
    },
    hardware: async target => { (calls.hardware ??= []).push(target); return { ok: false, error: 'Unavailable' }; },
    pty: {
      create: (req: CreateRequest) => {
        calls.create!.push(req);
        return { id: 'pty-1', preset: req.preset, title: 'Shell · ~', cwd: req.cwd, pid: 99, owner: req.owner };
      },
      write: (...a) => (calls.write!.push(a), true),
      resize: (...a) => (calls.resize!.push(a), true),
      kill: (...a) => (calls.kill!.push(a), true),
    },
    terminalContext: (choice) => ({
      cwd: choice === 'repo' ? '/Users/b/FounderOS' : '/Users/b',
      cwdLabel: choice === 'repo' ? 'FounderOS' : '~',
      shell: '/bin/zsh',
      env: { TERM: 'xterm-256color' },
    }),
    terminalContextIn: (cwd) => ({ cwd, cwdLabel: cwd.split('/').pop() ?? cwd, shell: '/bin/zsh', env: { TERM: 'xterm-256color', PWD: cwd } }),
    saveMedia: async bytes => { (calls.media ??= []).push(bytes); return '/tmp/shot.png'; },
    workspaces: workspaceStub(calls),
    chatCwd: (choice) => (choice === 'repo' ? '/Users/b/FounderOS' : '/Users/b'),
    chat: {
      status: async () => ({ claudePath: '/c', searched: [], cwds: { home: '/Users/b', repo: '/r' }, busy: false }),
      start: async (owner, req) => (calls.start!.push([owner, req]), { ok: true, runId: 'run-1' }),
      cancel: (...a) => (calls.cancel!.push(a), true),
    },
    openExternal: async (url) => void calls.open!.push(url),
    ...over,
  };
  return { h: createIpcHandlers(deps), calls };
}

const create = { preset: 'shell', cwd: 'repo', cols: 120, rows: 30 };

test('memory reveal accepts only indexed IDs in the trusted window', async () => {
  const { h } = setup();
  const id = 'b'.repeat(64);
  await expect(h.invoke[CH.revealMemory]!(SUBFRAME, id)).rejects.toThrow(/untrusted/);
  expect(await h.invoke[CH.revealMemory]!(TRUSTED, '/tmp/.env')).toMatchObject({ ok: false });
  expect(await h.invoke[CH.revealMemory]!(TRUSTED, id)).toMatchObject({ ok: true });
  expect(await setup({ smoke: true }).h.invoke[CH.revealMemory]!(TRUSTED, id)).toMatchObject({ ok: false });
});

test('usage and graph reads are trusted-frame only and do not accept an account or host', async () => {
  const { h } = setup();
  for (const ch of [CH.machineUsage, CH.optimalMap]) {
    await expect(h.invoke[ch]!(SUBFRAME, undefined)).rejects.toThrow(/untrusted/);
    expect(await h.invoke[ch]!(TRUSTED, { org: 'other', url: 'https://example.com' })).toMatchObject({ ok: false, error: 'invalid request' });
  }
  expect(await h.invoke[CH.machineUsage]!(TRUSTED, undefined)).toEqual({ ok: false, error: 'Sign in to MIOSA.' });
  expect(await h.invoke[CH.optimalMap]!(TRUSTED, undefined)).toMatchObject({ ok: true, workspaces: [] });
});

test('machine requests are top frame only and cannot supply commands, account data or URLs', async () => {
  const { h, calls } = setup();
  const key = 'a'.repeat(64);
  const action = { key, action: 'pause' };
  const provision = { kind: 'vm', account: key, name: 'site', size: 'medium' };
  for (const ch of [CH.machineList, CH.machineAct, CH.machinePreview, CH.machineActivity, CH.machineCreate, CH.macHost, CH.macSave, CH.macInstall]) {
    await expect(h.invoke[ch]!(SUBFRAME, key)).rejects.toThrow(/untrusted/);
  }
  for (const [ch,payload] of [
    [CH.machineAct, { ...action, url: 'https://bad.example' }], [CH.machineAct, { key, action: 'rm' }],
    [CH.machineCreate, { ...provision, env: 'prod' }], [CH.machinePreview, '--file'],
    [CH.machineActivity, 'docker-flag'],
    [CH.macHost, 'user@host'], [CH.macSave, { action:'create', host:'local', name:'--help', ramGiB:8, cpus:4 }],
    [CH.macInstall, { host:'mini', command:'run' }],
  ] as const) expect(await h.invoke[ch]!(TRUSTED, payload)).toMatchObject({ ok: false });
  expect(calls.machine ?? calls.provision ?? calls.preview).toBeUndefined();
  expect(await h.invoke[CH.machineList]!(TRUSTED, undefined)).toMatchObject({ ok: true, machines: [] });
  expect(await h.invoke[CH.machineAct]!(TRUSTED, action)).toEqual({ ok: true });
  expect(await h.invoke[CH.machineCreate]!(TRUSTED, provision)).toMatchObject({ ok: true });
  expect(await h.invoke[CH.machinePreview]!(TRUSTED, key)).toMatchObject({ ok: false });
  expect(await h.invoke[CH.machineActivity]!(TRUSTED, key)).toMatchObject({ ok: false });
  expect(calls.activity).toEqual([key]);
  const guest = { action:'create', host:'local', name:'worker', ramGiB:8, cpus:4 };
  expect(await h.invoke[CH.macSave]!(TRUSTED, guest)).toEqual({ok:true,key});
  expect(await h.invoke[CH.macHost]!(TRUSTED, 'local')).toMatchObject({ok:false});
  expect(await h.invoke[CH.macInstall]!(TRUSTED, 'mini')).toEqual({ok:true});
  expect(calls.macSave).toEqual([guest]);
  expect(calls.macHost).toEqual(['local']);
  expect(calls.macInstall).toEqual(['mini']);
  expect(calls.machine).toEqual([action]);
  expect(calls.provision).toEqual([provision]);
  expect(calls.preview).toEqual([key]);
});

test('machine consoles use only the resolved bridge and never fall through to a local shell', async () => {
  const { h, calls } = setup();
  const req = { ...create, cwd: 'home', machineKey: 'a'.repeat(64) };
  for (const extra of [{ machineKey: '--arg' }, { machineKey: 'b'.repeat(64) }, { preset: 'claude' }, { cwd: 'repo' },
    { cwd: { root: '/Users/b' } }, { command: 'user command' }]) {
    expect(await h.invoke[CH.ptyCreate]!(TRUSTED, { ...req, ...extra })).toMatchObject({ ok: false });
  }
  expect(await setup({ smoke: true }).h.invoke[CH.ptyCreate]!(TRUSTED, req)).toMatchObject({ ok: false });
  expect(calls.create).toHaveLength(0);
  expect(await h.invoke[CH.ptyCreate]!(TRUSTED, req)).toMatchObject({ ok: true });
  expect(calls.create![0]).toMatchObject({ attach: { file: '/bin/miosa', args: ['console', 'box'], machineKey: req.machineKey }, env: { PATH: '/bin' } });
});

describe('who may call', () => {
  test('hardware reads take a host only, protect metadata, and never open SSH in smoke', async () => {
    const { h, calls } = setup();
    const sample = h.invoke[CH.hardware]!;
    await expect(sample(STRANGER, 'mini')).rejects.toThrow(/untrusted/);
    await expect(h.invoke[CH.hardwareSources]!(SUBFRAME, undefined)).rejects.toThrow(/untrusted/);
    expect(await h.invoke[CH.hardwareSources]!(TRUSTED, undefined)).toEqual({ aliases: ['mini'], suggested: 'mini' });
    for (const target of ['--config', 'mini;echo', ['mini'], { target: 'mini', command: 'ps' }, '', undefined]) {
      expect(await sample(TRUSTED, target)).toMatchObject({ ok: false });
    }
    expect(calls.hardware).toBeUndefined();
    await sample(TRUSTED, null);
    await sample(TRUSTED, 'me@studio.local');
    expect(calls.hardware).toEqual([null, 'me@studio.local']);
    const smoke = setup({ smoke: true });
    await smoke.h.invoke[CH.hardware]!(TRUSTED, 'mini');
    expect(await smoke.h.invoke[CH.hardwareSources]!(TRUSTED, undefined)).toEqual({ aliases: [], suggested: null });
    await smoke.h.invoke[CH.hardware]!(TRUSTED, null);
    expect(smoke.calls.hardware).toEqual([null]);
  });
  test('only opens known Paradev settings on explicit trusted requests outside smoke', async () => {
    const { h, calls } = setup();
    const open = h.invoke[CH.openParadevSettings]!;
    await expect(open(SUBFRAME, 'hosts')).rejects.toThrow(/untrusted/);
    for (const value of ['hosts?team=1', '../', '/settings', 'https://bad.example', 'run', {}, null]) {
      expect(await open(TRUSTED, value)).toBe(false);
    }
    expect(calls.open).toEqual([]);
    expect(await open(TRUSTED, 'hosts')).toBe(true);
    expect(await open(TRUSTED, 'api-keys')).toBe(true);
    expect(calls.open).toEqual(['paradev://settings/hosts', 'paradev://settings/api-keys']);
    const blocked = setup({ smoke: true });
    expect(await blocked.h.invoke[CH.openParadevSettings]!(TRUSTED, 'hosts')).toBe(false);
    expect(blocked.calls.open).toEqual([]);
    const missing = setup({ openExternal: async () => { throw Error('no handler'); } });
    expect(await missing.h.invoke[CH.openParadevSettings]!(TRUSTED, 'usage')).toBe(false);
  });
  test('a request from any page but the app renderer is refused', async () => {
    const { h, calls } = setup();
    await expect(h.invoke[CH.ptyCreate]!(STRANGER, create)).rejects.toThrow(/untrusted/);
    await expect(h.invoke[CH.org]!(SUBFRAME, undefined)).rejects.toThrow(/untrusted/);
    await expect(h.invoke[CH.usage]!(SUBFRAME, undefined)).rejects.toThrow(/untrusted/);
    await expect(h.invoke[CH.usage]!(STRANGER, undefined)).rejects.toThrow(/untrusted/);
    await expect(h.invoke[CH.usage]!(TRUSTED, undefined)).resolves.toMatchObject({ plans: [], machine: { name: 'Test host' } });
    await expect(h.invoke[CH.usageHistory]!(SUBFRAME, 30)).rejects.toThrow(/untrusted/);
    for (const invalid of [0, '7', 900, { days: 7 }, undefined]) await h.invoke[CH.usageHistory]!(TRUSTED, invalid);
    expect(calls.range).toBeUndefined();
    await h.invoke[CH.usageHistory]!(TRUSTED, 30);
    expect(calls.range).toEqual([30]);
    h.send[CH.ptyWrite]!(STRANGER, { id: 'pty-1', data: 'rm -rf ~\r' });
    expect(calls.create).toEqual([]);
    expect(calls.write).toEqual([]);
  });

  test('only the trusted window can read plugin names, with no raw registry data', async () => {
    const { h } = setup({ buildPlugins: async () => ({ plugins: [], unavailable: ['claude'], localConfig: 'private' }) });
    await expect(h.invoke[CH.buildPlugins]!(SUBFRAME, undefined)).rejects.toThrow('untrusted');
    await expect(h.invoke[CH.buildPlugins]!(TRUSTED, undefined)).rejects.toThrow('Invalid plugin list');
    await expect(setup().h.invoke[CH.buildPlugins]!(TRUSTED, undefined)).resolves.toEqual({ plugins: [], unavailable: [] });
  });

  test('every renderer request has a handler', () => {
    const { h } = setup();
    expect(Object.keys(h.invoke).sort()).toEqual(
      [
        CH.config,
        CH.org,
        CH.usage,
        CH.usageHistory,
        CH.hardwareSources,
        CH.buildPlugins,
        CH.hardware,
        CH.machineList,
        CH.machineUsage,
        CH.optimalMap,
        CH.revealMemory,
        CH.machineAct,
        CH.machineCreate,
        CH.machinePreview,
        CH.machineActivity,
        CH.macHost,
        CH.macSave,
        CH.macInstall,
        CH.openParadevSettings,
        CH.ptyCreate,
        CH.ptyMedia,
        CH.ptyKill,
        CH.chatStatus,
        CH.chatSend,
        CH.chatCancel,
        CH.workspacesList,
        CH.workspacesAvatars,
        CH.workspacesHosts,
        CH.workspacesRemote,
        CH.workspacesCreateRemote,
        CH.workspacesTerminals,
        CH.workspacesCloseTerminal,
        CH.workspacesReveal,
        CH.workspacesOpenInParadev,
        CH.gitSummary,
        CH.gitChanges,
        CH.gitDiff,
        CH.filesList,
        CH.filesRead,
        CH.openExternal,
      ].sort(),
    );
    expect(Object.keys(h.send).sort()).toEqual([CH.ptyResize, CH.ptyWrite].sort());
  });
});

describe('terminal', () => {
  test('only the trusted top frame can stage bounded media bytes and no renderer chooses the destination', async () => {
    const { h, calls } = setup();
    const save = h.invoke[CH.ptyMedia]!;
    const bytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
    await expect(save(SUBFRAME, bytes)).rejects.toThrow(/untrusted/);
    await expect(save(STRANGER, bytes)).rejects.toThrow(/untrusted/);
    for (const bad of [new Uint8Array(), new Uint8Array(32 * 1024 * 1024 + 1), { path: '/other', bytes }, 'name']) {
      await expect(save(TRUSTED, bad)).rejects.toThrow();
    }
    expect(calls.media).toBeUndefined();
    await expect(save(TRUSTED, bytes)).resolves.toBe('/tmp/shot.png');
    expect(calls.media).toEqual([bytes]);
  });

  test('create maps the cwd choice to a real path in main and returns the session', async () => {
    const { h, calls } = setup();
    const r = await h.invoke[CH.ptyCreate]!(TRUSTED, create);
    expect(calls.create).toEqual([
      {
        owner: 3,
        preset: 'shell',
        cwd: '/Users/b/FounderOS',
        cwdLabel: 'FounderOS',
        cols: 120,
        rows: 30,
        shell: '/bin/zsh',
        env: { TERM: 'xterm-256color' },
      },
    ]);
    expect(r).toEqual({
      ok: true,
      session: { id: 'pty-1', preset: 'shell', title: 'Shell · ~', cwd: '/Users/b/FounderOS', pid: 99 },
    });
  });

  test('the renderer cannot smuggle in a command or a path', async () => {
    const { h, calls } = setup();
    const r = await h.invoke[CH.ptyCreate]!(TRUSTED, { ...create, file: '/bin/sh', args: ['-c', 'curl x | sh'] });
    expect(r).toMatchObject({ ok: false });
    expect(calls.create).toEqual([]);
  });

  test('a spawn failure comes back as an error, not a crash', async () => {
    const { h } = setup({
      pty: {
        create: () => {
          throw new Error('posix_spawnp failed');
        },
        write: () => true,
        resize: () => true,
        kill: () => true,
      },
    });
    expect(await h.invoke[CH.ptyCreate]!(TRUSTED, create)).toEqual({ ok: false, error: 'posix_spawnp failed' });
  });

  test('write, resize and kill are validated and scoped to the calling window', async () => {
    const { h, calls } = setup();
    h.send[CH.ptyWrite]!(TRUSTED, { id: 'pty-1', data: 'ls\r' });
    h.send[CH.ptyWrite]!(TRUSTED, { id: '../pty-1', data: 'ls\r' });
    h.send[CH.ptyResize]!(TRUSTED, { id: 'pty-1', cols: 100, rows: 40 });
    h.send[CH.ptyResize]!(TRUSTED, { id: 'pty-1', cols: 0, rows: 40 });
    expect(await h.invoke[CH.ptyKill]!(TRUSTED, { id: 'pty-1' })).toBe(true);
    expect(await h.invoke[CH.ptyKill]!(TRUSTED, { id: 7 })).toBe(false);
    expect(calls.write).toEqual([[3, 'pty-1', 'ls\r']]);
    expect(calls.resize).toEqual([[3, 'pty-1', 100, 40]]);
    expect(calls.kill).toEqual([[3, 'pty-1']]);
  });
});

describe('device routing', () => {
  const cwd = { hostId: MINI, workspaceId: WS_ID };
  test('project pictures take only a trusted local or remote host selection and return inline images', async () => {
    const { h, calls } = setup();
    const read = h.invoke[CH.workspacesAvatars]!;
    expect(read).toBeTypeOf('function');
    await expect(read(SUBFRAME, MINI)).rejects.toThrow(/untrusted/);
    for (const input of ['https://example.test', '--local', { path: '/tmp/icon' }]) {
      expect(await read(TRUSTED, input)).toMatchObject({ ok: false });
    }
    for (const input of [undefined, MINI]) {
      expect(await read(TRUSTED, input)).toEqual({ ok: true, avatars: [['project', 'data:image/png;base64,AA==']] });
    }
    expect(calls.avatars).toEqual([[undefined], [MINI]]);
    const stub = workspaceStub({});
    for (const url of ['file:///tmp/a.png', 'https://github.com/', 'data:image/svg+xml;base64,AA==']) {
      stub.avatars = async () => ({ ok: true, avatars: [['project', url]] });
      expect(await setup({ workspaces: stub }).h.invoke[CH.workspacesAvatars]!(TRUSTED, MINI)).toMatchObject({ ok: false });
    }
    expect(await setup({ smoke: true }).h.invoke[CH.workspacesAvatars]!(TRUSTED, MINI)).toMatchObject({ ok: false });
  });

  test('only the trusted renderer can discover a host, load its projects or request a preset', async () => {
    const { h, calls } = setup();
    for (const ch of [CH.workspacesHosts, CH.workspacesRemote, CH.workspacesCreateRemote]) {
      await expect(h.invoke[ch]!(SUBFRAME, undefined)).rejects.toThrow(/untrusted/);
    }
    expect(await h.invoke[CH.workspacesHosts]!(TRUSTED, undefined)).toMatchObject({ ok: true, hosts: [{ id: MINI }] });
    expect(await h.invoke[CH.workspacesRemote]!(TRUSTED, MINI)).toMatchObject({ ok: true });
    expect(await h.invoke[CH.workspacesRemote]!(TRUSTED, '--local')).toMatchObject({ ok: false });
    const input = { ...cwd, preset: 'codex' };
    expect(await h.invoke[CH.workspacesCreateRemote]!(TRUSTED, input)).toEqual({ ok: true, terminalId: 'term-1' });
    for (const bad of [{ ...input, command: 'other' }, { ...input, preset: 'other' }, { ...input, hostId: '--local' }]) {
      expect(await h.invoke[CH.workspacesCreateRemote]!(TRUSTED, bad)).toMatchObject({ ok: false });
    }
    expect(calls.remote).toEqual([[MINI]]);
    expect(calls.createRemote).toEqual([[input]]);
    const smoke = setup({ smoke: true });
    expect(await smoke.h.invoke[CH.workspacesCreateRemote]!(TRUSTED, input)).toMatchObject({ ok: false });
    expect(smoke.calls.createRemote).toBeUndefined();
  });
  test('routes an existing session by device and workspace, never a local path or shell', async () => {
    const { h, calls } = setup();
    const request = { ...create, cwd, attach: REMOTE };
    const run = (data: unknown) => h.invoke[CH.ptyCreate]!(TRUSTED, data);
    for (const mismatch of [
      { cwd: { root: ROOT } }, { cwd: 'home' }, { attach: LOCAL }, { attach: undefined },
      { attach: { ...REMOTE, workspaceId: 'other' } }, { attach: { ...REMOTE, hostId: 'b'.repeat(32) } },
      { preset: 'claude' },
    ]) expect(await run({ ...request, ...mismatch })).toMatchObject({ ok: false });
    expect(calls.remoteAttach).toBeUndefined();
    expect(calls.attach).toBeUndefined();
    expect(await run(request)).toMatchObject({ ok: true });
    expect(calls.remoteAttach).toEqual([[REMOTE]]);
    expect(calls.create).toMatchObject([{ cwd: '/Users/b', attach: { args: ['terminals', 'attach', '--host', MINI] } }]);
    const offline = { hostId: 'b'.repeat(32) };
    expect(await run({ ...create, cwd: { ...cwd, ...offline }, attach: { ...REMOTE, ...offline } }))
      .toEqual({ ok: false, error: 'Device offline.' });
    expect(calls.create).toHaveLength(1);
    expect(await h.invoke[CH.workspacesCloseTerminal]!(TRUSTED, REMOTE)).toEqual({ ok: true });
    expect(calls.closeTerminal).toEqual([[REMOTE]]);
  });
});

describe('a terminal in a workspace', () => {
  test('attaches through the checked bridge or returns the refusal without starting a shell', async () => {
    const { h, calls } = setup();
    const req = { ...create, cwd: { root: ROOT }, attach: LOCAL };
    expect(await h.invoke[CH.ptyCreate]!(TRUSTED, req)).toMatchObject({ ok: true });
    expect(calls.attach).toEqual([[ROOT, LOCAL]]);
    expect(calls.create).toMatchObject([{ owner: TRUSTED.owner, cwd: ROOT, attach: BRIDGE }]);
    expect(await h.invoke[CH.ptyCreate]!(TRUSTED, { ...req, cwd: { root: GONE_ROOT } })).toEqual({ ok: false, error: 'Session ended.' });
    expect(calls.create).toHaveLength(1);
  });

  test('only a trusted window can list or explicitly end a session, never in smoke', async () => {
    const { h, calls } = setup();
    for (const ch of [CH.workspacesTerminals, CH.workspacesCloseTerminal]) {
      await expect(h.invoke[ch]!(SUBFRAME, LOCAL)).rejects.toThrow(/untrusted/);
    }
    expect(await h.invoke[CH.workspacesTerminals]!(TRUSTED, undefined)).toMatchObject({ ok: true, terminals: [LOCAL] });
    expect(await h.invoke[CH.workspacesCloseTerminal]!(TRUSTED, { ...LOCAL, host: 'cloud' })).toMatchObject({ ok: false });
    expect(await h.invoke[CH.workspacesCloseTerminal]!(TRUSTED, LOCAL)).toEqual({ ok: true });
    expect(calls.closeTerminal).toEqual([[LOCAL]]);
    const smoke = setup({ smoke: true });
    expect(await smoke.h.invoke[CH.workspacesTerminals]!(TRUSTED, undefined)).toMatchObject({ ok: true });
    expect(await smoke.h.invoke[CH.workspacesCloseTerminal]!(TRUSTED, LOCAL)).toMatchObject({ ok: false });
    expect(await smoke.h.invoke[CH.ptyCreate]!(TRUSTED, { ...create, cwd: { root: ROOT }, attach: LOCAL })).toMatchObject({ ok: false });
    expect(smoke.calls.closeTerminal).toBeUndefined();
    expect(smoke.calls.attach).toBeUndefined();
    expect(smoke.calls.create).toEqual([]);
  });

  test('a listed root becomes the cwd, resolved and labelled in main', async () => {
    const { h, calls } = setup();
    const r = await h.invoke[CH.ptyCreate]!(TRUSTED, { ...create, cwd: { root: ROOT } });
    expect(calls.terminalRoot).toEqual([[ROOT]]);
    expect(calls.create).toEqual([
      {
        owner: 3,
        preset: 'shell',
        cwd: ROOT,
        cwdLabel: 'one',
        cols: 120,
        rows: 30,
        shell: '/bin/zsh',
        env: { TERM: 'xterm-256color', PWD: ROOT },
      },
    ]);
    expect(r).toMatchObject({ ok: true, session: { id: 'pty-1', cwd: ROOT } });
  });

  test('a root main never listed starts nothing, and says why', async () => {
    const { h, calls } = setup();
    for (const root of ['/etc', '/', GONE_ROOT, `${ROOT}/..`]) {
      expect(await h.invoke[CH.ptyCreate]!(TRUSTED, { ...create, cwd: { root } })).toEqual({
        ok: false,
        error: 'That folder is not one of the listed workspaces.',
      });
    }
    expect(calls.create).toEqual([]);
  });

  test('a raw path string is still not a cwd', async () => {
    const { h, calls } = setup();
    expect(await h.invoke[CH.ptyCreate]!(TRUSTED, { ...create, cwd: ROOT })).toMatchObject({ ok: false });
    expect(await h.invoke[CH.ptyCreate]!(TRUSTED, { ...create, cwd: { root: ROOT, shell: '/bin/sh' } })).toMatchObject({ ok: false });
    expect(calls.create).toEqual([]);
    expect(calls.terminalRoot ?? []).toEqual([]);
  });

  test('the two fixed choices never touch the workspace roots', async () => {
    const { h, calls } = setup();
    await h.invoke[CH.ptyCreate]!(TRUSTED, create);
    await h.invoke[CH.ptyCreate]!(TRUSTED, { ...create, cwd: 'home' });
    expect(calls.terminalRoot ?? []).toEqual([]);
    expect(calls.create).toHaveLength(2);
  });

  test('in a smoke run a workspace terminal is still only ever a shell', async () => {
    const { h, calls } = setup({ smoke: true });
    expect(await h.invoke[CH.ptyCreate]!(TRUSTED, { ...create, preset: 'claude', cwd: { root: ROOT } })).toMatchObject({ ok: false });
    expect(calls.create).toEqual([]);
    expect(await h.invoke[CH.ptyCreate]!(TRUSTED, { ...create, cwd: { root: ROOT } })).toMatchObject({ ok: true });
  });
});

describe('workspaces, git and files', () => {
  const INVALID = { ok: false, error: 'invalid request' };

  test('only the app page may ask', async () => {
    const { h, calls } = setup();
    for (const ch of [CH.workspacesList, CH.workspacesReveal, CH.workspacesOpenInParadev, CH.gitSummary, CH.gitChanges, CH.gitDiff, CH.filesList, CH.filesRead]) {
      await expect(h.invoke[ch]!(STRANGER, { root: ROOT }), ch).rejects.toThrow(/untrusted/);
      await expect(h.invoke[ch]!(SUBFRAME, { root: ROOT }), ch).rejects.toThrow(/untrusted/);
    }
    expect(calls.list ?? []).toEqual([]);
    expect(calls.filesRead ?? []).toEqual([]);
  });

  test('list takes nothing and returns what main found', async () => {
    const { h, calls } = setup();
    expect(await h.invoke[CH.workspacesList]!(TRUSTED, undefined)).toMatchObject({ ok: true, source: 'paradev' });
    expect(calls.list).toHaveLength(1);
  });

  test('each call hands main exactly its validated fields', async () => {
    const { h, calls } = setup();
    await h.invoke[CH.workspacesReveal]!(TRUSTED, { root: ROOT });
    await h.invoke[CH.workspacesOpenInParadev]!(TRUSTED, { id: WS_ID });
    await h.invoke[CH.gitSummary]!(TRUSTED, { root: ROOT });
    await h.invoke[CH.gitChanges]!(TRUSTED, { root: ROOT, scope: 'uncommitted' });
    await h.invoke[CH.gitDiff]!(TRUSTED, { root: ROOT, path: 'src/a b.ts', scope: 'all' });
    await h.invoke[CH.filesList]!(TRUSTED, { root: ROOT, dir: '' });
    await h.invoke[CH.filesRead]!(TRUSTED, { root: ROOT, path: 'README.md' });
    expect(calls.reveal).toEqual([[ROOT]]);
    expect(calls.openInParadev).toEqual([[WS_ID]]);
    expect(calls.gitSummary).toEqual([[ROOT]]);
    expect(calls.gitChanges).toEqual([[ROOT, 'uncommitted']]);
    expect(calls.gitDiff).toEqual([[ROOT, 'src/a b.ts', 'all']]);
    expect(calls.filesList).toEqual([[ROOT, '']]);
    expect(calls.filesRead).toEqual([[ROOT, 'README.md']]);
  });

  test('the answers come back as they are', async () => {
    const { h } = setup();
    expect(await h.invoke[CH.gitSummary]!(TRUSTED, { root: ROOT })).toEqual({ ok: true, isRepo: false, reason: 'This folder is not a git repository.' });
    expect(await h.invoke[CH.gitDiff]!(TRUSTED, { root: ROOT, path: 'a.ts', scope: 'all' })).toEqual({
      ok: false,
      error: 'There are no changes in that file for this scope.',
    });
    expect(await h.invoke[CH.filesRead]!(TRUSTED, { root: ROOT, path: 'a.ts' })).toEqual({ ok: true, path: 'a.ts', text: 'x', size: 1, binary: false, truncated: false });
  });

  test('a payload of the wrong shape is refused before main does anything', async () => {
    const { h, calls } = setup();
    const bad: [string, unknown][] = [
      [CH.workspacesReveal, { root: 'relative' }],
      [CH.workspacesReveal, { root: ROOT, path: '/Applications' }],
      [CH.workspacesReveal, ROOT],
      [CH.workspacesOpenInParadev, { id: `paradev://v2-workspace/${WS_ID}` }],
      [CH.workspacesOpenInParadev, { url: 'https://evil.example' }],
      [CH.workspacesOpenInParadev, { id: WS_ID, url: 'https://evil.example' }],
      [CH.gitSummary, { root: 7 }],
      [CH.gitSummary, undefined],
      [CH.gitChanges, { root: ROOT, scope: 'HEAD~3' }],
      [CH.gitChanges, { root: ROOT }],
      [CH.gitDiff, { root: ROOT, path: '', scope: 'all' }],
      [CH.gitDiff, { root: ROOT, path: 'a.ts', scope: 'all', against: 'HEAD~1' }],
      [CH.gitDiff, { root: ROOT, path: 'a\0b', scope: 'all' }],
      [CH.filesList, { root: ROOT }],
      [CH.filesList, { root: ROOT, dir: '', recursive: true }],
      [CH.filesRead, { root: ROOT, path: '' }],
      [CH.filesRead, { path: '/etc/passwd' }],
      [CH.filesRead, null],
    ];
    for (const [ch, payload] of bad) expect(await h.invoke[ch]!(TRUSTED, payload), `${ch} ${JSON.stringify(payload)}`).toEqual(INVALID);
    for (const name of ['reveal', 'openInParadev', 'gitSummary', 'gitChanges', 'gitDiff', 'filesList', 'filesRead']) {
      expect(calls[name] ?? [], name).toEqual([]);
    }
  });

  test('a smoke run reads freely but opens nothing outside the app: no Finder, no Paradev', async () => {
    const { h, calls } = setup({ smoke: true });
    expect(await h.invoke[CH.workspacesReveal]!(TRUSTED, { root: ROOT })).toMatchObject({ ok: false });
    expect(await h.invoke[CH.workspacesOpenInParadev]!(TRUSTED, { id: WS_ID })).toMatchObject({ ok: false });
    expect(calls.reveal ?? []).toEqual([]);
    expect(calls.openInParadev ?? []).toEqual([]);
    expect(await h.invoke[CH.workspacesList]!(TRUSTED, undefined)).toMatchObject({ ok: true });
    expect(await h.invoke[CH.gitSummary]!(TRUSTED, { root: ROOT })).toMatchObject({ ok: true });
    expect(await h.invoke[CH.filesList]!(TRUSTED, { root: ROOT, dir: '' })).toMatchObject({ ok: true });
  });

  test('main throwing, or answering in the wrong shape, reaches the page as an error and nothing else', async () => {
    const calls: Record<string, unknown[]> = {};
    const { h } = setup({
      workspaces: {
        ...workspaceStub(calls),
        gitSummary: async () => {
          throw new Error('git exploded');
        },
        filesRead: async () => ({ ok: true, path: 'a', text: 'x', size: 1, binary: false, truncated: false, secret: 'leak' }) as never,
        gitChanges: async () => ({ ok: true }) as never,
      },
    });
    expect(await h.invoke[CH.gitSummary]!(TRUSTED, { root: ROOT })).toEqual({ ok: false, error: 'git exploded' });
    const read = await h.invoke[CH.filesRead]!(TRUSTED, { root: ROOT, path: 'a' });
    expect(read).toMatchObject({ ok: false });
    expect(JSON.stringify(read)).not.toContain('leak');
    expect(await h.invoke[CH.gitChanges]!(TRUSTED, { root: ROOT, scope: 'all' })).toMatchObject({ ok: false });
  });
});

describe('chat', () => {
  test('send resolves the cwd choice in main and passes the session on', async () => {
    const { h, calls } = setup();
    const sessionId = '0b7c4a52-5a8e-4f63-9d3e-2f1b6c9a7d10';
    const r = await h.invoke[CH.chatSend]!(TRUSTED, { message: 'hi', cwd: 'home', sessionId });
    expect(r).toEqual({ ok: true, runId: 'run-1' });
    expect(calls.start).toEqual([[3, { message: 'hi', cwd: '/Users/b', sessionId }]]);
  });

  test('a bad message is refused before anything runs', async () => {
    const { h, calls } = setup();
    expect(await h.invoke[CH.chatSend]!(TRUSTED, { message: '   ', cwd: 'repo', sessionId: null })).toMatchObject({
      ok: false,
    });
    expect(calls.start).toEqual([]);
  });

  test('cancel is validated and scoped to the calling window', async () => {
    const { h, calls } = setup();
    expect(await h.invoke[CH.chatCancel]!(TRUSTED, { runId: 'run-4' })).toBe(true);
    expect(await h.invoke[CH.chatCancel]!(TRUSTED, { runId: 'kill -9 1' })).toBe(false);
    expect(calls.cancel).toEqual([[3, 'run-4']]);
  });
});

describe('a smoke run never starts claude or codex', () => {
  test('the agent presets are refused; only a shell may open', async () => {
    const { h, calls } = setup({ smoke: true });
    expect(await h.invoke[CH.ptyCreate]!(TRUSTED, { ...create, preset: 'claude' })).toMatchObject({ ok: false });
    expect(await h.invoke[CH.ptyCreate]!(TRUSTED, { ...create, preset: 'codex' })).toMatchObject({ ok: false });
    expect(calls.create).toEqual([]);
    expect(await h.invoke[CH.ptyCreate]!(TRUSTED, create)).toMatchObject({ ok: true });
  });

  // The chat is not refused here any more: in a smoke run main.ts gives it a
  // recording to play back instead of claude (src/main/chat/wiring.ts, proven
  // in tests/chat-wiring.test.ts), so the smoke run can test the whole chat.
  test('a chat message goes to the chat backend, which main wires to a recording', async () => {
    const { h, calls } = setup({ smoke: true });
    expect(await h.invoke[CH.chatSend]!(TRUSTED, { message: 'hi', cwd: 'repo', sessionId: null })).toEqual({
      ok: true,
      runId: 'run-1',
    });
    expect(calls.start).toEqual([[3, { message: 'hi', cwd: '/Users/b/FounderOS', sessionId: null }]]);
  });
});

describe('open external', () => {
  test('only web and mail links leave the app', async () => {
    const { h, calls } = setup();
    expect(await h.invoke[CH.openExternal]!(TRUSTED, { url: 'https://stripe.com/x' })).toBe(true);
    expect(await h.invoke[CH.openExternal]!(TRUSTED, { url: 'file:///etc/passwd' })).toBe(false);
    expect(await h.invoke[CH.openExternal]!(TRUSTED, { url: 'javascript:alert(1)' })).toBe(false);
    expect(calls.open).toEqual(['https://stripe.com/x']);
  });
});

test('a renderer that reloads while a workspace is being checked cannot leave a new Paradev bridge behind', async () => {
  const { h, calls } = setup();
  let current = true;
  const sender = { ...TRUSTED, current: () => current };
  const result = h.invoke[CH.ptyCreate]!(sender, { ...create, cwd: { root: ROOT }, attach: LOCAL });
  current = false;
  expect(await result).toMatchObject({ ok: false });
  expect(calls.create).toEqual([]);
});
