import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { GitChangesResult, GitScope, GitSummaryResult } from '../src/shared/workspace-data';
import { createChangesHub, createRefreshTimer, type ChangesApi } from '../src/renderer/terminal/panel/changes-hub';

const SUMMARY: GitSummaryResult = { ok: true, isRepo: true, branch: 'main', detached: false, head: 'abc', baseBranch: null, mergeBase: null };
const list = (scope: GitScope, n: number): GitChangesResult => ({
  ok: true,
  isRepo: true,
  scope,
  baseBranch: null,
  comparedWith: 'abc',
  files: [],
  totals: { files: n, additions: 0, deletions: 0, uncounted: 0 },
  truncated: false,
});

type Deferred<T> = { promise: Promise<T>; resolve(value: T): void; reject(err: unknown): void };
function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** An api whose answers the test hands out one request at a time. */
function fakeApi() {
  const calls: Array<{ root: string; scope: GitScope; answer: Deferred<GitChangesResult> }> = [];
  const api: ChangesApi = {
    summary: async () => SUMMARY,
    changes: ({ root, scope }) => {
      const answer = deferred<GitChangesResult>();
      calls.push({ root, scope, answer });
      return answer.promise;
    },
  };
  return { api, calls };
}

const totalFiles = (r: GitChangesResult | null | undefined) => (r && r.ok && r.isRepo ? r.totals.files : null);

describe('createChangesHub: one list of changes per workspace, refreshed without overlap', () => {
  test('a refresh stores the answer and tells its listeners', async () => {
    const { api, calls } = fakeApi();
    const hub = createChangesHub(api, { now: () => 42 });
    const seen: number[] = [];
    hub.subscribe(() => seen.push(1));
    hub.select('/w/one');

    const done = hub.refresh('/w/one', 'all');
    expect(hub.get('/w/one')).toMatchObject({ loading: true, changes: null });
    calls[0]!.answer.resolve(list('all', 3));
    await done;

    const entry = hub.get('/w/one')!;
    expect(entry.loading).toBe(false);
    expect(entry.summary).toEqual(SUMMARY);
    expect(totalFiles(entry.changes)).toBe(3);
    expect(entry.loadedAt).toBe(42);
    expect(entry.error).toBeNull();
    expect(seen.length).toBeGreaterThanOrEqual(2); // loading, then the answer
  });

  test('a second ask while one is in flight does not start a second request', async () => {
    const { api, calls } = fakeApi();
    const hub = createChangesHub(api);
    hub.select('/w/one');
    const first = hub.refresh('/w/one', 'all');
    const second = hub.refresh('/w/one', 'all');
    expect(calls).toHaveLength(1);
    calls[0]!.answer.resolve(list('all', 1));
    await Promise.all([first, second]);
    expect(calls).toHaveLength(1);
  });

  test('asking for another scope while one is in flight waits its turn, then runs once', async () => {
    const { api, calls } = fakeApi();
    const hub = createChangesHub(api);
    hub.select('/w/one');
    const first = hub.refresh('/w/one', 'all');
    const second = hub.refresh('/w/one', 'uncommitted');
    const third = hub.refresh('/w/one', 'uncommitted');
    expect(calls).toHaveLength(1);

    calls[0]!.answer.resolve(list('all', 1));
    await first;
    await vi.waitFor(() => expect(calls).toHaveLength(2));
    expect(calls[1]).toMatchObject({ root: '/w/one', scope: 'uncommitted' });
    calls[1]!.answer.resolve(list('uncommitted', 9));
    await Promise.all([second, third]);

    expect(calls).toHaveLength(2);
    expect(totalFiles(hub.get('/w/one')!.changes)).toBe(9);
  });

  test('a manual refresh during one in flight runs again afterwards and counts as manual', async () => {
    const { api, calls } = fakeApi();
    const hub = createChangesHub(api);
    hub.select('/w/one');
    const first = hub.refresh('/w/one', 'all');
    const manual = hub.refresh('/w/one', 'all', { manual: true });
    calls[0]!.answer.resolve(list('all', 1));
    await first;
    await vi.waitFor(() => expect(calls).toHaveLength(2));
    calls[1]!.answer.resolve(list('all', 2));
    await manual;
    expect(hub.get('/w/one')!.manual).toBe(1);
    expect(totalFiles(hub.get('/w/one')!.changes)).toBe(2);
  });

  test('two workspaces refresh side by side', async () => {
    const { api, calls } = fakeApi();
    const hub = createChangesHub(api);
    hub.select('/w/one');
    void hub.refresh('/w/one', 'all');
    hub.select('/w/two');
    void hub.refresh('/w/two', 'all');
    expect(calls.map((c) => c.root)).toEqual(['/w/one', '/w/two']);
  });

  test('a late answer for a workspace that is no longer selected is dropped', async () => {
    const { api, calls } = fakeApi();
    const hub = createChangesHub(api);
    hub.select('/w/one');
    const slow = hub.refresh('/w/one', 'all');
    hub.select('/w/two');
    calls[0]!.answer.resolve(list('all', 5));
    await slow;

    const entry = hub.get('/w/one')!;
    expect(entry.changes).toBeNull();
    expect(entry.loading).toBe(false);
    expect(entry.loadedAt).toBeNull();
  });

  test('a dropped answer leaves the last accepted one in place', async () => {
    const { api, calls } = fakeApi();
    const hub = createChangesHub(api);
    hub.select('/w/one');
    const first = hub.refresh('/w/one', 'all');
    calls[0]!.answer.resolve(list('all', 1));
    await first;

    const slow = hub.refresh('/w/one', 'all');
    hub.select(null);
    calls[1]!.answer.resolve(list('all', 99));
    await slow;
    expect(totalFiles(hub.get('/w/one')!.changes)).toBe(1);
  });

  test('a request that throws becomes an error and keeps the last list; the next good answer clears it', async () => {
    const { api, calls } = fakeApi();
    const hub = createChangesHub(api);
    hub.select('/w/one');
    const first = hub.refresh('/w/one', 'all');
    calls[0]!.answer.resolve(list('all', 1));
    await first;

    const second = hub.refresh('/w/one', 'all');
    calls[1]!.answer.reject(new Error('channel closed'));
    await second;
    expect(hub.get('/w/one')).toMatchObject({ error: 'channel closed', loading: false });
    expect(totalFiles(hub.get('/w/one')!.changes)).toBe(1);

    const third = hub.refresh('/w/one', 'all');
    calls[2]!.answer.resolve(list('all', 2));
    await third;
    expect(hub.get('/w/one')).toMatchObject({ error: null });
  });

  test('get() keeps the same object until something changes (for useSyncExternalStore)', async () => {
    const { api, calls } = fakeApi();
    const hub = createChangesHub(api);
    expect(hub.get('/w/none')).toBeNull();
    hub.select('/w/one');
    const done = hub.refresh('/w/one', 'all');
    const during = hub.get('/w/one');
    expect(hub.get('/w/one')).toBe(during);
    calls[0]!.answer.resolve(list('all', 1));
    await done;
    expect(hub.get('/w/one')).not.toBe(during);
  });

  test('an unsubscribed listener hears nothing more', async () => {
    const { api, calls } = fakeApi();
    const hub = createChangesHub(api);
    let heard = 0;
    const off = hub.subscribe(() => heard++);
    off();
    hub.select('/w/one');
    const done = hub.refresh('/w/one', 'all');
    calls[0]!.answer.resolve(list('all', 1));
    await done;
    expect(heard).toBe(0);
  });
});

describe('createRefreshTimer: every 10 s, only while the panel is open and the window is focused', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  test('ticks run only while allowed', () => {
    let allowed = true;
    const run = vi.fn();
    const timer = createRefreshTimer({ everyMs: 10_000, canRun: () => allowed, run });
    timer.start();
    vi.advanceTimersByTime(9_999);
    expect(run).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(run).toHaveBeenCalledTimes(1);

    allowed = false; // the window lost focus
    vi.advanceTimersByTime(30_000);
    expect(run).toHaveBeenCalledTimes(1);

    allowed = true;
    vi.advanceTimersByTime(10_000);
    expect(run).toHaveBeenCalledTimes(2);
  });

  test('stop ends it; start twice is one timer', () => {
    const run = vi.fn();
    const timer = createRefreshTimer({ everyMs: 10_000, canRun: () => true, run });
    timer.start();
    timer.start();
    vi.advanceTimersByTime(10_000);
    expect(run).toHaveBeenCalledTimes(1);
    timer.stop();
    vi.advanceTimersByTime(60_000);
    expect(run).toHaveBeenCalledTimes(1);
    expect(timer.running()).toBe(false);
  });
});
