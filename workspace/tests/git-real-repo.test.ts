/**
 * The git functions against real repositories, built fresh in the OS temp dir
 * with the git on this machine. Nothing is mocked: this is the proof that the
 * flags, the `-z` parsing and the merge-base logic agree with git itself.
 *
 *   T/remote.git        bare, the "origin"
 *   T/work              a clone on branch feat/x, with committed and
 *                       uncommitted changes (the main subject)
 *   T/detached          a second worktree of it, on a detached HEAD
 *   T/empty             `git init`, no commits yet
 *   T/no-remote         commits, no remote: nothing to compare a branch with
 *   T/plain             not a repository
 *   T/outside.txt       a file no diff may ever read
 */
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createExec } from '../src/main/exec';
import { gitChanges } from '../src/main/git/changes';
import { DIFF_SIDE_CAP, gitDiff } from '../src/main/git/diff';
import { createGit, type Git } from '../src/main/git/run';
import { gitSummary } from '../src/main/git/summary';
import { listWorkspaces } from '../src/main/workspaces/list';
import {
  GitChangesResultSchema,
  GitDiffResultSchema,
  GitSummaryResultSchema,
  WorkspacesResultSchema,
  type ChangedFile,
} from '../src/shared/workspace-data';

const WEIRD = 'we\tird "q" ü.txt';

let T: string;
let WORK: string;
let MAIN_SHA: string;
let HEAD_SHA: string;
let HOOK_MARKER: string;

// The test's own git: an isolated identity and no user or system config.
const TEST_GIT_ENV = {
  PATH: process.env.PATH ?? '',
  HOME: os.homedir(),
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.test',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.test',
};
const sh = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, env: TEST_GIT_ENV, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const write = (root: string, rel: string, data: string | Buffer) => {
  mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  writeFileSync(path.join(root, rel), data);
};

// The app's git, exactly as main builds it. HOME is the temp dir so the
// machine's own git config cannot change what these tests see.
const exec = createExec();
const gitIn = (cwd: string): Git => createGit({ exec, binary: 'git', env: { PATH: process.env.PATH ?? '', HOME: T }, cwd });

beforeAll(() => {
  T = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'founderos-git-')));
  WORK = path.join(T, 'work');
  HOOK_MARKER = path.join(T, 'a-hook-ran');
  writeFileSync(path.join(T, 'outside.txt'), 'secret\n');
  mkdirSync(path.join(T, 'plain'));
  writeFileSync(path.join(T, 'plain', 'note.txt'), 'x\n');

  sh(T, 'init', '-q', '--bare', '-b', 'main', 'remote.git');
  sh(T, 'clone', '-q', 'remote.git', 'work');
  sh(WORK, 'checkout', '-q', '-B', 'main');
  write(WORK, 'keep.txt', 'one\ntwo\nthree\n');
  write(WORK, 'old name.txt', 'old name\nline 2\nline 3\nline 4\n');
  write(WORK, 'gone.txt', 'gone\n');
  write(WORK, 'logo.bin', Buffer.from([0, 1, 2, 0x62, 0x69, 0x6e]));
  write(WORK, 'src/app.ts', 'a\nb\n');
  write(WORK, '.gitignore', '*.log\n');
  sh(WORK, 'add', '-A');
  sh(WORK, 'commit', '-q', '-m', 'init');
  sh(WORK, 'push', '-q', 'origin', 'main');
  sh(WORK, 'remote', 'set-head', 'origin', 'main');
  MAIN_SHA = sh(WORK, 'rev-parse', 'HEAD');

  // committed on the branch
  sh(WORK, 'checkout', '-q', '-b', 'feat/x');
  write(WORK, 'keep.txt', 'one\nTWO\nthree\nfour\n');
  sh(WORK, 'mv', 'old name.txt', 'new name.txt');
  write(WORK, 'new name.txt', 'old name\nline 2\nline 3\nline 4\nline 5\n');
  sh(WORK, 'rm', '-q', 'gone.txt');
  write(WORK, 'added file.txt', 'hello\n');
  sh(WORK, 'add', '-A');
  sh(WORK, 'commit', '-q', '-m', 'work');
  HEAD_SHA = sh(WORK, 'rev-parse', 'HEAD');
  sh(WORK, 'worktree', 'add', '-q', '--detach', path.join(T, 'detached'));

  // not committed
  write(WORK, 'logo.bin', Buffer.from([0, 9, 0x63, 0x68, 0x61, 0x6e, 0x67, 0x65, 0x64]));
  write(WORK, 'src/app.ts', 'a\nb\nc\n');
  sh(WORK, 'add', 'src/app.ts');
  write(WORK, 'staged-new.txt', 'staged\n');
  sh(WORK, 'add', 'staged-new.txt');
  write(WORK, 'untracked note.md', 'u1\nu2\n');
  write(WORK, WEIRD, 'tab\there\n');
  write(WORK, 'notes/todo.txt', 'n\n');
  write(WORK, 'debug.log', 'ignored\n');
  write(WORK, 'big-untracked.txt', 'a line of some length\n'.repeat(60_000));
  write(WORK, 'blob.dat', Buffer.from([0x50, 0x4b, 0, 0, 7, 7, 7]));
  symlinkSync('../outside.txt', path.join(WORK, 'link-out'));

  // Traps: if any command this app runs triggered a hook or the fsmonitor, the marker appears.
  const trap = path.join(T, 'trap.sh');
  writeFileSync(trap, `#!/bin/sh\ntouch "${HOOK_MARKER}"\n`);
  chmodSync(trap, 0o755);
  for (const hook of ['post-index-change', 'post-checkout', 'pre-commit', 'reference-transaction']) {
    writeFileSync(path.join(WORK, '.git', 'hooks', hook), `#!/bin/sh\ntouch "${HOOK_MARKER}"\n`);
    chmodSync(path.join(WORK, '.git', 'hooks', hook), 0o755);
  }
  sh(WORK, 'config', 'core.fsmonitor', trap);
  rmSync(HOOK_MARKER, { force: true }); // `git config` above may have fired reference hooks

  // a repository with no commits
  const empty = path.join(T, 'empty');
  mkdirSync(empty);
  sh(empty, 'init', '-q', '-b', 'main');
  write(empty, 'first.txt', 'first\n');
  sh(empty, 'add', 'first.txt');
  write(empty, 'loose.txt', 'loose\n');

  // commits, a branch, no remote
  const lone = path.join(T, 'no-remote');
  mkdirSync(lone);
  sh(lone, 'init', '-q', '-b', 'main');
  write(lone, 'a.txt', 'a\n');
  sh(lone, 'add', '-A');
  sh(lone, 'commit', '-q', '-m', 'one');
  sh(lone, 'checkout', '-q', '-b', 'topic');
  write(lone, 'b.txt', 'b\n');
  sh(lone, 'add', '-A');
  sh(lone, 'commit', '-q', '-m', 'two');
  write(lone, 'a.txt', 'a\nmore\n');
});

afterAll(() => rmSync(T, { recursive: true, force: true }));

const summary = (root: string) => gitSummary(gitIn(root), root);
const changes = (root: string, scope: 'all' | 'uncommitted') => gitChanges(gitIn(root), root, scope);
const diff = (root: string, rel: unknown, scope: 'all' | 'uncommitted', caps?: { side?: number; patch?: number }) =>
  gitDiff(gitIn(root), root, rel, scope, caps);

async function files(root: string, scope: 'all' | 'uncommitted'): Promise<ChangedFile[]> {
  const r = await changes(root, scope);
  if (!r.ok || !r.isRepo) throw new Error(JSON.stringify(r));
  return r.files;
}
const row = (list: ChangedFile[], p: string) => list.find((f) => f.path === p);

describe('gitSummary', () => {
  test('a branch: its name, its commit, the remote default branch and where it left it', async () => {
    const r = await summary(WORK);
    expect(r).toEqual({
      ok: true,
      isRepo: true,
      branch: 'feat/x',
      detached: false,
      head: HEAD_SHA,
      baseBranch: 'origin/main',
      mergeBase: MAIN_SHA,
    });
    expect(GitSummaryResultSchema.safeParse(r).success).toBe(true);
  });

  test('a folder that is not a repository is a state, not an error', async () => {
    const r = await summary(path.join(T, 'plain'));
    expect(r).toMatchObject({ ok: true, isRepo: false });
    if (r.ok && !r.isRepo) expect(r.reason).toMatch(/not a git repository/i);
    expect(GitSummaryResultSchema.safeParse(r).success).toBe(true);
  });

  test('a folder inside a repository, but not its top level, is not treated as one', async () => {
    const r = await summary(path.join(WORK, 'src'));
    expect(r).toMatchObject({ ok: true, isRepo: false });
    if (r.ok && !r.isRepo) expect(r.reason).toMatch(/inside the repository/);
  });

  test('a detached HEAD has no branch', async () => {
    expect(await summary(path.join(T, 'detached'))).toEqual({
      ok: true,
      isRepo: true,
      branch: null,
      detached: true,
      head: HEAD_SHA,
      baseBranch: 'origin/main',
      mergeBase: MAIN_SHA,
    });
  });

  test('a repository with no commits yet', async () => {
    expect(await summary(path.join(T, 'empty'))).toEqual({
      ok: true,
      isRepo: true,
      branch: 'main',
      detached: false,
      head: null,
      baseBranch: null,
      mergeBase: null,
    });
  });

  test('no remote, so no base branch', async () => {
    expect(await summary(path.join(T, 'no-remote'))).toMatchObject({ ok: true, isRepo: true, branch: 'topic', baseBranch: null, mergeBase: null });
  });

  test('a folder that is gone is an error with a reason', async () => {
    const r = await gitSummary(gitIn(path.join(T, 'never-existed')), path.join(T, 'never-existed'));
    expect(r).toMatchObject({ ok: false });
  });
});

describe('gitChanges', () => {
  test('uncommitted: the working tree and the index against HEAD, untracked files included', async () => {
    const r = await changes(WORK, 'uncommitted');
    if (!r.ok || !r.isRepo) throw new Error(JSON.stringify(r));
    expect(r.scope).toBe('uncommitted');
    expect(r.baseBranch).toBe('origin/main');
    expect(r.comparedWith).toBe(HEAD_SHA);
    expect(r.files).toEqual([
      { path: 'big-untracked.txt', status: 'untracked', additions: 0, deletions: 0, binary: false, counted: false },
      { path: 'blob.dat', status: 'untracked', additions: 0, deletions: 0, binary: true, counted: false },
      { path: 'link-out', status: 'untracked', additions: 1, deletions: 0, binary: false, counted: true },
      { path: 'logo.bin', status: 'modified', additions: 0, deletions: 0, binary: true, counted: false },
      { path: 'notes/todo.txt', status: 'untracked', additions: 1, deletions: 0, binary: false, counted: true },
      { path: 'src/app.ts', status: 'modified', additions: 1, deletions: 0, binary: false, counted: true },
      { path: 'staged-new.txt', status: 'added', additions: 1, deletions: 0, binary: false, counted: true },
      { path: 'untracked note.md', status: 'untracked', additions: 2, deletions: 0, binary: false, counted: true },
      { path: WEIRD, status: 'untracked', additions: 1, deletions: 0, binary: false, counted: true },
    ]);
    expect(r.totals).toEqual({ files: 9, additions: 7, deletions: 0, uncounted: 3 });
    expect(r.truncated).toBe(false);
    expect(GitChangesResultSchema.safeParse(r).success).toBe(true);
  });

  test('all: everything on the branch since it left the base, committed or not', async () => {
    const r = await changes(WORK, 'all');
    if (!r.ok || !r.isRepo) throw new Error(JSON.stringify(r));
    expect(r.comparedWith).toBe(MAIN_SHA);
    expect(r.files.map((f) => [f.path, f.status])).toEqual([
      ['added file.txt', 'added'],
      ['big-untracked.txt', 'untracked'],
      ['blob.dat', 'untracked'],
      ['gone.txt', 'deleted'],
      ['keep.txt', 'modified'],
      ['link-out', 'untracked'],
      ['logo.bin', 'modified'],
      ['new name.txt', 'renamed'],
      ['notes/todo.txt', 'untracked'],
      ['src/app.ts', 'modified'],
      ['staged-new.txt', 'added'],
      ['untracked note.md', 'untracked'],
      [WEIRD, 'untracked'],
    ]);
    expect(row(r.files, 'keep.txt')).toMatchObject({ additions: 2, deletions: 1, binary: false, counted: true });
    expect(row(r.files, 'gone.txt')).toMatchObject({ additions: 0, deletions: 1 });
    expect(row(r.files, 'new name.txt')).toMatchObject({ oldPath: 'old name.txt', additions: 1, deletions: 0 });
    expect(row(r.files, 'logo.bin')).toMatchObject({ binary: true, counted: false });
    expect(r.totals).toEqual({ files: 13, additions: 11, deletions: 2, uncounted: 3 });
    expect(GitChangesResultSchema.safeParse(r).success).toBe(true);
  });

  test('ignored files never show up', async () => {
    expect(row(await files(WORK, 'all'), 'debug.log')).toBeUndefined();
  });

  test('an untracked file over 1 MB is listed but not counted; a binary one is flagged by its NUL bytes', async () => {
    expect(statSync(path.join(WORK, 'big-untracked.txt')).size).toBeGreaterThan(1024 * 1024);
    const list = await files(WORK, 'uncommitted');
    expect(row(list, 'big-untracked.txt')).toMatchObject({ counted: false, additions: 0, binary: false });
    expect(row(list, 'blob.dat')).toMatchObject({ counted: false, binary: true });
  });

  test('the file cap cuts the list, keeps the true total and says so', async () => {
    const r = await gitChanges(gitIn(WORK), WORK, 'all', { maxFiles: 4 });
    if (!r.ok || !r.isRepo) throw new Error(JSON.stringify(r));
    expect(r.files).toHaveLength(4);
    expect(r.truncated).toBe(true);
    expect(r.totals.files).toBe(13);
  });

  test('only so many untracked files are opened to count their lines', async () => {
    const r = await gitChanges(gitIn(WORK), WORK, 'uncommitted', { maxCounted: 2 });
    if (!r.ok || !r.isRepo) throw new Error(JSON.stringify(r));
    const untracked = r.files.filter((f) => f.status === 'untracked');
    expect(untracked).toHaveLength(6);
    // big and blob are looked at first and count for the two; the rest are left alone.
    expect(untracked.filter((f) => f.counted)).toHaveLength(0);
  });

  test('not a repository: the same clear state as the summary', async () => {
    const r = await changes(path.join(T, 'plain'), 'all');
    expect(r).toMatchObject({ ok: true, isRepo: false });
    expect(GitChangesResultSchema.safeParse(r).success).toBe(true);
  });

  test('no commits yet: what is staged is added, the rest untracked', async () => {
    const r = await changes(path.join(T, 'empty'), 'uncommitted');
    if (!r.ok || !r.isRepo) throw new Error(JSON.stringify(r));
    expect(r.comparedWith).toBeNull();
    expect(r.files.map((f) => [f.path, f.status, f.additions])).toEqual([
      ['first.txt', 'added', 1],
      ['loose.txt', 'untracked', 1],
    ]);
  });

  test('no base branch: "all" is the uncommitted changes, and says there is no base', async () => {
    const lone = path.join(T, 'no-remote');
    const all = await changes(lone, 'all');
    const uncommitted = await changes(lone, 'uncommitted');
    if (!all.ok || !all.isRepo || !uncommitted.ok || !uncommitted.isRepo) throw new Error('not a repo');
    expect(all.baseBranch).toBeNull();
    expect(all.files).toEqual(uncommitted.files);
    expect(all.files.map((f) => f.path)).toEqual(['a.txt']);
  });
});

describe('gitDiff', () => {
  test('a modified file: the patch and both texts', async () => {
    const r = await diff(WORK, 'keep.txt', 'all');
    if (!r.ok) throw new Error(r.error);
    expect(r).toMatchObject({
      path: 'keep.txt',
      oldPath: null,
      status: 'modified',
      oldText: 'one\ntwo\nthree\n',
      newText: 'one\nTWO\nthree\nfour\n',
      binary: false,
      truncated: false,
    });
    expect(r.patch.startsWith('diff --git a/keep.txt b/keep.txt\n')).toBe(true);
    expect(r.patch).toContain('\n-two\n+TWO\n');
    expect(r.patch).toContain('\n+four\n');
    expect(GitDiffResultSchema.safeParse(r).success).toBe(true);
  });

  test('the scope decides what it is compared with', async () => {
    const staged = await diff(WORK, 'src/app.ts', 'uncommitted');
    expect(staged).toMatchObject({ ok: true, status: 'modified', oldText: 'a\nb\n', newText: 'a\nb\nc\n' });
    // keep.txt changed on the branch but not since the last commit
    const none = await diff(WORK, 'keep.txt', 'uncommitted');
    expect(none).toMatchObject({ ok: false });
    if (!none.ok) expect(none.error).toMatch(/no changes/i);
  });

  test('a renamed file is compared with the file it was', async () => {
    const r = await diff(WORK, 'new name.txt', 'all');
    if (!r.ok) throw new Error(r.error);
    expect(r).toMatchObject({
      status: 'renamed',
      oldPath: 'old name.txt',
      oldText: 'old name\nline 2\nline 3\nline 4\n',
      newText: 'old name\nline 2\nline 3\nline 4\nline 5\n',
    });
    expect(r.patch).toContain('rename from old name.txt');
    expect(r.patch).toContain('rename to new name.txt');
    expect(r.patch).toContain('+line 5');
  });

  test('a deleted file has only a before; an added one only an after', async () => {
    const gone = await diff(WORK, 'gone.txt', 'all');
    expect(gone).toMatchObject({ ok: true, status: 'deleted', oldText: 'gone\n', newText: '' });
    if (gone.ok) expect(gone.patch).toContain('deleted file mode');
    const added = await diff(WORK, 'added file.txt', 'all');
    expect(added).toMatchObject({ ok: true, status: 'added', oldText: '', newText: 'hello\n' });
    if (added.ok) expect(added.patch).toContain('new file mode');
  });

  test('an untracked file gets a patch too, as a new file', async () => {
    const r = await diff(WORK, 'untracked note.md', 'uncommitted');
    if (!r.ok) throw new Error(r.error);
    expect(r).toMatchObject({ status: 'untracked', oldPath: null, oldText: '', newText: 'u1\nu2\n', binary: false, truncated: false });
    expect(r.patch).toBe(
      'diff --git a/untracked note.md b/untracked note.md\nnew file mode 100644\n--- /dev/null\n+++ b/untracked note.md\n@@ -0,0 +1,2 @@\n+u1\n+u2\n',
    );
    expect(await diff(WORK, 'notes/todo.txt', 'all')).toMatchObject({ ok: true, status: 'untracked', newText: 'n\n' });
  });

  test('a name with a tab, quotes and a non-ASCII letter works end to end', async () => {
    const r = await diff(WORK, WEIRD, 'uncommitted');
    expect(r).toMatchObject({ ok: true, path: WEIRD, status: 'untracked', newText: 'tab\there\n' });
  });

  test('a binary file is flagged; its bytes are not sent as text', async () => {
    expect(await diff(WORK, 'logo.bin', 'all')).toMatchObject({ ok: true, status: 'modified', binary: true, oldText: '', newText: '', patch: '' });
    expect(await diff(WORK, 'blob.dat', 'uncommitted')).toMatchObject({ ok: true, status: 'untracked', binary: true, newText: '', patch: '' });
  });

  test('a side over the cap is cut and marked, never an error', async () => {
    expect(DIFF_SIDE_CAP).toBe(400 * 1024);
    const big = await diff(WORK, 'big-untracked.txt', 'uncommitted');
    if (!big.ok) throw new Error(big.error);
    expect(big.truncated).toBe(true);
    expect(Buffer.byteLength(big.newText)).toBe(DIFF_SIDE_CAP);

    const small = await diff(WORK, 'keep.txt', 'all', { side: 6 });
    expect(small).toMatchObject({ ok: true, truncated: true, oldText: 'one\ntw', newText: 'one\nTW' });
    const patchCut = await diff(WORK, 'keep.txt', 'all', { patch: 20 });
    expect(patchCut).toMatchObject({ ok: true, truncated: true, patch: 'diff --git a/keep.tx' });
  });

  test('a link is diffed as a link: where it points is text, what it points at is never read', async () => {
    const r = await diff(WORK, 'link-out', 'uncommitted');
    if (!r.ok) throw new Error(r.error);
    expect(r).toMatchObject({ status: 'untracked', newText: '../outside.txt', binary: false });
    expect(r.patch).toContain('new file mode 120000');
    expect(r.patch).toContain('+../outside.txt');
    expect(JSON.stringify(r)).not.toContain('secret');
  });

  test('outside the root is refused: .., an absolute path, through a link', async () => {
    for (const rel of ['../outside.txt', 'src/../../outside.txt', path.join(T, 'outside.txt'), '/etc/passwd', path.join(WORK, 'keep.txt'), 'link-out/x', '', '.']) {
      const r = await diff(WORK, rel, 'all');
      expect(r, rel).toMatchObject({ ok: false });
      expect(JSON.stringify(r)).not.toContain('secret');
    }
    for (const rel of [null, 4, {}]) expect(await diff(WORK, rel, 'all')).toMatchObject({ ok: false });
  });

  test('an unchanged or ignored file has no diff to show', async () => {
    expect(await diff(WORK, '.gitignore', 'all')).toMatchObject({ ok: false });
    expect(await diff(WORK, 'debug.log', 'all')).toMatchObject({ ok: false });
    expect(await diff(WORK, 'no-such-file.txt', 'all')).toMatchObject({ ok: false });
  });

  test('not a repository: an error that says so', async () => {
    const r = await diff(path.join(T, 'plain'), 'note.txt', 'all');
    expect(r).toMatchObject({ ok: false });
    if (!r.ok) expect(r.error).toMatch(/not a git repository/i);
  });

  test('no commits yet: a staged file is all new', async () => {
    expect(await diff(path.join(T, 'empty'), 'first.txt', 'uncommitted')).toMatchObject({ ok: true, status: 'added', oldText: '', newText: 'first\n' });
    expect(await diff(path.join(T, 'empty'), 'loose.txt', 'all')).toMatchObject({ ok: true, status: 'untracked', newText: 'loose\n' });
  });
});

describe('the workspace list without Paradev: real `git worktree list`', () => {
  const list = (repoPath: string) =>
    listWorkspaces({
      exec,
      home: T,
      repoPath,
      tools: async () => ({ env: { PATH: process.env.PATH ?? '', HOME: T }, git: 'git', paradev: null, searched: [path.join(T, 'bin')] }),
      isDir: (p) => existsSync(p) && statSync(p).isDirectory(),
    });

  test('the checkout and its second worktree, as one project named after the folder', async () => {
    const r = await list(WORK);
    expect(WorkspacesResultSchema.safeParse(r).success).toBe(true);
    if (!r.ok) throw new Error(r.error);
    expect(r.source).toBe('git-worktree');
    expect(r.paradevError).toMatch(/not found/i);
    expect(r.worktreeError).toBeNull();
    expect(r.projects.map((p) => p.name)).toEqual(['work']);
    expect(r.projects[0]!.workspaces.map((w) => [w.path, w.branch, w.type, w.exists, w.projectName])).toEqual([
      [WORK, 'feat/x', 'local', true, 'work'],
      [path.join(T, 'detached'), null, 'worktree', true, 'work'],
    ]);
    expect(r.builtins.map((b) => [b.id, b.path, b.exists])).toEqual([
      ['home', T, true],
      ['repo', WORK, true],
    ]);
  });

  test('asked from the second worktree, the same two come back', async () => {
    const r = await list(path.join(T, 'detached'));
    if (!r.ok) throw new Error(r.error);
    expect(r.projects[0]!.workspaces.map((w) => w.path)).toEqual([WORK, path.join(T, 'detached')]);
  });

  test('a folder that is no repository, or is not there: no projects, and both reasons given', async () => {
    for (const where of [path.join(T, 'plain'), path.join(T, 'nowhere')]) {
      const r = await list(where);
      expect(WorkspacesResultSchema.safeParse(r).success).toBe(true);
      if (!r.ok) throw new Error(r.error);
      expect(r.source, where).toBe('none');
      expect(r.projects).toEqual([]);
      expect(r.paradevError).toMatch(/not found/i);
      expect(r.worktreeError, where).toEqual(expect.any(String));
      expect(r.builtins.map((b) => b.id)).toEqual(['home', 'repo']);
    }
  });
});

describe('reading never writes, and never runs a hook', () => {
  test('after everything above, the index and the refs are byte for byte the same and no hook or fsmonitor ran', async () => {
    const index = path.join(WORK, '.git', 'index');
    const before = { index: readFileSync(index), stat: statSync(index).mtimeMs, head: readFileSync(path.join(WORK, '.git', 'HEAD'), 'utf8') };
    await summary(WORK);
    await changes(WORK, 'all');
    await changes(WORK, 'uncommitted');
    await diff(WORK, 'keep.txt', 'all');
    await diff(WORK, 'src/app.ts', 'uncommitted');
    expect(readFileSync(index).equals(before.index)).toBe(true);
    expect(statSync(index).mtimeMs).toBe(before.stat);
    expect(readFileSync(path.join(WORK, '.git', 'HEAD'), 'utf8')).toBe(before.head);
    expect(existsSync(path.join(WORK, '.git', 'index.lock'))).toBe(false);
    expect(existsSync(HOOK_MARKER)).toBe(false);
  });

  test('the trap is real: git as a person runs it does trip the fsmonitor', () => {
    // Proves the marker would have appeared had the app's flags not stopped it.
    try {
      sh(WORK, 'status', '--porcelain');
    } catch {
      // a failing fsmonitor makes status complain; the marker is what matters
    }
    expect(existsSync(HOOK_MARKER)).toBe(true);
  });
});
