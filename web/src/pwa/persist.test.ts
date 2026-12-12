import { QueryClient } from '@tanstack/react-query';
import { persistQueryClientRestore, type PersistedClient } from '@tanstack/react-query-persist-client';
import { describe, expect, it } from 'vitest';
import { memoryStore } from './idb';
import { BUILD_ID, PERSIST_MAX_AGE, persistKey, ruleFor, shape, shouldPersist, storePersister } from './persist';

// W14-20: offline reads. Only marked queries and the phone's listed reads,
// keyed by user and workspace, 24 hours, the build id as the buster, the
// last 50 messages of the 10 most recent threads.

function client() {
  return new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, gcTime: Infinity } } });
}

describe('persist', () => {
  it('stores only marked queries and the listed reads', () => {
    const q = client();
    q.setQueryData(['phone', 'glance'], { ok: 1 });
    q.getQueryCache().find({ queryKey: ['phone', 'glance'] })!.options.meta = { persist: true };
    q.setQueryData(['session'], { user: { id: 'u1' } });
    q.setQueryData(['threads', 'list'], []);
    q.setQueryData(['threads', 't1', 'messages'], [1, 2]);
    q.setQueryData(['threads', 'team'], { id: 't0' });
    q.setQueryData(['settings', 'members'], []);
    const kept = q
      .getQueryCache()
      .getAll()
      .filter((x) => shouldPersist(x))
      .map((x) => JSON.stringify(x.queryKey))
      .sort();
    expect(kept).toEqual(['["phone","glance"]', '["session"]', '["threads","list"]', '["threads","t1","messages"]']);
    expect(ruleFor(['threads', 'team'])).toBeNull();
  });

  it('keys by user and workspace', () => {
    expect(persistKey('u1', 'w1')).toBe('u1:w1');
    expect(persistKey('u1', 'w2')).not.toBe(persistKey('u1', 'w1'));
  });

  it('keeps the last 50 messages of the 10 most recent threads', () => {
    const queries = Array.from({ length: 12 }, (_, i) => ({
      queryKey: ['threads', `t${i}`, 'messages'],
      queryHash: `t${i}`,
      state: { data: Array.from({ length: 80 }, (_, j) => j), dataUpdatedAt: 1000 + i, status: 'success' },
    }));
    const out = shape({ timestamp: 1, buster: 'b', clientState: { mutations: [], queries } } as unknown as PersistedClient);
    const ids = out.clientState.queries.map((q) => q.queryKey[1]).sort();
    expect(ids).toHaveLength(10);
    expect(ids).not.toContain('t0');
    expect(ids).not.toContain('t1');
    for (const q of out.clientState.queries) expect((q.state.data as number[]).length).toBe(50);
    expect((out.clientState.queries[0]!.state.data as number[])[49]).toBe(79);
  });

  it('another workspace is never restored', async () => {
    const store = memoryStore<PersistedClient>();
    const a = client();
    a.setQueryData(['phone', 'glance'], { ws: 'w1' });
    await storePersister(store, 'u1:w1', 0).persistClient({ timestamp: Date.now(), buster: BUILD_ID, clientState: { mutations: [], queries: [{ queryKey: ['phone', 'glance'], queryHash: '["phone","glance"]', state: a.getQueryState(['phone', 'glance'])! }] } } as unknown as PersistedClient);
    const b = client();
    await persistQueryClientRestore({ queryClient: b, persister: storePersister(store, 'u1:w2', 0), maxAge: PERSIST_MAX_AGE, buster: BUILD_ID });
    expect(b.getQueryData(['phone', 'glance'])).toBeUndefined();
    const c = client();
    await persistQueryClientRestore({ queryClient: c, persister: storePersister(store, 'u1:w1', 0), maxAge: PERSIST_MAX_AGE, buster: BUILD_ID });
    expect(c.getQueryData(['phone', 'glance'])).toEqual({ ws: 'w1' });
  });

  it('a new build or a day-old cache is thrown away', async () => {
    const store = memoryStore<PersistedClient>();
    const old = (timestamp: number, buster: string) =>
      storePersister(store, 'u1:w1', 0).persistClient({ timestamp, buster, clientState: { mutations: [], queries: [{ queryKey: ['x'], queryHash: '["x"]', state: { data: 1, dataUpdatedAt: timestamp, status: 'success' } }] } } as unknown as PersistedClient);
    await old(Date.now(), 'an-older-build');
    let q = client();
    await persistQueryClientRestore({ queryClient: q, persister: storePersister(store, 'u1:w1', 0), maxAge: PERSIST_MAX_AGE, buster: BUILD_ID });
    expect(q.getQueryData(['x'])).toBeUndefined();
    expect(await store.get('u1:w1')).toBeUndefined();
    await old(Date.now() - PERSIST_MAX_AGE - 1000, BUILD_ID);
    q = client();
    await persistQueryClientRestore({ queryClient: q, persister: storePersister(store, 'u1:w1', 0), maxAge: PERSIST_MAX_AGE, buster: BUILD_ID });
    expect(q.getQueryData(['x'])).toBeUndefined();
    expect(PERSIST_MAX_AGE).toBe(24 * 60 * 60 * 1000);
  });
});
