import { describe, expect, test } from 'vitest';
import type { Workspace as ListedWorkspace, WorkspacesResult } from '../src/shared/workspace-data';
import { AUTO_REREAD_MS, createWorkspaceList, FOCUS_REREAD_MS, shouldRead } from '../src/renderer/terminal/workspace-list';
import { listWorkspaces } from '../src/renderer/terminal/workspaces';

const HOME = '/Users/b';
const REPO = '/Users/b/bos';

type Listed = Extract<WorkspacesResult, { ok: true }>;

const row = (id: string, over: Partial<ListedWorkspace> = {}): ListedWorkspace => ({
  id,
  name: id,
  projectId: 'p1',
  projectName: 'Alpha',
  branch: 'main',
  path: `/work/${id}`,
  type: 'worktree',
  exists: true,
  lastActivityAt: null,
  ...over,
});

const answer = (ids: string[], over: Partial<Listed> = {}): Listed => ({
  ok: true,
  source: 'paradev',
  paradevError: null,
  worktreeError: null,
  builtins: [
    row('home', { name: 'Home', projectId: null, projectName: 'Built in', branch: null, path: HOME, type: 'builtin' }),
    row('repo', { name: 'FounderOS', projectId: null, projectName: 'Built in', branch: null, path: REPO, type: 'builtin' }),
  ],
  projects: ids.length ? [{ id: 'p1', name: 'Alpha', workspaces: ids.map((id) => row(id)) }] : [],
  fetchedAt: '2026-01-01T00:00:00.000Z',
  ms: 5,
  ...over,
});

/** A list call the test answers by hand, one call at a time. */
function fakeList() {
  const calls: Array<{ resolve(r: WorkspacesResult): void; reject(err: unknown): void }> = [];
  const list = () => new Promise<WorkspacesResult>((resolve, reject) => calls.push({ resolve, reject }));
  return { list, calls };
}

function setup() {
  const fake = fakeList();
  let now = 1_000_000;
  const store = createWorkspaceList({ list: fake.list, initial: listWorkspaces({ home: HOME, repoPath: REPO }), now: () => now });
  const seen: string[] = [];
  store.subscribe(() => seen.push(`${store.getState().status}${store.getState().reading ? '+reading' : ''}`));
  return { store, calls: fake.calls, seen, tick: (ms: number) => (now += ms), at: () => now };
}

describe('shouldRead: when the list is read again', () => {
  const idle = { reading: false, lastStartedAt: 100_000 };

  test('never while a read is under way: the caller waits for that one', () => {
    for (const reason of ['manual', 'focus', 'timer'] as const) {
      expect(shouldRead(reason, { reading: true, lastStartedAt: 0, now: 10_000_000 })).toBe(false);
    }
  });

  test('the first read always goes', () => {
    for (const reason of ['manual', 'focus', 'timer'] as const) {
      expect(shouldRead(reason, { reading: false, lastStartedAt: null, now: 0 })).toBe(true);
    }
  });

  test('the refresh button always reads', () => {
    expect(shouldRead('manual', { ...idle, now: 100_001 })).toBe(true);
  });

  test('on its own, no more often than every 30 seconds', () => {
    expect(AUTO_REREAD_MS).toBe(30_000);
    expect(shouldRead('timer', { ...idle, now: 100_000 + AUTO_REREAD_MS - 1 })).toBe(false);
    expect(shouldRead('timer', { ...idle, now: 100_000 + AUTO_REREAD_MS })).toBe(true);
  });

  test('the window coming back reads, but not twice in a flurry of focus changes', () => {
    expect(shouldRead('focus', { ...idle, now: 100_000 + FOCUS_REREAD_MS - 1 })).toBe(false);
    expect(shouldRead('focus', { ...idle, now: 100_000 + FOCUS_REREAD_MS })).toBe(true);
    expect(FOCUS_REREAD_MS).toBeLessThan(AUTO_REREAD_MS);
  });
});

describe('createWorkspaceList: the list behind the sidebar', () => {
  test('before the first answer: the built-ins from the config, loading', () => {
    const { store } = setup();
    expect(store.getState()).toMatchObject({ status: 'loading', reading: false, source: null, error: null, readAt: null });
    expect(store.getState().workspaces.map((w) => w.id)).toEqual(['home', 'repo']);
  });

  test("a read puts Paradev's workspaces after the built-ins and says who answered", async () => {
    const { store, calls, seen, at } = setup();
    const done = store.read('manual');
    expect(store.getState()).toMatchObject({ status: 'loading', reading: true });
    calls[0]!.resolve(answer(['a1', 'a2']));
    await done;
    expect(store.getState()).toMatchObject({ status: 'ready', reading: false, source: 'paradev', paradevError: null, worktreeError: null, error: null, readAt: at() });
    expect(store.getState().workspaces.map((w) => w.id)).toEqual(['home', 'repo', 'a1', 'a2']);
    expect(seen).toEqual(['loading+reading', 'ready']);
  });

  test('the fallback and its reason come through', async () => {
    const { store, calls } = setup();
    const done = store.read('manual');
    calls[0]!.resolve(answer(['w1'], { source: 'git-worktree', paradevError: 'The Paradev CLI was not found.' }));
    await done;
    expect(store.getState()).toMatchObject({ status: 'ready', source: 'git-worktree', paradevError: 'The Paradev CLI was not found.' });
    expect(store.getState().workspaces.at(-1)).toMatchObject({ id: 'w1', listedBy: 'git-worktree' });
  });

  test('nobody answered: still ready, with both reasons and just the built-ins', async () => {
    const { store, calls } = setup();
    const done = store.read('manual');
    calls[0]!.resolve(answer([], { source: 'none', paradevError: 'no paradev', worktreeError: 'no repo' }));
    await done;
    expect(store.getState()).toMatchObject({ status: 'ready', source: 'none', paradevError: 'no paradev', worktreeError: 'no repo' });
    expect(store.getState().workspaces.map((w) => w.id)).toEqual(['home', 'repo']);
  });

  test('a first read that fails keeps the built-ins and says why', async () => {
    const { store, calls } = setup();
    const done = store.read('manual');
    calls[0]!.resolve({ ok: false, error: 'the list broke' });
    await done;
    expect(store.getState()).toMatchObject({ status: 'failed', reading: false, error: 'the list broke', source: null, readAt: null });
    expect(store.getState().workspaces.map((w) => w.id)).toEqual(['home', 'repo']);
  });

  test('a call that throws is a failure too, never an unhandled rejection', async () => {
    const { store, calls } = setup();
    const done = store.read('manual');
    calls[0]!.reject(new Error('ipc gone'));
    await done;
    expect(store.getState()).toMatchObject({ status: 'failed', error: 'ipc gone' });
  });

  test('a later read that fails keeps the list it had, and the failure shows', async () => {
    const { store, calls, tick } = setup();
    let done = store.read('manual');
    calls[0]!.resolve(answer(['a1']));
    await done;
    const before = store.getState();
    tick(5_000);
    done = store.read('manual');
    calls[1]!.resolve({ ok: false, error: 'timed out' });
    await done;
    expect(store.getState()).toMatchObject({ status: 'ready', source: 'paradev', error: 'timed out', readAt: before.readAt });
    expect(store.getState().workspaces).toBe(before.workspaces);
  });

  test('and the next good read clears the failure', async () => {
    const { store, calls } = setup();
    let done = store.read('manual');
    calls[0]!.resolve({ ok: false, error: 'nope' });
    await done;
    done = store.read('manual');
    calls[1]!.resolve(answer(['a1']));
    await done;
    expect(store.getState()).toMatchObject({ status: 'ready', error: null });
  });

  test('a re-read that finds nothing new hands back the same rows', async () => {
    const { store, calls } = setup();
    let done = store.read('manual');
    calls[0]!.resolve(answer(['a1', 'a2']));
    await done;
    const rows = store.getState().workspaces;
    done = store.read('manual');
    calls[1]!.resolve(answer(['a1', 'a2']));
    await done;
    expect(store.getState().workspaces).toBe(rows);
  });

  test('asking while a read is under way starts no second one, and waits for the first', async () => {
    const { store, calls } = setup();
    const first = store.read('manual');
    const second = store.read('manual');
    const third = store.read('focus');
    expect(calls).toHaveLength(1);
    calls[0]!.resolve(answer(['a1']));
    await Promise.all([first, second, third]);
    expect(store.getState().workspaces.map((w) => w.id)).toEqual(['home', 'repo', 'a1']);
    expect(calls).toHaveLength(1);
  });

  test('the timer and the window focus are held to their intervals; the button is not', async () => {
    const { store, calls, tick } = setup();
    const done = store.read('manual');
    calls[0]!.resolve(answer(['a1']));
    await done;

    tick(1_000);
    await store.read('timer');
    await store.read('focus');
    expect(calls).toHaveLength(1);

    tick(FOCUS_REREAD_MS);
    const focus = store.read('focus');
    expect(calls).toHaveLength(2);
    calls[1]!.resolve(answer(['a1']));
    await focus;

    tick(AUTO_REREAD_MS - 1);
    await store.read('timer');
    expect(calls).toHaveLength(2);
    tick(1);
    const timer = store.read('timer');
    expect(calls).toHaveLength(3);
    calls[2]!.resolve(answer(['a1']));
    await timer;

    const button = store.read('manual');
    expect(calls).toHaveLength(4);
    calls[3]!.resolve(answer(['a1']));
    await button;
  });

  test('a workspace with terminals open here survives the list dropping it', async () => {
    const { store, calls } = setup();
    store.setKeep((id) => id === 'a1');
    let done = store.read('manual');
    calls[0]!.resolve(answer(['a1', 'a2']));
    await done;
    done = store.read('manual');
    calls[1]!.resolve(answer([]));
    await done;
    expect(store.getState().workspaces.map((w) => [w.id, w.unlisted ?? false])).toEqual([
      ['home', false],
      ['repo', false],
      ['a1', true],
    ]);
  });

  test('unsubscribing stops the news', async () => {
    const fake = fakeList();
    const store = createWorkspaceList({ list: fake.list, initial: [] });
    let heard = 0;
    const off = store.subscribe(() => (heard += 1));
    off();
    const done = store.read('manual');
    fake.calls[0]!.resolve(answer([]));
    await done;
    expect(heard).toBe(0);
  });
});
