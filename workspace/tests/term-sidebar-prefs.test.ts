import { describe, expect, test } from 'vitest';
import {
  createSidebarPrefs,
  DEFAULT_SIDEBAR_PREFS,
  parseSidebarPrefs,
  SIDEBAR_PREFS_KEY,
  SIDEBAR_WIDTH,
  toggled,
  type SidebarPrefs,
} from '../src/renderer/terminal/sidebar-prefs';

/** A localStorage that can be told to fail. */
function fakeStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  let broken = false;
  const fail = () => {
    throw new Error('storage is not available');
  };
  return {
    storage: {
      getItem: (key: string) => (broken ? fail() : (data.get(key) ?? null)),
      setItem: (key: string, value: string) => {
        if (broken) fail();
        data.set(key, value);
      },
    },
    data,
    break: () => (broken = true),
  };
}

const saved = (prefs: Partial<SidebarPrefs>) => ({ [SIDEBAR_PREFS_KEY]: JSON.stringify(prefs) });

describe('parseSidebarPrefs: what was remembered, read without trusting it', () => {
  test('nothing saved: the defaults', () => {
    expect(parseSidebarPrefs(null)).toEqual(DEFAULT_SIDEBAR_PREFS);
    expect(DEFAULT_SIDEBAR_PREFS).toEqual({ selected: null, collapsed: [], width: null });
  });

  test('a full record comes back as it was', () => {
    const prefs: SidebarPrefs = { selected: 'ws-1', collapsed: ['p1', 'name:Beta'], width: 22.5 };
    expect(parseSidebarPrefs(JSON.stringify(prefs))).toEqual(prefs);
  });

  test('not JSON, or not an object: the defaults', () => {
    for (const raw of ['', '{', 'null', '42', '"x"', '[]']) expect(parseSidebarPrefs(raw)).toEqual(DEFAULT_SIDEBAR_PREFS);
  });

  test('each field is checked on its own; a bad one falls back, the good ones stay', () => {
    expect(parseSidebarPrefs(JSON.stringify({ selected: 7, collapsed: 'p1', width: 'wide' }))).toEqual(DEFAULT_SIDEBAR_PREFS);
    expect(parseSidebarPrefs(JSON.stringify({ selected: 'ws-1', collapsed: null, width: 20 }))).toEqual({
      selected: 'ws-1',
      collapsed: [],
      width: 20,
    });
  });

  // Whether the sidebar shows is the app's to remember now (shell/nav.ts): an old record's flag is dropped.
  test('a field it no longer keeps is left behind', () => {
    expect(parseSidebarPrefs(JSON.stringify({ selected: 'ws-1', hidden: true }))).toEqual({ selected: 'ws-1', collapsed: [], width: null });
  });

  test('a selected id that could not be a workspace id is dropped', () => {
    expect(parseSidebarPrefs(JSON.stringify({ selected: '' })).selected).toBeNull();
    expect(parseSidebarPrefs(JSON.stringify({ selected: '../etc' })).selected).toBeNull();
    expect(parseSidebarPrefs(JSON.stringify({ selected: 'x'.repeat(200) })).selected).toBeNull();
    expect(parseSidebarPrefs(JSON.stringify({ selected: 'worktree-0123abcd' })).selected).toBe('worktree-0123abcd');
  });

  test('collapsed keeps only strings, once each', () => {
    expect(parseSidebarPrefs(JSON.stringify({ collapsed: ['p1', 3, null, 'p1', '', 'p2'] })).collapsed).toEqual(['p1', 'p2']);
  });

  test('a width outside what the sidebar allows is pulled back in; nonsense is dropped', () => {
    expect(parseSidebarPrefs(JSON.stringify({ width: 2 })).width).toBe(SIDEBAR_WIDTH.min);
    expect(parseSidebarPrefs(JSON.stringify({ width: 90 })).width).toBe(SIDEBAR_WIDTH.max);
    expect(parseSidebarPrefs(JSON.stringify({ width: null })).width).toBeNull();
    expect(parseSidebarPrefs('{"width":1e999}').width).toBeNull();
  });
});

describe('toggled: folding a project shut and open again', () => {
  test('adds an id that is not there, removes one that is', () => {
    expect(toggled([], 'p1')).toEqual(['p1']);
    expect(toggled(['p1', 'p2'], 'p1')).toEqual(['p2']);
    expect(toggled(['p2'], 'p1')).toEqual(['p2', 'p1']);
  });

  test('never changes the list it was given', () => {
    const before = ['p1'];
    toggled(before, 'p1');
    expect(before).toEqual(['p1']);
  });
});

describe('createSidebarPrefs: remembered between launches, in localStorage', () => {
  test('reads what the last launch saved', () => {
    const { storage } = fakeStorage(saved({ selected: 'ws-1', collapsed: ['p1'], width: 25 }));
    expect(createSidebarPrefs(() => storage).get()).toEqual({ selected: 'ws-1', collapsed: ['p1'], width: 25 });
  });

  test('a change is saved at once, merged into the rest', () => {
    const { storage, data } = fakeStorage(saved({ selected: 'ws-1', width: 25 }));
    const prefs = createSidebarPrefs(() => storage);
    expect(prefs.set({ collapsed: ['p1'] })).toEqual({ selected: 'ws-1', collapsed: ['p1'], width: 25 });
    expect(prefs.set({ selected: 'ws-2' }).selected).toBe('ws-2');
    expect(JSON.parse(data.get(SIDEBAR_PREFS_KEY)!)).toEqual({ selected: 'ws-2', collapsed: ['p1'], width: 25 });
    // A second launch finds it.
    expect(createSidebarPrefs(() => storage).get().selected).toBe('ws-2');
  });

  test('a change that changes nothing hands back the same record and writes nothing', () => {
    const { storage, data } = fakeStorage();
    const prefs = createSidebarPrefs(() => storage);
    const before = prefs.set({ width: 20 });
    data.delete(SIDEBAR_PREFS_KEY);
    expect(prefs.set({ width: 20, collapsed: [] })).toBe(before);
    expect(data.has(SIDEBAR_PREFS_KEY)).toBe(false);
  });

  test('what goes in is held to the same rules as what is read back', () => {
    const { storage } = fakeStorage();
    const prefs = createSidebarPrefs(() => storage);
    expect(prefs.set({ width: 500, collapsed: ['p1', 'p1'] })).toMatchObject({ width: SIDEBAR_WIDTH.max, collapsed: ['p1'] });
  });

  test('no storage at all: the defaults, and changes are still remembered while the app runs', () => {
    for (const none of [() => null, () => undefined]) {
      const prefs = createSidebarPrefs(none);
      expect(prefs.get()).toEqual(DEFAULT_SIDEBAR_PREFS);
      expect(prefs.set({ selected: 'ws-1' }).selected).toBe('ws-1');
      expect(prefs.get().selected).toBe('ws-1');
    }
  });

  test('a storage that throws when asked for is the same as none', () => {
    const prefs = createSidebarPrefs(() => {
      throw new Error('SecurityError');
    });
    expect(prefs.get()).toEqual(DEFAULT_SIDEBAR_PREFS);
    expect(prefs.set({ width: 20 }).width).toBe(20);
    expect(prefs.get().width).toBe(20);
  });

  test('a read or a write that throws never reaches the caller', () => {
    const reading = fakeStorage(saved({ selected: 'ws-1' }));
    reading.break();
    expect(createSidebarPrefs(() => reading.storage).get()).toEqual(DEFAULT_SIDEBAR_PREFS);

    const writing = fakeStorage(saved({ selected: 'ws-1' }));
    const prefs = createSidebarPrefs(() => writing.storage);
    expect(prefs.get().selected).toBe('ws-1');
    writing.break();
    expect(prefs.set({ selected: 'ws-2' }).selected).toBe('ws-2');
    expect(prefs.get().selected).toBe('ws-2');
  });

  test('garbage in storage is read as the defaults and overwritten by the next change', () => {
    const { storage, data } = fakeStorage({ [SIDEBAR_PREFS_KEY]: '{not json' });
    const prefs = createSidebarPrefs(() => storage);
    expect(prefs.get()).toEqual(DEFAULT_SIDEBAR_PREFS);
    prefs.set({ width: 20 });
    expect(JSON.parse(data.get(SIDEBAR_PREFS_KEY)!)).toEqual({ ...DEFAULT_SIDEBAR_PREFS, width: 20 });
  });
});
