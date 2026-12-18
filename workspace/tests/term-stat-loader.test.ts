import { describe, expect, test } from 'vitest';
import type { GitChangesResult } from '../src/shared/workspace-data';
import { createStatLoader, statFromChanges, STAT_CONCURRENCY } from '../src/renderer/terminal/stat-loader';

const changes = (additions: number, deletions: number, files = 1): GitChangesResult => ({
  ok: true,
  isRepo: true,
  scope: 'all',
  baseBranch: 'origin/main',
  comparedWith: 'abc',
  files: [],
  totals: { files, additions, deletions, uncounted: 0 },
  truncated: false,
});

const NOT_A_REPO: GitChangesResult = { ok: true, isRepo: false, reason: 'Not a git repository.' };

/** A `git.changes` the test answers by hand. */
function fakeGit() {
  const started: string[] = [];
  const waiting = new Map<string, { resolve(r: GitChangesResult): void; reject(err: unknown): void }>();
  const load = (root: string) => {
    started.push(root);
    return new Promise<GitChangesResult>((resolve, reject) => waiting.set(root, { resolve, reject }));
  };
  const land = async (root: string, result: GitChangesResult = changes(1, 1)) => {
    const call = waiting.get(root);
    if (!call) throw new Error(`no load under way for ${root}`);
    waiting.delete(root);
    call.resolve(result);
    await Promise.resolve();
    await Promise.resolve();
  };
  const fail = async (root: string, err: unknown) => {
    const call = waiting.get(root);
    if (!call) throw new Error(`no load under way for ${root}`);
    waiting.delete(root);
    call.reject(err);
    await Promise.resolve();
    await Promise.resolve();
  };
  return { load, started, land, fail, underWay: () => [...waiting.keys()] };
}

function setup(opts: { maxAgeMs?: number } = {}) {
  const git = fakeGit();
  let now = 0;
  const loader = createStatLoader({ load: git.load, now: () => now, ...opts });
  let heard = 0;
  loader.subscribe(() => (heard += 1));
  return { loader, git, tick: (ms: number) => (now += ms), heard: () => heard };
}

describe('statFromChanges: what a row shows of a workspace\'s changes', () => {
  test('the added and removed lines of a repository with changes', () => {
    expect(statFromChanges(changes(530, 315, 8))).toEqual({ additions: 530, deletions: 315, files: 8 });
  });

  test('only additions, or only deletions, still count', () => {
    expect(statFromChanges(changes(4, 0))).toEqual({ additions: 4, deletions: 0, files: 1 });
    expect(statFromChanges(changes(0, 9))).toEqual({ additions: 0, deletions: 9, files: 1 });
  });

  test('nothing for a folder that is not a repository', () => {
    expect(statFromChanges(NOT_A_REPO)).toBeNull();
  });

  test('nothing for a repository with no changed lines', () => {
    expect(statFromChanges(changes(0, 0, 0))).toBeNull();
    // Files changed but no lines counted (binary, or too big): no numbers to show.
    expect(statFromChanges(changes(0, 0, 3))).toBeNull();
  });

  test('nothing when git failed', () => {
    expect(statFromChanges({ ok: false, error: 'git did not answer' })).toBeNull();
  });
});

describe('createStatLoader: diff stats for the rows on show, gently', () => {
  test('at most three requests at a time; the rest wait their turn, in the order asked', async () => {
    const { loader, git } = setup();
    expect(STAT_CONCURRENCY).toBe(3);
    loader.want(['/a', '/b', '/c', '/d', '/e']);
    expect(git.started).toEqual(['/a', '/b', '/c']);
    await git.land('/b');
    expect(git.started).toEqual(['/a', '/b', '/c', '/d']);
    await git.land('/a');
    await git.land('/c');
    expect(git.started).toEqual(['/a', '/b', '/c', '/d', '/e']);
    expect(git.underWay()).toEqual(['/d', '/e']);
  });

  test('a stat is there once its load lands, and subscribers hear of it', async () => {
    const { loader, git, heard } = setup();
    loader.want(['/a']);
    expect(loader.get('/a')).toBeNull();
    await git.land('/a', changes(12, 3, 2));
    expect(loader.get('/a')).toEqual({ additions: 12, deletions: 3, files: 2 });
    expect(heard()).toBe(1);
  });

  test('cached: wanting the same rows again asks git nothing', async () => {
    const { loader, git } = setup();
    loader.want(['/a', '/b']);
    await git.land('/a');
    await git.land('/b');
    loader.want(['/a', '/b']);
    loader.want(['/b', '/a']);
    expect(git.started).toEqual(['/a', '/b']);
  });

  test('wanting a row that is already queued or under way does not ask twice', async () => {
    const { loader, git } = setup();
    loader.want(['/a', '/b', '/c', '/d']);
    loader.want(['/a', '/b', '/c', '/d']);
    await git.land('/a');
    await git.land('/b');
    await git.land('/c');
    await git.land('/d');
    expect(git.started).toEqual(['/a', '/b', '/c', '/d']);
  });

  test('a cached stat is asked for again once it is older than its shelf life', async () => {
    const { loader, git, tick } = setup({ maxAgeMs: 1000 });
    loader.want(['/a']);
    await git.land('/a', changes(1, 0));
    tick(999);
    loader.want(['/a']);
    expect(git.started).toEqual(['/a']);
    tick(1);
    loader.want(['/a']);
    expect(git.started).toEqual(['/a', '/a']);
    // The old numbers stay on show while the new ones load.
    expect(loader.get('/a')).toEqual({ additions: 1, deletions: 0, files: 1 });
  });

  test('rows that left the screen before their turn are not loaded', async () => {
    const { loader, git } = setup();
    loader.want(['/a', '/b', '/c', '/d', '/e']);
    loader.want(['/a', '/e']); // a project was collapsed
    await git.land('/a');
    await git.land('/b');
    await git.land('/c');
    expect(git.started).toEqual(['/a', '/b', '/c', '/e']);
  });

  test('refresh loads one row again now, ahead of the queue, cached or not', async () => {
    const { loader, git } = setup();
    loader.want(['/a']);
    await git.land('/a', changes(1, 1));
    loader.want(['/a', '/b', '/c', '/d', '/e']);
    expect(git.started).toEqual(['/a', '/b', '/c', '/d']);
    loader.refresh('/a');
    await git.land('/b');
    expect(git.started).toEqual(['/a', '/b', '/c', '/d', '/a']);
    await git.land('/a', changes(7, 2));
    expect(loader.get('/a')).toEqual({ additions: 7, deletions: 2, files: 1 });
  });

  test('a refreshed row is loaded even when it is not among the rows on show', async () => {
    const { loader, git } = setup();
    loader.refresh('/selected');
    loader.want(['/a']);
    expect(git.started).toEqual(['/selected', '/a']);
  });

  test('refreshing a row whose load is under way starts no second one', async () => {
    const { loader, git } = setup();
    loader.want(['/a']);
    loader.refresh('/a');
    loader.refresh('/a');
    await git.land('/a');
    expect(git.started).toEqual(['/a']);
  });

  test('refreshing a queued row moves it to the front once', async () => {
    const { loader, git } = setup();
    loader.want(['/a', '/b', '/c', '/d', '/e']);
    loader.refresh('/e');
    loader.refresh('/e');
    await git.land('/a');
    await git.land('/b');
    await git.land('/c');
    expect(git.started).toEqual(['/a', '/b', '/c', '/e', '/d']);
  });

  test('a folder that is not a repository shows nothing and is not asked about again', async () => {
    const { loader, git } = setup();
    loader.want(['/plain']);
    await git.land('/plain', NOT_A_REPO);
    expect(loader.get('/plain')).toBeNull();
    loader.want(['/plain']);
    expect(git.started).toEqual(['/plain']);
  });

  test('a load that fails or throws shows nothing, frees its slot and is not retried at once', async () => {
    const { loader, git } = setup();
    loader.want(['/a', '/b', '/c', '/d']);
    await git.land('/a', { ok: false, error: 'That workspace folder is not there any more.' });
    await git.fail('/b', new Error('ipc gone'));
    expect(loader.get('/a')).toBeNull();
    expect(loader.get('/b')).toBeNull();
    expect(git.started).toEqual(['/a', '/b', '/c', '/d']);
    loader.want(['/a', '/b', '/c', '/d']);
    expect(git.started).toEqual(['/a', '/b', '/c', '/d']);
  });

  test('numbers that did not change keep their object and wake nobody', async () => {
    const { loader, git, heard } = setup();
    loader.want(['/a']);
    await git.land('/a', changes(5, 5));
    const first = loader.get('/a');
    loader.refresh('/a');
    await git.land('/a', changes(5, 5));
    expect(loader.get('/a')).toBe(first);
    expect(heard()).toBe(1);
    loader.refresh('/a');
    await git.land('/a', changes(6, 5));
    expect(loader.get('/a')).not.toBe(first);
    expect(heard()).toBe(2);
  });

  test('changes that went away clear the numbers', async () => {
    const { loader, git, heard } = setup();
    loader.want(['/a']);
    await git.land('/a', changes(5, 5));
    loader.refresh('/a');
    await git.land('/a', changes(0, 0, 0));
    expect(loader.get('/a')).toBeNull();
    expect(heard()).toBe(2);
  });

  test('an unsubscribed listener hears nothing more', async () => {
    const git = fakeGit();
    const loader = createStatLoader({ load: git.load });
    let heard = 0;
    const off = loader.subscribe(() => (heard += 1));
    off();
    loader.want(['/a']);
    await git.land('/a');
    expect(heard).toBe(0);
  });
});
