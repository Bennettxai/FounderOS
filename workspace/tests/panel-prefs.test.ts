import { describe, expect, test } from 'vitest';
import { clampPanelWidth, createPanelPrefs, DEFAULT_PANEL_PREFS, parsePanelPrefs, PANEL_PREFS_KEY, type PrefsStorage } from '../src/renderer/terminal/panel/panel-prefs';

function memoryStorage(initial: Record<string, string> = {}): PrefsStorage & { data: Record<string, string> } {
  const data = { ...initial };
  return {
    data,
    getItem: (key) => data[key] ?? null,
    setItem: (key, value) => {
      data[key] = value;
    },
  };
}

const throwingStorage: PrefsStorage = {
  getItem: () => {
    throw new Error('storage is blocked');
  },
  setItem: () => {
    throw new Error('storage is blocked');
  },
};

describe('parsePanelPrefs: what was saved, or the defaults', () => {
  test('nothing saved', () => {
    expect(parsePanelPrefs(null)).toEqual(DEFAULT_PANEL_PREFS);
    expect(DEFAULT_PANEL_PREFS).toEqual({ tab: 'changes', width: null, scope: 'all', layout: 'list', diffStyle: 'unified' });
  });

  test('a saved value', () => {
    const saved = JSON.stringify({ tab: 'files', width: 30, scope: 'uncommitted', layout: 'folders', diffStyle: 'split' });
    expect(parsePanelPrefs(saved)).toEqual({ tab: 'files', width: 30, scope: 'uncommitted', layout: 'folders', diffStyle: 'split' });
  });

  test('junk, or a field with a value we do not know, falls back field by field', () => {
    expect(parsePanelPrefs('{not json')).toEqual(DEFAULT_PANEL_PREFS);
    expect(parsePanelPrefs('"a string"')).toEqual(DEFAULT_PANEL_PREFS);
    expect(parsePanelPrefs(JSON.stringify({ tab: 'review', width: 'wide', scope: 'all', layout: 'tree', diffStyle: 'split' }))).toEqual({
      ...DEFAULT_PANEL_PREFS,
      diffStyle: 'split',
    });
  });

  test('a saved width is kept inside what the panel allows', () => {
    expect(parsePanelPrefs(JSON.stringify({ width: 3 })).width).toBe(16);
    expect(parsePanelPrefs(JSON.stringify({ width: 90 })).width).toBe(45);
    expect(clampPanelWidth(27.5)).toBe(27.5);
    expect(clampPanelWidth(Number.NaN)).toBeNull();
  });
});

describe('createPanelPrefs: remembered across restarts when storage works, in memory when it does not', () => {
  test('reads what was saved and writes every change', () => {
    const storage = memoryStorage({ [PANEL_PREFS_KEY]: JSON.stringify({ tab: 'files' }) });
    const prefs = createPanelPrefs(storage);
    expect(prefs.get().tab).toBe('files');

    prefs.set({ tab: 'changes', width: 28 });
    expect(prefs.get()).toMatchObject({ tab: 'changes', width: 28 });
    expect(JSON.parse(storage.data[PANEL_PREFS_KEY]!)).toMatchObject({ tab: 'changes', width: 28 });
  });

  test('tells its listeners, and only when something changed', () => {
    const prefs = createPanelPrefs(memoryStorage());
    let heard = 0;
    const off = prefs.subscribe(() => heard++);
    prefs.set({ scope: 'uncommitted' });
    prefs.set({ scope: 'uncommitted' });
    expect(heard).toBe(1);
    off();
    prefs.set({ scope: 'all' });
    expect(heard).toBe(1);
  });

  test('get() is the same object until a change', () => {
    const prefs = createPanelPrefs(memoryStorage());
    const before = prefs.get();
    expect(prefs.get()).toBe(before);
    prefs.set({ layout: 'folders' });
    expect(prefs.get()).not.toBe(before);
  });

  test('works with no storage at all', () => {
    const prefs = createPanelPrefs(null);
    prefs.set({ tab: 'files' });
    expect(prefs.get().tab).toBe('files');
  });

  test('works when storage throws on every call', () => {
    const prefs = createPanelPrefs(throwingStorage);
    expect(prefs.get()).toEqual(DEFAULT_PANEL_PREFS);
    prefs.set({ diffStyle: 'split' });
    expect(prefs.get().diffStyle).toBe('split');
  });
});
