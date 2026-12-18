import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import type { Exec, ExecOptions, ExecResult } from '../src/main/exec';
import { listWorkspaces, locateTools, PARADEV_TIMEOUT_MS, type ListDeps } from '../src/main/workspaces/list';
import { WorkspacesResultSchema } from '../src/shared/workspace-data';

const FIXTURE = readFileSync(join(__dirname, 'fixtures', 'paradev-ws-list.json'), 'utf8');
const HOME = '/Users/example';
const REPO = '/Users/example/code/FounderOS';
const CLI = '/Users/example/.superset/bin/paradev';
const GIT = '/usr/bin/git';
const SHA = '6715225966d9d18fd68ada1fd63daac49a8e024d';
const WORKTREES =
  `worktree ${REPO}\0HEAD ${SHA}\0branch refs/heads/main\0\0` +
  `worktree /Users/example/wt/desktop app\0HEAD ${SHA}\0branch refs/heads/desktop-app\0\0` +
  `worktree /Users/example/wt/detached\0HEAD ${SHA}\0detached\0\0`;

type Call = { file: string; args: string[]; opts: ExecOptions };
const answer = (over: Partial<ExecResult> & { out?: string } = {}): ExecResult => ({
  code: 0,
  stdout: Buffer.from(over.out ?? ''),
  stderr: '',
  timedOut: false,
  overflow: false,
  error: null,
  ...over,
});

function setup(opts: {
  paradev?: ExecResult | null;
  git?: ExecResult;
  dirs?: string[];
  repoPath?: string;
} = {}) {
  const calls: Call[] = [];
  const hasCli = opts.paradev !== null;
  const exec: Exec = async (file, args, o) => {
    calls.push({ file, args: [...args], opts: o });
    if (file === CLI) return opts.paradev ?? answer({ out: FIXTURE });
    if (file === GIT) return opts.git ?? answer({ out: WORKTREES });
    return answer({ code: null, error: `spawn ${file} ENOENT` });
  };
  const dirs = new Set(opts.dirs ?? [HOME, REPO, '/Users/example/code/atlas-api', '/Users/example/wt/desktop app']);
  const deps: ListDeps = {
    exec,
    home: HOME,
    repoPath: opts.repoPath ?? REPO,
    tools: async () => ({ env: { PATH: '/usr/bin', HOME }, git: GIT, paradev: hasCli ? CLI : null, searched: ['/usr/bin', '/Users/example/.superset/bin'] }),
    isDir: (p) => dirs.has(p),
  };
  return { calls, deps };
}

const paradevCalls = (calls: Call[]) => calls.filter((c) => c.file === CLI);
const gitCalls = (calls: Call[]) => calls.filter((c) => c.file === GIT);

describe('listWorkspaces: from Paradev', () => {
  test('lists projects and their workspaces, and says Paradev answered', async () => {
    const { deps } = setup();
    const r = await listWorkspaces(deps);
    expect(r).toMatchObject({ ok: true, source: 'paradev', paradevError: null, worktreeError: null });
    if (!r.ok) return;
    expect(r.projects.map((p) => p.name)).toEqual(['Atlas API', 'docs site', 'Scratch', 'Zeta Tools']);
    expect(r.projects[0]!.workspaces.map((w) => w.name)).toEqual(['🚀 billing webhooks', '💻 rate limits', '💻 main checkout']);
    expect(r.projects[0]!.workspaces.map((w) => w.exists)).toEqual([false, false, true]);
    expect(WorkspacesResultSchema.safeParse(r).success).toBe(true);
  });

  test('runs one command, the read-only list, from home, with an 8 second limit', async () => {
    const { calls, deps } = setup();
    await listWorkspaces(deps);
    expect(PARADEV_TIMEOUT_MS).toBe(8000);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ file: CLI, args: ['ws', 'list', '--local', '--json'], opts: { cwd: HOME, timeoutMs: 8000 } });
    expect(calls[0]!.opts.input).toBeUndefined();
  });

  test('always includes Home and the FounderOS repo', async () => {
    const { deps } = setup();
    const r = await listWorkspaces(deps);
    if (!r.ok) throw new Error(r.error);
    expect(r.builtins).toEqual([
      { id: 'home', name: 'Home', projectId: null, projectName: 'Built in', branch: null, path: HOME, type: 'builtin', exists: true, lastActivityAt: null },
      { id: 'repo', name: 'FounderOS', projectId: null, projectName: 'Built in', branch: null, path: REPO, type: 'builtin', exists: true, lastActivityAt: null },
    ]);
  });

  test('an empty list is an answer, not a failure: no fallback', async () => {
    const { calls, deps } = setup({ paradev: answer({ out: '[]' }) });
    const r = await listWorkspaces(deps);
    expect(r).toMatchObject({ ok: true, source: 'paradev', projects: [], paradevError: null });
    expect(gitCalls(calls)).toEqual([]);
  });
});

describe('listWorkspaces: the git worktree fallback', () => {
  async function fallback(paradev: ExecResult | null) {
    const { calls, deps } = setup({ paradev });
    const r = await listWorkspaces(deps);
    if (!r.ok) throw new Error(r.error);
    return { r, calls };
  }

  test('a missing CLI falls back to the worktrees of the repo, as one project named after its folder', async () => {
    const { r, calls } = await fallback(null);
    expect(r.source).toBe('git-worktree');
    expect(r.paradevError).toMatch(/not found/i);
    expect(r.paradevError).toMatch(/2 folders/);
    expect(r.worktreeError).toBeNull();
    expect(r.projects).toHaveLength(1);
    expect(r.projects[0]!.name).toBe('FounderOS');
    expect(r.projects[0]!.workspaces.map((w) => [w.name, w.branch, w.path, w.type, w.exists])).toEqual([
      ['main', 'main', REPO, 'local', true],
      ['desktop-app', 'desktop-app', '/Users/example/wt/desktop app', 'worktree', true],
      ['detached', null, '/Users/example/wt/detached', 'worktree', false],
    ]);
    expect(paradevCalls(calls)).toEqual([]);
    expect(gitCalls(calls)).toHaveLength(1);
    expect(gitCalls(calls)[0]!.args.slice(-4)).toEqual(['worktree', 'list', '--porcelain', '-z']);
    expect(gitCalls(calls)[0]!.opts.cwd).toBe(REPO);
    expect(WorkspacesResultSchema.safeParse(r).success).toBe(true);
  });

  test('fallback ids are plain, differ per folder and stay the same between reads', async () => {
    const a = (await fallback(null)).r.projects[0]!.workspaces.map((w) => w.id);
    const b = (await fallback(null)).r.projects[0]!.workspaces.map((w) => w.id);
    expect(a).toEqual(b);
    expect(new Set(a).size).toBe(3);
    for (const id of a) expect(id).toMatch(/^worktree-[0-9a-f]{16}$/);
  });

  test('a CLI that fails says how', async () => {
    const { r } = await fallback(answer({ code: 1, stderr: 'warning: x\nError: not logged in\n' }));
    expect(r.source).toBe('git-worktree');
    expect(r.paradevError).toMatch(/exited with code 1/);
    expect(r.paradevError).toMatch(/not logged in/);
  });

  test('a CLI that hangs is given up on', async () => {
    const { r } = await fallback(answer({ code: null, timedOut: true }));
    expect(r.source).toBe('git-worktree');
    expect(r.paradevError).toMatch(/8 s/);
  });

  test('a CLI that cannot start, or prints nothing usable', async () => {
    expect((await fallback(answer({ code: null, error: 'spawn EACCES' }))).r.paradevError).toMatch(/EACCES/);
    expect((await fallback(answer({ out: '' }))).r.paradevError).toMatch(/printed nothing/);
    expect((await fallback(answer({ out: 'Please log in' }))).r.paradevError).toMatch(/not JSON/);
    expect((await fallback(answer({ out: '{"ok":true}' }))).r.paradevError).toMatch(/not a list/);
    const unreadable = await fallback(answer({ out: '[{"name":"x"},{"name":"y"}]' }));
    expect(unreadable.r.source).toBe('git-worktree');
    expect(unreadable.r.paradevError).toMatch(/none of the 2 rows/);
  });
});

describe('listWorkspaces: when nobody answers', () => {
  test('both reasons are given, and the built-ins are still there', async () => {
    const { deps } = setup({ paradev: null, git: answer({ code: 128, stderr: 'fatal: not a git repository\n' }) });
    const r = await listWorkspaces(deps);
    expect(r).toMatchObject({ ok: true, source: 'none', projects: [] });
    if (!r.ok) return;
    expect(r.paradevError).toMatch(/not found/i);
    expect(r.worktreeError).toMatch(/not a git repository/);
    expect(r.builtins.map((b) => b.id)).toEqual(['home', 'repo']);
    expect(WorkspacesResultSchema.safeParse(r).success).toBe(true);
  });

  test('a repo that is not there is listed as missing, and git is not run in it', async () => {
    const { calls, deps } = setup({ paradev: null, dirs: [HOME] });
    const r = await listWorkspaces(deps);
    if (!r.ok) throw new Error(r.error);
    expect(r.source).toBe('none');
    expect(r.worktreeError).toMatch(/FounderOS/);
    expect(r.builtins[1]).toMatchObject({ id: 'repo', path: REPO, exists: false });
    expect(calls).toEqual([]);
  });

  test('git timing out is a reason too', async () => {
    const { deps } = setup({ paradev: null, git: answer({ code: null, timedOut: true }) });
    const r = await listWorkspaces(deps);
    expect(r).toMatchObject({ ok: true, source: 'none' });
    if (r.ok) expect(r.worktreeError).toMatch(/in time/);
  });
});

describe('locateTools: git and the Paradev CLI on the login PATH', () => {
  const exe = (...paths: string[]) => (p: string) => paths.includes(p);

  test('uses the login PATH when the shell gave one, for finding and for running', () => {
    const t = locateTools({
      pathValue: '/login/bin:/usr/bin',
      baseEnv: { PATH: '/bare', HOME },
      home: HOME,
      isExecutable: exe('/login/bin/git', '/login/bin/paradev', '/usr/bin/git'),
    });
    expect(t.git).toBe('/login/bin/git');
    expect(t.paradev).toBe('/login/bin/paradev');
    expect(t.env.PATH).toBe('/login/bin:/usr/bin');
    expect(t.searched[0]).toBe('/login/bin');
  });

  test("falls back to the app's own PATH, and to Paradev's shim folder", () => {
    const t = locateTools({
      pathValue: null,
      baseEnv: { PATH: '/usr/bin:/bin', HOME },
      home: HOME,
      isExecutable: exe('/usr/bin/git', '/Users/example/.superset/bin/superset'),
    });
    expect(t.git).toBe('/usr/bin/git');
    expect(t.paradev).toBe('/Users/example/.superset/bin/superset');
    expect(t.env.PATH).toBe('/usr/bin:/bin');
  });

  test('no CLI is null; git is left to the PATH', () => {
    const t = locateTools({ pathValue: null, baseEnv: {}, home: HOME, isExecutable: () => false });
    expect(t.paradev).toBeNull();
    expect(t.git).toBe('git');
  });
});
