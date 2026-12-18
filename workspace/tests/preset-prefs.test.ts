import { describe, expect, test } from 'vitest';
import { createPresetPrefs, DEFAULT_PRESETS, movePreset, parsePresetPrefs } from '../src/renderer/terminal/preset-prefs';
import { PRESET_IDS } from '../src/shared/presets';

describe('personalizing the Terminal preset bar', () => {
  test('moving a command preserves the others and stops at each end', () => {
    const order = movePreset(PRESET_IDS, 'codex', 0);
    expect(order).toEqual(['codex', 'shell', 'claude']);
    expect(movePreset(order, 'codex', 2)).toEqual(PRESET_IDS);
    expect(movePreset(order, 'codex', -1)).toBe(order);
    expect(movePreset(order, 'claude', 3)).toBe(order);
    expect(order).toEqual(['codex', 'shell', 'claude']);
  });

  test('stored data can reorder the known commands but never replace, duplicate or insert them', () => {
    expect(parsePresetPrefs(JSON.stringify({
      order: ['codex', 'other', 'codex', 1], hidden: ['claude', 'claude', 'unknown'], target: 'other',
      shown: 'false', iconsOnly: true, command: 'untrusted',
    }))).toEqual({
      order: ['codex', 'shell', 'claude'], hidden: ['claude'], target: 'tab', shown: true, iconsOnly: true,
    });
    for (const value of [null, '{', 'null', '1', '[]', '{"order":{},"hidden":"shell"}']) {
      expect(parsePresetPrefs(value)).toEqual(DEFAULT_PRESETS);
    }
  });

  test('visibility, order, click target and compact mode round trip until reset', () => {
    const values = new Map<string, string>();
    const storage = { getItem: (k: string) => values.get(k) ?? null, setItem: (k: string, v: string) => values.set(k, v) };
    const prefs = createPresetPrefs(storage);
    expect(prefs.getState()).toEqual({ shown: true, hidden: [], order: PRESET_IDS, iconsOnly: false, target: 'tab' });
    prefs.setState({ shown: false, hidden: ['shell'], order: ['claude', 'codex', 'shell'], iconsOnly: true, target: 'split' });
    const next = createPresetPrefs(storage);
    expect(next.getState()).toEqual(prefs.getState());
    next.setState(DEFAULT_PRESETS);
    expect(createPresetPrefs(storage).getState()).toEqual(DEFAULT_PRESETS);
  });

  test('unavailable storage keeps the menu usable within this session', () => {
    const denied = () => { throw new Error('storage unavailable'); };
    const prefs = createPresetPrefs({ getItem: denied, setItem: denied });
    expect(prefs.getState()).toEqual(DEFAULT_PRESETS);
    prefs.setState({ target: 'split' });
    expect(prefs.getState().target).toBe('split');
  });
});
