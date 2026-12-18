import { describe, expect, test } from 'vitest';
import { mergeChanges, parseLsFilesZ, parseNameStatusZ, parseNumstatZ, parseRawNumstatZ, pickBaseRef } from '../src/main/git/parse';
import { parseWorktreeList } from '../src/main/workspaces/worktrees';

// Recorded from git 2.50 in a throwaway repository (`-z` output, so the NULs
// are real): a branch that added, deleted, modified and renamed files, with a
// binary file and names that hold spaces, a tab, quotes and a non-ASCII letter.
const NAME_STATUS =
  'A\0added file.txt\0D\0gone.txt\0M\0keep.txt\0M\0logo.bin\0R081\0old name.txt\0new name.txt\0M\0src/app.ts\0';
const NUMSTAT =
  '1\t0\tadded file.txt\x000\t1\tgone.txt\x002\t1\tkeep.txt\0-\t-\tlogo.bin\x001\t0\t\0old name.txt\0new name.txt\x001\t0\tsrc/app.ts\0';
const LS_FILES = '.gitignore\0notes/todo.txt\0untracked note.md\0we\tird "q" ü.txt\0';

describe('parseNameStatusZ: `git diff --name-status -z -M`', () => {
  test('one entry per file, a rename with where it was', () => {
    expect(parseNameStatusZ(NAME_STATUS)).toEqual([
      { status: 'added', path: 'added file.txt' },
      { status: 'deleted', path: 'gone.txt' },
      { status: 'modified', path: 'keep.txt' },
      { status: 'modified', path: 'logo.bin' },
      { status: 'renamed', path: 'new name.txt', oldPath: 'old name.txt' },
      { status: 'modified', path: 'src/app.ts' },
    ]);
  });

  test('a type change and a conflict read as modified, a copy as added', () => {
    expect(parseNameStatusZ('T\0link\0U\0both.txt\0C075\0a.txt\0b.txt\0')).toEqual([
      { status: 'modified', path: 'link' },
      { status: 'modified', path: 'both.txt' },
      { status: 'added', path: 'b.txt' },
    ]);
  });

  test('nothing changed is an empty list, and a cut-off tail is dropped', () => {
    expect(parseNameStatusZ('')).toEqual([]);
    expect(parseNameStatusZ('M\0a.txt\0R100\0only-old')).toEqual([{ status: 'modified', path: 'a.txt' }]);
  });
});

describe('parseNumstatZ: `git diff --numstat -z -M`', () => {
  test('lines added and deleted per file; a binary file has no counts', () => {
    expect(parseNumstatZ(NUMSTAT)).toEqual([
      { path: 'added file.txt', additions: 1, deletions: 0, binary: false },
      { path: 'gone.txt', additions: 0, deletions: 1, binary: false },
      { path: 'keep.txt', additions: 2, deletions: 1, binary: false },
      { path: 'logo.bin', additions: 0, deletions: 0, binary: true },
      { path: 'new name.txt', oldPath: 'old name.txt', additions: 1, deletions: 0, binary: false },
      { path: 'src/app.ts', additions: 1, deletions: 0, binary: false },
    ]);
  });

  test('a name with tabs in it is kept whole', () => {
    expect(parseNumstatZ('3\t4\twe\tird\tname.txt\0')).toEqual([
      { path: 'we\tird\tname.txt', additions: 3, deletions: 4, binary: false },
    ]);
  });

  test('empty output and a cut-off tail', () => {
    expect(parseNumstatZ('')).toEqual([]);
    expect(parseNumstatZ('1\t0\ta.txt\x002\t2\t\0old-only')).toEqual([
      { path: 'a.txt', additions: 1, deletions: 0, binary: false },
    ]);
  });
});

describe('parseRawNumstatZ: `git diff --raw --numstat -z -M`, both answers from one run', () => {
  // Recorded the same way: the raw records come first, then the numstat ones.
  const RAW =
    ':000000 100644 0000000 ce01362 A\0added file.txt\0' +
    ':100644 000000 286c5f5 0000000 D\0gone.txt\0' +
    ':100644 100644 4cb29ea 6addb9b M\0keep.txt\0' +
    ':100644 100644 6772730 0000000 M\0logo.bin\0' +
    ':100644 100644 7e9fc54 554c21a R081\0old name.txt\0new name.txt\0' +
    ':100644 100644 422c2b7 0000000 M\0src/app.ts\0';

  test('reads the same statuses and counts as the two separate commands', () => {
    const both = parseRawNumstatZ(RAW + NUMSTAT);
    expect(both.statuses).toEqual(parseNameStatusZ(NAME_STATUS));
    expect(both.stats).toEqual(parseNumstatZ(NUMSTAT));
  });

  test('a name that looks like a record is still a name, because names sit in known places', () => {
    const out =
      ':100644 100644 1111111 2222222 M\0:100644 100644 a b M\0' +
      ':100644 100644 3333333 4444444 R100\x001\t2\tfrom\x003\t4\tto\0' +
      '5\t6\t:100644 100644 a b M\x000\t0\t\x001\t2\tfrom\x003\t4\tto\0';
    expect(parseRawNumstatZ(out)).toEqual({
      statuses: [
        { status: 'modified', path: ':100644 100644 a b M' },
        { status: 'renamed', path: '3\t4\tto', oldPath: '1\t2\tfrom' },
      ],
      stats: [
        { path: ':100644 100644 a b M', additions: 5, deletions: 6, binary: false },
        { path: '3\t4\tto', oldPath: '1\t2\tfrom', additions: 0, deletions: 0, binary: false },
      ],
    });
  });

  test('full-length and sha256 object names, and nothing at all', () => {
    const long = `:100644 100644 ${'a'.repeat(64)} ${'0'.repeat(64)} M\0x.txt\x001\t1\tx.txt\0`;
    expect(parseRawNumstatZ(long)).toEqual({
      statuses: [{ status: 'modified', path: 'x.txt' }],
      stats: [{ path: 'x.txt', additions: 1, deletions: 1, binary: false }],
    });
    expect(parseRawNumstatZ('')).toEqual({ statuses: [], stats: [] });
  });

  test('a cut-off record is dropped, not misread', () => {
    expect(parseRawNumstatZ(':100644 100644 1111111 2222222 M\0a.txt\0:100644 100644 3333333 4444444 R090\0only-old')).toEqual({
      statuses: [{ status: 'modified', path: 'a.txt' }],
      stats: [],
    });
  });
});

describe('parseLsFilesZ: `git ls-files --others --exclude-standard -z`', () => {
  test('odd names survive as they are', () => {
    expect(parseLsFilesZ(LS_FILES)).toEqual(['.gitignore', 'notes/todo.txt', 'untracked note.md', 'we\tird "q" ü.txt']);
    expect(parseLsFilesZ('')).toEqual([]);
  });
});

describe('mergeChanges: one list from the three git answers', () => {
  const files = mergeChanges(parseNameStatusZ(NAME_STATUS), parseNumstatZ(NUMSTAT));

  test('each file has its status and its counts, sorted by path', () => {
    expect(files).toEqual([
      { path: 'added file.txt', status: 'added', additions: 1, deletions: 0, binary: false, counted: true },
      { path: 'gone.txt', status: 'deleted', additions: 0, deletions: 1, binary: false, counted: true },
      { path: 'keep.txt', status: 'modified', additions: 2, deletions: 1, binary: false, counted: true },
      { path: 'logo.bin', status: 'modified', additions: 0, deletions: 0, binary: true, counted: false },
      {
        path: 'new name.txt',
        oldPath: 'old name.txt',
        status: 'renamed',
        additions: 1,
        deletions: 0,
        binary: false,
        counted: true,
      },
      { path: 'src/app.ts', status: 'modified', additions: 1, deletions: 0, binary: false, counted: true },
    ]);
  });

  test('a file git gave no counts for is listed as not counted, never dropped', () => {
    expect(mergeChanges(parseNameStatusZ('M\0a.txt\0'), [])).toEqual([
      { path: 'a.txt', status: 'modified', additions: 0, deletions: 0, binary: false, counted: false },
    ]);
  });

  test('a path listed twice is one file', () => {
    expect(mergeChanges(parseNameStatusZ('U\0a.txt\0M\0a.txt\0'), parseNumstatZ('1\t1\ta.txt\0'))).toHaveLength(1);
  });
});

describe('pickBaseRef: the remote default branch, from `git for-each-ref refs/remotes`', () => {
  const refs = (...lines: [string, string?][]) => lines.map(([name, sym]) => `${name}\t${sym ?? ''}\n`).join('');

  test("origin's HEAD says which branch is the default", () => {
    const out = refs(
      ['refs/remotes/origin/HEAD', 'refs/remotes/origin/main'],
      ['refs/remotes/origin/feat/x'],
      ['refs/remotes/origin/main'],
    );
    expect(pickBaseRef(out)).toBe('refs/remotes/origin/main');
  });

  test('origin wins over another remote', () => {
    const out = refs(
      ['refs/remotes/fork/HEAD', 'refs/remotes/fork/develop'],
      ['refs/remotes/fork/develop'],
      ['refs/remotes/origin/HEAD', 'refs/remotes/origin/trunk'],
      ['refs/remotes/origin/trunk'],
    );
    expect(pickBaseRef(out)).toBe('refs/remotes/origin/trunk');
  });

  test('without a recorded HEAD, origin/main then origin/master', () => {
    expect(pickBaseRef(refs(['refs/remotes/origin/dev'], ['refs/remotes/origin/main']))).toBe('refs/remotes/origin/main');
    expect(pickBaseRef(refs(['refs/remotes/origin/master'], ['refs/remotes/origin/x']))).toBe('refs/remotes/origin/master');
  });

  test("another remote's HEAD when there is no origin", () => {
    expect(pickBaseRef(refs(['refs/remotes/upstream/HEAD', 'refs/remotes/upstream/main'], ['refs/remotes/upstream/main']))).toBe(
      'refs/remotes/upstream/main',
    );
  });

  test('a HEAD that points at a branch that is gone does not count', () => {
    expect(pickBaseRef(refs(['refs/remotes/origin/HEAD', 'refs/remotes/origin/main'], ['refs/remotes/origin/dev']))).toBeNull();
  });

  test('no remote, no base', () => {
    expect(pickBaseRef('')).toBeNull();
    expect(pickBaseRef(refs(['refs/remotes/origin/feature-only']))).toBeNull();
  });
});

describe('parseWorktreeList: `git worktree list --porcelain`', () => {
  const SHA = '6715225966d9d18fd68ada1fd63daac49a8e024d';
  const PLAIN =
    `worktree /repo/work\nHEAD ${SHA}\nbranch refs/heads/feat/x\n\n` +
    `worktree /repo/wt three\nHEAD ${SHA}\ndetached\n\n` +
    `worktree /repo/wt-two\nHEAD ${SHA}\nbranch refs/heads/feat/two\n\n`;
  const expected = [
    { path: '/repo/work', head: SHA, branch: 'feat/x', bare: false, prunable: false },
    { path: '/repo/wt three', head: SHA, branch: null, bare: false, prunable: false },
    { path: '/repo/wt-two', head: SHA, branch: 'feat/two', bare: false, prunable: false },
  ];

  test('one entry per worktree: path, commit and branch (none when detached)', () => {
    expect(parseWorktreeList(PLAIN)).toEqual(expected);
  });

  test('the -z form reads the same', () => {
    const z = PLAIN.replace(/\n/g, '\0');
    expect(parseWorktreeList(z)).toEqual(expected);
  });

  test('bare and prunable entries are marked', () => {
    const out = `worktree /repo/bare.git\nbare\n\nworktree /repo/gone\nHEAD ${SHA}\nbranch refs/heads/old\nprunable gitdir file points to non-existent location\n\n`;
    expect(parseWorktreeList(out)).toEqual([
      { path: '/repo/bare.git', head: null, branch: null, bare: true, prunable: false },
      { path: '/repo/gone', head: SHA, branch: 'old', bare: false, prunable: true },
    ]);
  });

  test('empty output is no worktrees', () => {
    expect(parseWorktreeList('')).toEqual([]);
  });
});
