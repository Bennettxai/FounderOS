import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, test, vi } from 'vitest';
import { createWorkspaceData } from '../src/main/workspaces/service';
import { SpaceSidebar } from '../src/renderer/space/SpaceSidebar';
import { ProjectAvatar } from '../src/renderer/terminal/ProjectAvatar';
import type { SessionFeed } from '../src/renderer/space/use-sessions';

const host = 'mini';
const project = { id: 'p1', repo: 'https://github.com/OctoCat/private-repo.git', path: '/private/checkout' };
const row = (projectId: string) => ({
  id: 'ws-' + projectId, projectId, projectName: 'Same name', worktreePath: '/worktrees/' + projectId,
  hostId: host, worktreeExists: true,
});
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
const src = 'data:image/png;base64,' + png;

function setup(projects: unknown[] = [project], fallback = false) {
  const requests = vi.fn(async (_url: string, _init: RequestInit) =>
    new Response(Buffer.from(png, 'base64'), { headers: { 'Content-Type': 'image/png' } }));
  vi.stubGlobal('fetch', requests);
  const calls: string[][] = [];
  const rows = [row('p1'), row('p2'), row('p3')];
  const data = createWorkspaceData({
    home: '/home', repoPath: '/home/repo', isDir: () => true, reveal() {}, openUrl: async () => {},
    tools: async () => ({ env: {}, git: 'git', paradev: fallback ? null : '/bin/paradev', searched: [] }),
    exec: async (file, args) => {
      calls.push([...args]);
      const answers: Record<string, unknown> = {
        hosts: [{ id: 'here', name: 'Laptop', online: 'yes' }, { id: host, name: 'Mini', online: 'yes' }],
        status: { hostId: 'here' }, ws: rows,
        snapshot: { workspaces: rows.map(w => ({ id: w.id, terminals: [] })) },
        projects: args.includes('--host') ? [{ id: 'p1', repo: 'git@github.com:Remote-org/demo.git' }] : projects,
      };
      const stdout = file === 'git'
        ? args.includes('worktree') ? 'worktree /home/repo\nbranch refs/heads/topic\n' : 'ssh://git@github.com/Local-Org/repo.git\n'
        : JSON.stringify(answers[args[0]!]);
      return { code: 0, stdout: Buffer.from(stdout), stderr: '', timedOut: false, overflow: false, error: null };
    },
  });
  return { data, calls, requests, rows };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

test('a loaded thumbnail shows the supplied image in place of the initial', () => {
  const html = renderToStaticMarkup(createElement(ProjectAvatar, { name: 'octo', src }));
  expect(html).toContain('<img');
  expect(html).toContain(src);
  expect(html).not.toContain('>O<');
});

test('Build and remote Terminal keep a readable thumbnail while offline', () => {
  const feed: SessionFeed = {
    workspaces: [{ id: 'one', projectId: 'p1', projectName: 'octo', name: 'Main', cwd: 'repo', path: '/repo' }],
    sessions: [], byId: new Map(), end: async () => {}, ending: null, refresh() {}, loading: false, error: null, current: true,
  };
  const common = { feed, placed: [], pinned: [], current: null, onNew() {}, onOpen() {} };
  for (const view of [
    createElement(SpaceSidebar, { ...common, onNewChat() {}, onAgents() {}, onPin() {}, onDrag() {}, onPlugins() {} }),
    createElement(SpaceSidebar, { ...common, terminal: true, onSplit() {} }),
  ]) {
    const html = renderToStaticMarkup(view);
    expect(html.includes('data-side-plugins')).toBe(!view.props.terminal);
    expect(html.includes('Agent map')).toBe(!view.props.terminal);
    expect(html.includes('data-side-theme')).toBe(!view.props.terminal);
    expect(html).toMatch(/>O<\/span>/);
    expect(html).toContain('octo');
    expect(html).not.toContain('<img');
  }
});

test('avatar reads are separate from listing and bind only listed project IDs to that host', async () => {
  const { data, calls, requests } = setup([
    project, { id: 'p2', repo: 'git@github.com:OCTOCAT/second.git' },
    { id: 'unlisted', repo: 'https://github.com/Unlisted/demo' },
  ]);
  expect(await data.list()).toMatchObject({ ok: true });
  expect(calls).toEqual([['ws', 'list', '--local', '--json']]);
  expect(requests).not.toHaveBeenCalled();
  expect(data.avatars).toBeTypeOf('function');
  expect(await data.avatars(host)).toMatchObject({ ok: false });
  expect(calls).toHaveLength(1);
  const [a, b] = await Promise.all([data.avatars(), data.avatars()]);
  expect(a).toEqual({ ok: true, avatars: [['p1', src], ['p2', src]] });
  expect(b).toEqual(a);
  expect(await data.avatars()).toEqual(a);
  expect(calls.filter(a => a[0] === 'projects')).toEqual([['projects', 'list', '--local', '--json']]);
  expect(requests).toHaveBeenCalledTimes(1);
  const [url, init] = requests.mock.calls[0]!;
  expect(url).toBe('https://avatars.githubusercontent.com/octocat?s=64');
  expect(init).toMatchObject({ redirect: 'error', credentials: 'omit' });
  expect(init.headers).toBeUndefined();
  expect(await data.remote(host)).toMatchObject({ ok: true });
  expect(await data.avatars(host)).toEqual({ ok: true, avatars: [['p1', src]] });
  expect(calls).toContainEqual(['projects', 'list', '--host', host, '--json']);
  expect(requests.mock.calls[1]?.[0]).toBe('https://avatars.githubusercontent.com/remote-org?s=64');
  expect(data.knownRoots()).not.toContain('/private/checkout');
});

test('the worktree fallback reads the configured repository origin without contacting a git remote', async () => {
  const { data, calls, requests } = setup([], true);
  expect(await data.list()).toMatchObject({ ok: true, source: 'git-worktree' });
  expect(await data.avatars()).toEqual({ ok: true, avatars: [['name:repo', src]] });
  expect(calls.at(-1)?.slice(-4)).toEqual(['config', '--local', '--get', 'remote.origin.url']);
  expect(requests.mock.calls[0]?.[0]).toBe('https://avatars.githubusercontent.com/local-org?s=64');
});

test('adding a project refreshes the mapping immediately and reuses the same owner picture across devices', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  const { data, requests, rows } = setup([
    { id: 'p1', repo: 'ssh://git@ssh.github.com:443/Remote-Org/.github.git' },
    { id: 'new', repo: 'git://github.com/Remote-Org/demo' },
  ]);
  await data.list();
  expect(await data.avatars()).toEqual({ ok: true, avatars: [['p1', src]] });
  vi.setSystemTime(Date.now() + 100_000);
  rows.push(row('new'));
  await data.list();
  expect(await data.avatars()).toEqual({ ok: true, avatars: [['p1', src], ['new', src]] });
  await data.remote(host);
  expect(await data.avatars(host)).toEqual({ ok: true, avatars: [['p1', src]] });
  expect(requests).toHaveBeenCalledTimes(1);
  vi.setSystemTime(Date.now() + 201_000);
  await data.avatars();
  expect(requests).toHaveBeenCalledTimes(2);
});

test('non-GitHub projects, credential strings and malformed remotes never generate requests', async () => {
  for (const repo of [
    '-', 42, null, 'https://github.com.invalid.example/A/project', 'git@other.com:A/project.git',
    'https://credentials@github.com/A/project', 'https://github.com/../abc', 'https://github.com/A/..',
    'https://github.com/A/repo?hidden=1', 'https://github.com/A/%2e%2e', 'file:///tmp/A',
    'https://github.com/A/path/repo', 'https://github.com/not--a-user/repo',
    'https://github.com/A/.git', 'https://github.com/A/' + 'z'.repeat(101),
  ]) {
    const { data, requests } = setup([{ id: 'p1', repo, icon: 'https://other.example/icon' }]);
    await data.list();
    expect(await data.avatars()).toEqual({ ok: true, avatars: [] });
    expect(requests, String(repo)).not.toHaveBeenCalled();
  }
});

test('unavailable and unsafe images are skipped independently, then retried after a short cache', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  const { data, requests } = setup([project, { id: 'p2', repo: 'git@github.com:Org/r' }, { id: 'p3', repo: 'https://github.com/Person/r' }]);
  requests.mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce(new Response('<svg/>', { headers: { 'Content-Type': 'image/svg+xml' } }))
    .mockResolvedValueOnce(new Response(new Uint8Array(70_000), { headers: { 'Content-Type': 'image/jpeg' } }));
  await data.list();
  expect(await data.avatars()).toEqual({ ok: true, avatars: [] });
  await data.avatars();
  expect(requests).toHaveBeenCalledTimes(3);
  vi.setSystemTime(Date.now() + 60_000);
  requests.mockResolvedValueOnce(new Response('missing', { status: 404 }));
  expect(await data.avatars()).toEqual({ ok: true, avatars: [['p2', src], ['p3', src]] });
});
