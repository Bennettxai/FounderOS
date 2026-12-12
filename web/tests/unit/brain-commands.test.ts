import { describe, expect, it } from 'vitest';
import { RECENT_MAX, listCommands, pushRecent, readRecent, recentKey, registerCommand, writeRecent, type RecentItem } from '../../src/lib/commands';

/** M07-U09: Cmd K's module actions and the per-user recent list. */
function memoryStorage(seed: Record<string, string> = {}) {
  const m = new Map(Object.entries(seed));
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), map: m };
}

const item = (id: string): RecentItem => ({ id, label: id, kind: 'route', href: `/${id}` });

describe('the recent list', () => {
  it('keeps the newest first, no duplicates, at most 8', () => {
    let list: RecentItem[] = [];
    for (const id of ['a', 'b', 'c', 'a']) list = pushRecent(list, item(id));
    expect(list.map((x) => x.id)).toEqual(['a', 'c', 'b']);
    for (let i = 0; i < 20; i++) list = pushRecent(list, item(`x${i}`));
    expect(list).toHaveLength(RECENT_MAX);
    expect(list[0].id).toBe('x19');
  });
  it('is stored per user and survives bad storage', () => {
    const s = memoryStorage();
    writeRecent('u1', [item('a')], s);
    expect(s.map.has(recentKey('u1'))).toBe(true);
    expect(readRecent('u1', s).map((x) => x.id)).toEqual(['a']);
    expect(readRecent('u2', s)).toEqual([]);
    expect(readRecent(null, s)).toEqual([]);
    expect(readRecent('u1', memoryStorage({ [recentKey('u1')]: '{not json' }))).toEqual([]);
    expect(readRecent('u1', memoryStorage({ [recentKey('u1')]: JSON.stringify([{ id: 1 }, item('ok')]) })).map((x) => x.id)).toEqual(['ok']);
    const broken = { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); } };
    expect(readRecent('u1', broken)).toEqual([]);
    expect(() => writeRecent('u1', [item('a')], broken)).not.toThrow();
  });
});

describe('registerCommand', () => {
  it('adds, replaces by id and unregisters', () => {
    const before = listCommands().length;
    const off = registerCommand({ id: 'test.one', label: 'One', run: () => {} });
    expect(listCommands()).toHaveLength(before + 1);
    const off2 = registerCommand({ id: 'test.one', label: 'One again', run: () => {} });
    expect(listCommands().filter((c) => c.id === 'test.one').map((c) => c.label)).toEqual(['One again']);
    off();
    expect(listCommands().some((c) => c.id === 'test.one')).toBe(true);
    off2();
    expect(listCommands().some((c) => c.id === 'test.one')).toBe(false);
  });
});
