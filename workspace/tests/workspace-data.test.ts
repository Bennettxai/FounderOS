/**
 * The data layer as main wires it: one object that owns the set of known
 * roots and puts every request through it. Real folders and real git in the
 * OS temp dir; only the Paradev CLI is a stand-in (its answer is built from
 * the temp paths).
 *
 *   T/home/                       "Home": not a repository
 *   T/home/repo/                  the "FounderOS repo": a git repository
 *   T/home/ws/alpha/              a workspace Paradev lists (a git repository)
 *   T/home/ws/gone/               listed by Paradev, not on disk
 *   T/home/unlisted/              a real folder nobody listed
 *   T/secret.txt                  outside everything
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createExec, type Exec } from '../src/main/exec';
import { createWorkspaceData, type WorkspaceData } from '../src/main/workspaces/service';

const CLI = '/fake/bin/paradev';
const ALPHA_ID = '5c1d2e3f-0a1b-4c2d-8e3f-0000000000a1';
const GONE_ID = '5c1d2e3f-0a1b-4c2d-8e3f-0000000000a2';
const NOT_LISTED = /not one of the listed/;

let T: string;
let HOME: string;
let REPO: string;
let ALPHA: string;
let GONE: string;
let UNLISTED: string;

const gitEnv = () => ({
  PATH: process.env.PATH ?? '',
  HOME: T,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.test',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.test',
});
const sh = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env: gitEnv(), stdio: ['ignore', 'pipe', 'pipe'] });

beforeAll(() => {
  T = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'founderos-data-')));
  HOME = path.join(T, 'home');
  REPO = path.join(HOME, 'repo');
  ALPHA = path.join(HOME, 'ws', 'alpha');
  GONE = path.join(HOME, 'ws', 'gone');
  UNLISTED = path.join(HOME, 'unlisted');
  for (const dir of [REPO, ALPHA, UNLISTED]) mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(T, 'secret.txt'), 'secret\n');
  writeFileSync(path.join(UNLISTED, 'private.txt'), 'private\n');
  writeFileSync(path.join(HOME, 'notes.txt'), 'home notes\n');
  for (const repo of [REPO, ALPHA]) {
    sh(repo, 'init', '-q', '-b', 'main');
    writeFileSync(path.join(repo, 'readme.md'), 'hello\n');
    sh(repo, 'add', '-A');
    sh(repo, 'commit', '-q', '-m', 'init');
  }
  writeFileSync(path.join(ALPHA, 'readme.md'), 'hello\nworld\n');
  writeFileSync(path.join(ALPHA, 'new.txt'), 'new\n');
  symlinkSync('../../../secret.txt', path.join(ALPHA, 'escape'));
});

afterAll(() => rmSync(T, { recursive: true, force: true }));

type Spy = { execs: { file: string; args: string[]; cwd: string }[]; revealed: string[]; opened: string[] };
/** What the stand-in CLI prints next; a test may change it between lists. */
type Ctl = { rows: unknown[]; snapshot?: unknown; read?: unknown; close?: unknown };

function setup(opts: { paradev?: 'answers' | 'missing'; openFails?: boolean } = {}): { data: WorkspaceData; spy: Spy; ctl: Ctl } {
  const spy: Spy = { execs: [], revealed: [], opened: [] };
  const real = createExec();
  const ctl: Ctl = { rows: [] };
  ctl.rows = [
    { id: ALPHA_ID, name: '🚀 alpha', branch: 'main', projectId: 'p-1', projectName: 'Alpha', type: 'worktree', worktreePath: ALPHA, lastActivityAt: 2 },
    { id: GONE_ID, name: '💻 gone', branch: 'x', projectId: 'p-1', projectName: 'Alpha', type: 'worktree', worktreePath: GONE, lastActivityAt: 1 },
  ];
  const exec: Exec = async (file, args, o) => {
    spy.execs.push({ file, args: [...args], cwd: o.cwd });
    if (file === CLI) {
      const output = args[0] === 'snapshot' ? ctl.snapshot : args[1] === 'read' ? ctl.read : args[1] === 'close' ? ctl.close : ctl.rows;
      return { code: 0, stdout: Buffer.from(JSON.stringify(output ?? null)), stderr: '', timedOut: false, overflow: false, error: null };
    }
    return real(file, args, o);
  };
  const data = createWorkspaceData({
    exec,
    home: HOME,
    repoPath: REPO,
    tools: async () => ({ env: gitEnv(), git: 'git', paradev: opts.paradev === 'missing' ? null : CLI, searched: ['/fake/bin'] }),
    isDir: (p) => {
      try {
        return statSync(p).isDirectory();
      } catch {
        return false;
      }
    },
    reveal: (p) => void spy.revealed.push(p),
    openUrl: async (url) => {
      if (opts.openFails) throw new Error('no application is set to open the URL');
      spy.opened.push(url);
    },
  });
  return { data, spy, ctl };
}

/** Every call that names a root, against one root. */
const everyCall = (data: WorkspaceData, root: unknown) => [
  data.reveal(root),
  data.gitSummary(root),
  data.gitChanges(root, 'all'),
  data.gitDiff(root, 'readme.md', 'uncommitted'),
  data.filesList(root, ''),
  data.filesRead(root, 'readme.md'),
  data.terminalRoot(root),
];

describe('known roots', () => {
  test('before anything is listed, only Home and the repo are known', async () => {
    const { data, spy } = setup();
    expect(await data.gitSummary(HOME)).toMatchObject({ ok: true, isRepo: false });
    expect(await data.gitSummary(REPO)).toMatchObject({ ok: true, isRepo: true, branch: 'main' });
    for (const r of await Promise.all(everyCall(data, ALPHA))) {
      expect(r).toMatchObject({ ok: false });
      if (!r.ok) expect(r.error).toMatch(NOT_LISTED);
    }
    expect(spy.execs.every((e) => e.cwd !== ALPHA)).toBe(true);
    expect(spy.revealed).toEqual([]);
  });

  test('listing hands the workspace roots out, and then they work', async () => {
    const { data } = setup();
    const list = await data.list();
    expect(list).toMatchObject({ ok: true, source: 'paradev' });
    if (!list.ok) return;
    expect(list.builtins.map((b) => b.path)).toEqual([HOME, REPO]);
    expect(list.projects[0]!.workspaces.map((w) => [w.name, w.path, w.exists])).toEqual([
      ['🚀 alpha', ALPHA, true],
      ['💻 gone', GONE, false],
    ]);
    expect(await data.gitSummary(ALPHA)).toMatchObject({ ok: true, isRepo: true, branch: 'main', baseBranch: null });
    const changes = await data.gitChanges(ALPHA, 'uncommitted');
    expect(changes).toMatchObject({ ok: true, isRepo: true });
    if (changes.ok && changes.isRepo) {
      expect(changes.files.map((f) => [f.path, f.status])).toEqual([
        ['escape', 'untracked'],
        ['new.txt', 'untracked'],
        ['readme.md', 'modified'],
      ]);
    }
    expect(await data.gitDiff(ALPHA, 'readme.md', 'uncommitted')).toMatchObject({ ok: true, oldText: 'hello\n', newText: 'hello\nworld\n' });
    expect(await data.filesRead(ALPHA, 'new.txt')).toMatchObject({ ok: true, text: 'new\n' });
    const listed = await data.filesList(ALPHA, '');
    expect(listed).toMatchObject({ ok: true, ignoreChecked: true });
    if (listed.ok) expect(listed.entries.map((e) => e.name)).toEqual(['escape', 'new.txt', 'readme.md']);
  });

  test('a root that was never listed is refused by every call, and nothing runs there', async () => {
    const { data, spy } = setup();
    await data.list();
    const before = spy.execs.length;
    const never = [UNLISTED, T, `${ALPHA}/../alpha`, `${ALPHA}/.`, `${ALPHA}/`, path.dirname(ALPHA), '/', '/etc', '', 'alpha', '~', null, 7, { root: ALPHA }];
    for (const root of never) {
      for (const r of await Promise.all(everyCall(data, root))) {
        expect(r, String(root)).toMatchObject({ ok: false });
        if (!r.ok) expect(r.error).toMatch(NOT_LISTED);
      }
    }
    expect(spy.execs).toHaveLength(before);
    expect(spy.revealed).toEqual([]);
  });

  test('a path that leaves its root is refused, whichever call carries it', async () => {
    const { data } = setup();
    await data.list();
    const escapes = ['../../unlisted/private.txt', '../../../secret.txt', path.join(T, 'secret.txt'), path.join(UNLISTED, 'private.txt'), 'escape'];
    for (const rel of escapes) {
      const read = await data.filesRead(ALPHA, rel);
      expect(read, rel).toMatchObject({ ok: false });
      expect(JSON.stringify(read)).not.toMatch(/secret\\n|private\\n/);
    }
    for (const rel of escapes.slice(0, 4)) {
      expect(await data.filesList(ALPHA, rel), rel).toMatchObject({ ok: false });
      expect(await data.gitDiff(ALPHA, rel, 'all'), rel).toMatchObject({ ok: false });
    }
    // The link itself can be diffed (git stores it as text); what it points at is never read.
    const link = await data.gitDiff(ALPHA, 'escape', 'uncommitted');
    expect(link).toMatchObject({ ok: true, newText: '../../../secret.txt' });
    expect(JSON.stringify(link)).not.toContain('secret\\n');
    // Home lists its files, and still cannot be climbed out of.
    expect(await data.filesRead(HOME, 'notes.txt')).toMatchObject({ ok: true, text: 'home notes\n' });
    expect(await data.filesRead(HOME, '../secret.txt')).toMatchObject({ ok: false });
  });

  test('a listed workspace whose folder is gone says so, for every call', async () => {
    const { data } = setup();
    await data.list();
    for (const r of await Promise.all(everyCall(data, GONE))) {
      expect(r).toMatchObject({ ok: false });
      if (!r.ok) expect(r.error).toMatch(/not there/);
    }
  });

  test('a root stays known after a later list no longer mentions it (a terminal may still be open there)', async () => {
    const { data, ctl } = setup();
    await data.list();
    ctl.rows = [];
    expect(await data.list()).toMatchObject({ ok: true, source: 'paradev', projects: [] });
    expect(await data.gitSummary(ALPHA)).toMatchObject({ ok: true, isRepo: true });
    // its id, though, is only openable while Paradev lists it
    expect(await data.openInParadev(ALPHA_ID)).toMatchObject({ ok: false });
  });
});

describe('existing local Paradev terminals', () => {
  const ref = { workspaceId: ALPHA_ID, terminalId: 'term-1' };
  const target = ['--local', '--workspace', ALPHA_ID, '--terminal', ref.terminalId];
  const snapshot = {
    workspaces: [{
      id: ALPHA_ID, layout: { extra: 'not shared' }, terminals: [
        { id: 'term-1', title: 'Build', agent: { id: 'claude', state: 'idle' }, output: 'not shared' },
        { id: 'term-2', title: null, agent: null },
      ],
    }],
  };

  test('reads metadata without opening anything, including when discovery overlaps the workspace list', async () => {
    const { data, ctl, spy } = setup();
    ctl.snapshot = snapshot;
    expect(await data.terminals()).toEqual({
      ok: true,
      terminals: [
        { ...ref, title: 'Build', agent: 'claude', state: 'idle' },
        { ...ref, terminalId: 'term-2', title: '', agent: null, state: null },
      ],
    });
    expect(spy.execs).toEqual([{ file: CLI, args: ['snapshot', '--json'], cwd: HOME }]);
    ctl.snapshot = { workspaces: [] };
    expect(await data.terminals()).toEqual({ ok: true, terminals: [] });
    ctl.snapshot = { unrecognized: 'no terminals' };
    expect(await data.terminals()).toMatchObject({ ok: false });
    expect(await setup({ paradev: 'missing' }).data.terminals()).toMatchObject({ ok: false, error: expect.stringMatching(/not found/i) });
  });

  test('a failed local layout is not proof that the saved terminals exited', async () => {
    const { data, ctl } = setup();
    ctl.snapshot = { workspaces: [{ id: ALPHA_ID, layoutError: 'offline', terminals: [] }] };
    expect(await data.terminals()).toMatchObject({ ok: false, error: expect.stringMatching(/incomplete/i) });
    ctl.snapshot = snapshot;
    expect(await data.terminals()).toMatchObject({ ok: true, terminals: [{ ...ref }, { terminalId: 'term-2' }] });
  });

  test('an unrelated layout failure protects saved cards but allows a verified local attachment', async () => {
    const { data, ctl } = setup();
    ctl.snapshot = { workspaces: [...snapshot.workspaces, { id: 'unrelated', layoutError: 'offline', terminals: [] }] };
    await data.list();
    expect(await data.terminals()).toMatchObject({ ok: false });
    expect(await data.terminalRoot(ALPHA, ref)).toMatchObject({ ok: true });
    ctl.snapshot = { workspaces: [{ ...snapshot.workspaces[0], layoutError: 'offline' }] };
    expect(await data.terminalRoot(ALPHA, ref)).toMatchObject({ ok: false });
  });

  test('attach and close use the same exact local pair with fresh checks before each action', async () => {
    const { data, ctl, spy } = setup();
    ctl.snapshot = snapshot;
    ctl.read = { terminalId: ref.terminalId, text: 'previous line\n\x1b[31mready\x1b[0m\x07' };
    ctl.close = { terminalId: ref.terminalId, status: 'disposed' };
    await data.list();
    expect(await data.terminalRoot(ALPHA, ref)).toEqual({
      ok: true, cwd: ALPHA, attach: { file: CLI, args: ['terminals', 'attach', ...target], screen: 'previous line\r\nready' },
    });
    expect(await data.closeTerminal(ref)).toEqual({ ok: true });
    expect(spy.execs.filter(e => e.args[0] === 'ws')).toHaveLength(3);
    expect(spy.execs.filter(e => e.args[0] === 'snapshot')).toHaveLength(2);
    expect(spy.execs.filter(e => e.args[0] === 'terminals')).toEqual([
      { file: CLI, args: ['terminals', 'read', ...target, '--max-lines', '80', '--json'], cwd: HOME },
      { file: CLI, args: ['terminals', 'close', ...target, '--json'], cwd: HOME },
    ]);
    ctl.close = { terminalId: 'other', status: 'disposed' };
    expect(await data.closeTerminal(ref)).toMatchObject({ ok: false });
  });

  test('an unavailable, unrelated or oversized screen never reaches the attachment', async () => {
    const { data, ctl } = setup();
    ctl.snapshot = snapshot;
    await data.list();
    for (const read of [null, { terminalId: 'other', text: 'wrong' }, { terminalId: ref.terminalId, text: 'a'.repeat(65_537) }]) {
      ctl.read = read;
      expect(await data.terminalRoot(ALPHA, ref)).toEqual({
        ok: true, cwd: ALPHA, attach: { file: CLI, args: ['terminals', 'attach', ...target] },
      });
    }
  });

  test('an unlisted, moved, missing or stale workspace or session never gets a bridge or a close', async () => {
    const { data, ctl, spy } = setup();
    ctl.snapshot = snapshot;
    expect(await data.closeTerminal(ref)).toMatchObject({ ok: false });
    await data.list();
    expect(await data.terminalRoot(REPO, ref)).toMatchObject({ ok: false });
    expect(await data.terminalRoot(ALPHA, { ...ref, terminalId: 'other' })).toMatchObject({ ok: false });
    expect(await data.closeTerminal({ ...ref, workspaceId: GONE_ID })).toMatchObject({ ok: false });
    ctl.snapshot = { workspaces: [{ ...snapshot.workspaces[0], id: GONE_ID }] };
    expect(await data.closeTerminal(ref)).toMatchObject({ ok: false });
    expect(await data.terminalRoot(ALPHA, ref)).toMatchObject({ ok: false });
    ctl.snapshot = snapshot;
    ctl.rows = [{ id: ALPHA_ID, worktreePath: REPO }];
    expect(await data.closeTerminal(ref)).toMatchObject({ ok: false });
    expect(await data.terminalRoot(ALPHA, ref)).toMatchObject({ ok: false });
    ctl.rows = [];
    expect(await data.closeTerminal(ref)).toMatchObject({ ok: false });
    expect(spy.execs.some(e => e.args[0] === 'terminals')).toBe(false);
  });
});

describe('terminalRoot: where a terminal may start', () => {
  test('a known root that is a folder', async () => {
    const { data } = setup();
    await data.list();
    expect(await data.terminalRoot(ALPHA)).toEqual({ ok: true, cwd: ALPHA });
    expect(await data.terminalRoot(HOME)).toEqual({ ok: true, cwd: HOME });
  });

  test('never an arbitrary folder', async () => {
    const { data } = setup();
    await data.list();
    expect(await data.terminalRoot(UNLISTED)).toMatchObject({ ok: false });
    expect(await data.terminalRoot('/')).toMatchObject({ ok: false });
    expect(await data.terminalRoot(path.join(ALPHA, 'sub'))).toMatchObject({ ok: false });
  });
});

describe('reveal in Finder', () => {
  test('shows a known root, by the path main holds', async () => {
    const { data, spy } = setup();
    await data.list();
    expect(await data.reveal(ALPHA)).toEqual({ ok: true });
    expect(await data.reveal(HOME)).toEqual({ ok: true });
    expect(spy.revealed).toEqual([ALPHA, HOME]);
  });

  test('nothing else: not a file inside a root, not another folder', async () => {
    const { data, spy } = setup();
    await data.list();
    expect(await data.reveal(path.join(ALPHA, 'readme.md'))).toMatchObject({ ok: false });
    expect(await data.reveal(UNLISTED)).toMatchObject({ ok: false });
    expect(spy.revealed).toEqual([]);
  });
});

describe('open in Paradev', () => {
  test('opens the deep link main builds for an id it listed', async () => {
    const { data, spy } = setup();
    await data.list();
    expect(await data.openInParadev(ALPHA_ID)).toEqual({ ok: true });
    expect(spy.opened).toEqual([`paradev://v2-workspace/${ALPHA_ID}`]);
  });

  test('an id main never listed is refused: unknown, a built-in, a URL, a path', async () => {
    const { data, spy } = setup();
    await data.list();
    for (const id of ['5c1d2e3f-0a1b-4c2d-8e3f-0000000000ff', 'home', 'repo', `paradev://v2-workspace/${ALPHA_ID}`, 'https://evil.example', `${ALPHA_ID}/../x`, ALPHA, '', null, 3]) {
      const r = await data.openInParadev(id);
      expect(r, String(id)).toMatchObject({ ok: false });
    }
    expect(spy.opened).toEqual([]);
  });

  test('nothing is openable before a list, and ids from the git fallback never are', async () => {
    const fresh = setup();
    expect(await fresh.data.openInParadev(ALPHA_ID)).toMatchObject({ ok: false });

    const fallback = setup({ paradev: 'missing' });
    const list = await fallback.data.list();
    expect(list).toMatchObject({ ok: true, source: 'git-worktree' });
    if (!list.ok) return;
    const id = list.projects[0]!.workspaces[0]!.id;
    expect(await fallback.data.openInParadev(id)).toMatchObject({ ok: false });
    expect(await fallback.data.openInParadev(ALPHA_ID)).toMatchObject({ ok: false });
    expect(fallback.spy.opened).toEqual([]);
    // but the worktree it listed is a known root
    expect(await fallback.data.gitSummary(list.projects[0]!.workspaces[0]!.path)).toMatchObject({ ok: true, isRepo: true });
  });

  test('when nothing on this Mac opens the link, it says so', async () => {
    const { data } = setup({ openFails: true });
    await data.list();
    const r = await data.openInParadev(ALPHA_ID);
    expect(r).toMatchObject({ ok: false });
    if (!r.ok) expect(r.error).toMatch(/no application/);
  });
});

describe('what the data layer runs', () => {
  test('listing and opening workspace folders only run the read-only list', async () => {
    const { data, spy } = setup();
    await data.list();
    await data.list();
    await data.openInParadev(ALPHA_ID);
    await data.reveal(ALPHA);
    const cli = spy.execs.filter((e) => e.file === CLI);
    expect(cli).toHaveLength(2);
    for (const call of cli) expect(call.args).toEqual(['ws', 'list', '--local', '--json']);
  });

  test('a failure inside is an answer, not a rejection', async () => {
    const data = createWorkspaceData({
      exec: createExec(),
      home: HOME,
      repoPath: REPO,
      tools: async () => {
        throw new Error('the login shell did not answer');
      },
      isDir: () => true,
      reveal: () => {
        throw new Error('finder is busy');
      },
      openUrl: async () => {},
    });
    expect(await data.list()).toEqual({ ok: false, error: 'the login shell did not answer' });
    expect(await data.gitSummary(HOME)).toEqual({ ok: false, error: 'the login shell did not answer' });
    expect(await data.gitChanges(HOME, 'all')).toMatchObject({ ok: false });
    expect(await data.gitDiff(HOME, 'notes.txt', 'all')).toMatchObject({ ok: false });
    expect(await data.reveal(HOME)).toEqual({ ok: false, error: 'finder is busy' });
    // a listing does not need git to succeed
    expect(await data.filesList(HOME, '')).toMatchObject({ ok: true, ignoreChecked: false });
  });
});
