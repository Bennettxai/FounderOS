import { createStore } from 'zustand/vanilla';
import { PRESET_IDS, type PresetId } from '../../shared/presets';
import { browserStorage, type PrefsStorage } from './panel/panel-prefs';

type PresetPrefs = {
  order: readonly PresetId[];
  hidden: readonly PresetId[];
  shown: boolean;
  iconsOnly: boolean;
  target: 'tab' | 'split';
};

const KEY = 'founderos:terminal:presets';
export const DEFAULT_PRESETS: PresetPrefs = { order: PRESET_IDS, hidden: [], shown: true, iconsOnly: false, target: 'tab' };

export function movePreset(order: readonly PresetId[], id: PresetId, to: number): readonly PresetId[] {
  const from = order.indexOf(id);
  if (from < 0 || from === to || to < 0 || to >= order.length) return order;
  const next = [...order];
  next.splice(from, 1);
  next.splice(to, 0, id);
  return next;
}

export function parsePresetPrefs(raw: string | null): PresetPrefs {
  if (!raw) return DEFAULT_PRESETS;
  const ids = (list: unknown): PresetId[] =>
    Array.isArray(list) ? list.filter(id => PRESET_IDS.includes(id)) : [];
  try {
    const saved = JSON.parse(raw);
    return {
      order: [...new Set([...ids(saved.order), ...PRESET_IDS])],
      hidden: [...new Set(ids(saved.hidden))],
      shown: saved.shown !== false,
      iconsOnly: saved.iconsOnly === true,
      target: saved.target === 'split' ? 'split' : 'tab',
    };
  } catch {
    return DEFAULT_PRESETS;
  }
}

export function createPresetPrefs(storage: PrefsStorage | null) {
  const store = createStore<PresetPrefs>(() => {
    try { return parsePresetPrefs(storage?.getItem(KEY) ?? null); }
    catch { return DEFAULT_PRESETS; }
  });
  store.subscribe(prefs => {
    try { storage?.setItem(KEY, JSON.stringify(prefs)); }
    catch { /* The choice still applies to every open workspace. */ }
  });
  return store;
}

export const presetPrefs = createPresetPrefs(browserStorage());
