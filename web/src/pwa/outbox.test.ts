import { describe, expect, it } from 'vitest';
import { memoryStore } from './idb';
import { Outbox, unsentLine, type OutboxItem, type SendResult } from './outbox';

// W14-21: the idea outbox. Per user and workspace, the key made at capture,
// sent once (a replay of the same key is the server's first answer), 409
// idea_exists clears the item, offline keeps everything.

const item = (key: string, o: Partial<OutboxItem> = {}) => ({ key, user_id: 'u1', workspace_id: 'w1', body: { title: `Idea ${key}` }, captured_at: `2026-11-25T10:00:0${key.length}Z`, ...o });

/** A server that replays by Idempotency-Key, like platform idempotency. */
function server() {
  const created = new Map<string, string>();
  const calls: string[] = [];
  const send = async (it: OutboxItem): Promise<SendResult> => {
    calls.push(it.key);
    if (!created.has(it.key)) created.set(it.key, `idea-${created.size + 1}`);
    return { kind: 'created', id: created.get(it.key)! };
  };
  return { created, calls, send };
}

describe('outbox', () => {
  it('keeps items per user and workspace, oldest first', async () => {
    const o = new Outbox(memoryStore());
    await o.add(item('b', { captured_at: '2026-11-25T10:00:02Z' }));
    await o.add(item('a', { captured_at: '2026-11-25T10:00:01Z' }));
    await o.add(item('c', { workspace_id: 'w2' }));
    await o.add(item('d', { user_id: 'u2' }));
    expect((await o.items('u1', 'w1')).map((i) => i.key)).toEqual(['a', 'b']);
    expect((await o.items('u1', 'w2')).map((i) => i.key)).toEqual(['c']);
    expect(await o.countForUser('u1')).toBe(3);
  });

  it('flush sends each item with its own key and empties the box', async () => {
    const o = new Outbox(memoryStore());
    await o.add(item('k1'));
    await o.add(item('k2'));
    const s = server();
    const r = await o.flush('u1', 'w1', s.send);
    expect(r.sent.map((i) => i.key)).toEqual(['k1', 'k2']);
    expect(s.calls).toEqual(['k1', 'k2']);
    expect(await o.items('u1', 'w1')).toEqual([]);
  });

  it('a double flush makes one idea per item', async () => {
    const store = memoryStore<OutboxItem>();
    const s = server();
    // Two tabs over one store: both flush at once.
    const a = new Outbox(store);
    const b = new Outbox(store);
    await a.add(item('k1'));
    await Promise.all([a.flush('u1', 'w1', s.send), b.flush('u1', 'w1', s.send), a.flush('u1', 'w1', s.send)]);
    expect(s.created.size).toBe(1);
    expect(await a.items('u1', 'w1')).toEqual([]);
  });

  it('offline keeps everything; a refusal keeps the item with its reason', async () => {
    const o = new Outbox(memoryStore());
    await o.add(item('k1'));
    await o.add(item('k2'));
    const r = await o.flush('u1', 'w1', async () => ({ kind: 'offline' }));
    expect(r.kept).toHaveLength(1);
    expect(await o.items('u1', 'w1')).toHaveLength(2);
    await o.flush('u1', 'w1', async () => ({ kind: 'refused', message: 'An idea needs a title.' }));
    const kept = await o.items('u1', 'w1');
    expect(kept.map((i) => [i.tries, i.last_error])).toEqual([
      [1, 'An idea needs a title.'],
      [1, 'An idea needs a title.'],
    ]);
  });

  it('idea_exists clears the item and reports it', async () => {
    const o = new Outbox(memoryStore());
    await o.add(item('k1'));
    const r = await o.flush('u1', 'w1', async () => ({ kind: 'exists', id: 'idea-9' }));
    expect(r.existed).toEqual([{ item: expect.objectContaining({ key: 'k1' }), id: 'idea-9' }]);
    expect(await o.items('u1', 'w1')).toEqual([]);
  });

  it('a thrown send counts as retry, never a loss', async () => {
    const o = new Outbox(memoryStore());
    await o.add(item('k1'));
    await o.flush('u1', 'w1', async () => {
      throw new TypeError('Failed to fetch');
    });
    expect((await o.items('u1', 'w1'))[0]).toMatchObject({ tries: 1, last_error: 'Failed to fetch' });
  });

  it('sign-out clears only that user, and the warning says how many', async () => {
    const o = new Outbox(memoryStore());
    await o.add(item('k1'));
    await o.add(item('k2', { user_id: 'u2' }));
    await o.clearUser('u1');
    expect(await o.countForUser('u1')).toBe(0);
    expect(await o.countForUser('u2')).toBe(1);
    expect(unsentLine(2)).toBe("2 ideas haven't sent yet.");
    expect(unsentLine(1)).toBe("1 idea hasn't sent yet.");
  });
});
