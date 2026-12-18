import { createStore } from 'zustand/vanilla';
import { browserStorage, type PrefsStorage } from '../terminal/panel/panel-prefs';

const key = 'founderos:build:canvas';
const defaults = { dots: true, snap: true, orbit: true };

export function createBuildPrefs(storage: PrefsStorage | null) {
  const store = createStore<typeof defaults>(() => {
    try {
      const { dots, snap, orbit } = JSON.parse(storage?.getItem(key) ?? '{}');
      return { dots: dots !== false, snap: snap !== false, orbit: orbit !== false };
    } catch {
      return defaults;
    }
  });
  store.subscribe(prefs => {
    try { storage?.setItem(key, JSON.stringify(prefs)); }
    catch { /* Keep the change for this window. */ }
  });
  return store;
}

export const buildPrefs = createBuildPrefs(browserStorage());
