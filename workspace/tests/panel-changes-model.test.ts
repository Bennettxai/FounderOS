import { describe, expect, test } from 'vitest';
import type { ChangedFile, GitChangesResult, GitSummaryResult } from '../src/shared/workspace-data';
import { branchLine, changesView, fileFingerprint, filesLabel, fingerprintFor, scopeNote, statusEntries } from '../src/renderer/terminal/panel/changes-model';

const summary = (over: Partial<Extract<GitSummaryResult, { isRepo: true }>> = {}): GitSummaryResult => ({
  ok: true,
  isRepo: true,
  branch: 'feature/panel',
  detached: false,
  head: 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678',
  baseBranch: 'origin/main',
  mergeBase: '0123456789abcdef0123456789abcdef01234567',
  ...over,
});

const file = (over: Partial<ChangedFile> & { path: string }): ChangedFile => ({
  status: 'modified',
  additions: 1,
  deletions: 0,
  binary: false,
  counted: true,
  ...over,
});

const changes = (files: ChangedFile[], over: Partial<Extract<GitChangesResult, { isRepo: true }>> = {}): GitChangesResult => ({
  ok: true,
  isRepo: true,
  scope: 'all',
  baseBranch: 'origin/main',
  comparedWith: '0123456789abcdef0123456789abcdef01234567',
  files,
  totals: {
    files: files.length,
    additions: files.reduce((n, f) => n + f.additions, 0),
    deletions: files.reduce((n, f) => n + f.deletions, 0),
    uncounted: files.filter((f) => !f.counted).length,
  },
  truncated: false,
  ...over,
});

describe('branchLine: "branch from base" at the top of the Changes tab', () => {
  test('the branch and the base it is compared with', () => {
    expect(branchLine(summary())).toEqual({ branch: 'feature/panel', from: 'origin/main', detached: false });
  });

  test('no base branch: only the branch', () => {
    expect(branchLine(summary({ baseBranch: null, mergeBase: null }))).toEqual({ branch: 'feature/panel', from: null, detached: false });
  });

  test('a detached HEAD reads as the short commit', () => {
    expect(branchLine(summary({ branch: null, detached: true }))).toEqual({ branch: 'a1b2c3d', from: 'origin/main', detached: true });
  });

  test('a repository with no commits yet', () => {
    expect(branchLine(summary({ branch: 'main', head: null, baseBranch: null, mergeBase: null }))).toEqual({ branch: 'main', from: null, detached: false });
  });

  test('nothing to say when there is no repository or no answer', () => {
    expect(branchLine({ ok: true, isRepo: false, reason: 'Not a git repository.' })).toBeNull();
    expect(branchLine({ ok: false, error: 'git timed out' })).toBeNull();
    expect(branchLine(null)).toBeNull();
  });
});

describe('scopeNote: saying what the list is compared with when it is not the obvious thing', () => {
  test('nothing to add when "all" has a base', () => {
    expect(scopeNote(changes([]))).toBeNull();
  });

  test('"all" without a base branch is the uncommitted changes', () => {
    expect(scopeNote(changes([], { baseBranch: null }))).toBe('No base branch found: showing uncommitted changes, compared with the last commit.');
  });

  test('no commits yet', () => {
    expect(scopeNote(changes([], { baseBranch: null, comparedWith: null }))).toBe('No commits yet: every file is new.');
  });

  test('"uncommitted" needs no note', () => {
    expect(scopeNote(changes([], { scope: 'uncommitted', baseBranch: null }))).toBeNull();
  });
});

describe('changesView: what the Changes tab draws', () => {
  test('loading until the first answer', () => {
    expect(changesView({ summary: null, changes: null, error: null })).toEqual({ kind: 'loading' });
  });

  test('a request that threw is an error with its message', () => {
    expect(changesView({ summary: null, changes: null, error: 'IPC closed' })).toEqual({ kind: 'error', message: 'IPC closed' });
  });

  test('a refusal from main is an error with its sentence', () => {
    expect(changesView({ summary: summary(), changes: { ok: false, error: 'git timed out' }, error: null })).toEqual({ kind: 'error', message: 'git timed out' });
    expect(changesView({ summary: { ok: false, error: 'Unknown folder.' }, changes: null, error: null })).toEqual({ kind: 'error', message: 'Unknown folder.' });
  });

  test('a folder that is not a git repository says so, with the reason', () => {
    const notRepo = { ok: true as const, isRepo: false as const, reason: 'This folder is not a git repository.' };
    expect(changesView({ summary: notRepo, changes: notRepo, error: null })).toEqual({ kind: 'not-repo', reason: 'This folder is not a git repository.' });
  });

  test('the list, its totals and the branch line', () => {
    const files = [file({ path: 'src/a.ts', additions: 5, deletions: 2 }), file({ path: 'b.md', status: 'added', additions: 3 })];
    const view = changesView({ summary: summary(), changes: changes(files), error: null });
    expect(view).toEqual({
      kind: 'ready',
      branch: { branch: 'feature/panel', from: 'origin/main', detached: false },
      scope: 'all',
      note: null,
      files,
      totals: { files: 2, additions: 8, deletions: 2 },
      truncated: null,
      uncounted: 0,
    });
  });

  test('a list cut at the cap says how many it shows of how many', () => {
    const files = [file({ path: 'a.ts' })];
    const view = changesView({
      summary: summary(),
      changes: changes(files, { truncated: true, totals: { files: 7000, additions: 10, deletions: 4, uncounted: 2 } }),
      error: null,
    });
    expect(view).toMatchObject({ kind: 'ready', truncated: { shown: 1, total: 7000 }, uncounted: 2 });
  });

  test('the last good list stays while the summary alone failed', () => {
    const view = changesView({ summary: { ok: false, error: 'slow' }, changes: changes([file({ path: 'a.ts' })]), error: null });
    expect(view).toMatchObject({ kind: 'ready', branch: null });
  });
});

describe('filesLabel', () => {
  test('singular and plural', () => {
    expect(filesLabel(0)).toBe('0 files');
    expect(filesLabel(1)).toBe('1 file');
    expect(filesLabel(8)).toBe('8 files');
  });
});

describe('fingerprints: how a diff pane knows the list says its file changed', () => {
  test('the same file state gives the same fingerprint', () => {
    expect(fileFingerprint(file({ path: 'a.ts', additions: 2 }))).toBe(fileFingerprint(file({ path: 'a.ts', additions: 2 })));
  });

  test('a different count, status or old path gives a different one', () => {
    const base = fileFingerprint(file({ path: 'a.ts', additions: 2 }));
    expect(fileFingerprint(file({ path: 'a.ts', additions: 3 }))).not.toBe(base);
    expect(fileFingerprint(file({ path: 'a.ts', additions: 2, deletions: 1 }))).not.toBe(base);
    expect(fileFingerprint(file({ path: 'a.ts', additions: 2, status: 'added' }))).not.toBe(base);
    expect(fileFingerprint(file({ path: 'a.ts', additions: 2, status: 'renamed', oldPath: 'b.ts' }))).not.toBe(base);
  });

  test('fingerprintFor: the file in a list, "gone" when it left the list, null when the list is for another scope or missing', () => {
    const list = changes([file({ path: 'a.ts', additions: 2 })]);
    expect(fingerprintFor(list, 'a.ts', 'all')).toBe(fileFingerprint(file({ path: 'a.ts', additions: 2 })));
    expect(fingerprintFor(list, 'other.ts', 'all')).toBe('gone');
    expect(fingerprintFor(list, 'a.ts', 'uncommitted')).toBeNull();
    expect(fingerprintFor(null, 'a.ts', 'all')).toBeNull();
    expect(fingerprintFor({ ok: false, error: 'x' }, 'a.ts', 'all')).toBeNull();
    // A cut list cannot say a file left it.
    expect(fingerprintFor(changes([], { truncated: true }), 'a.ts', 'all')).toBeNull();
  });
});

describe('statusEntries: the changed files, for colouring the file tree', () => {
  test('one entry per changed file', () => {
    expect(statusEntries([file({ path: 'src/a.ts' }), file({ path: 'new.md', status: 'untracked' }), file({ path: 'gone.md', status: 'deleted' })])).toEqual([
      { path: 'src/a.ts', status: 'modified' },
      { path: 'new.md', status: 'untracked' },
      { path: 'gone.md', status: 'deleted' },
    ]);
  });
});
