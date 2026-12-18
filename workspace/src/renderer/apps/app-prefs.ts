import { useSyncExternalStore } from 'react';
import { createStore } from 'zustand/vanilla';
import { DEFAULT_APP_PREFS, parseAppPrefs, type AppPrefs } from '../../shared/app-prefs';
import { OPERATOR_SECTIONS } from '../../shared/apps';
import { browserStorage, type PrefsStorage } from '../terminal/panel/panel-prefs';

const KEY = 'founderos:apps:rail';

/** The Apps rail preferences, read at launch and saved on every change. */
export function createAppPrefs(storage: PrefsStorage | null) {
  let initial = DEFAULT_APP_PREFS;
  try {
    const raw = storage?.getItem(KEY) ?? null;
    initial = parseAppPrefs(raw);
    const clean = JSON.stringify(initial);
    if (initial !== DEFAULT_APP_PREFS && clean !== raw) storage?.setItem(KEY, clean);
  } catch { /* Keep any choices we read even when storage is read-only. */ }
  const store = createStore<AppPrefs>(() => initial);
  store.subscribe((prefs) => {
    try { storage?.setItem(KEY, JSON.stringify(prefs)); }
    catch { /* The choice still applies until the app closes. */ }
  });
  return store;
}

export const appPrefs = createAppPrefs(browserStorage());

// Page size is independent of the rail's "Reset app visibility and names".
export const APP_ZOOM = { min: 70, max: 130, step: 5, initial: 90 };

export function createAppZoom(storage: PrefsStorage | null) {
  const key = 'founderos:apps:zoom';
  const store = createStore<number>(() => {
    try {
      const value = Number(storage?.getItem(key));
      if (value >= APP_ZOOM.min && value <= APP_ZOOM.max && value % APP_ZOOM.step === 0) return value;
    } catch { /* Storage may be blocked. */ }
    return APP_ZOOM.initial;
  });
  store.subscribe(value => {
    try { storage?.setItem(key, String(value)); }
    catch { /* Keep the choice in this window. */ }
  });
  return store;
}

export const appZoom = createAppZoom(browserStorage());

// The guest has separate storage. Only built-in routes, never custom names, reach its digit shortcuts.
export function followAppShortcuts(guest: Electron.WebviewTag) {
  let sheet: Promise<string> | undefined;
  const apply = () => {
    const { hidden } = appPrefs.getState();
    const routes = OPERATOR_SECTIONS.flatMap(s => s.apps.map(a => a.route))
      .filter(route => !hidden.includes(route)).slice(0, 9);
    sheet = guest.insertCSS(`:root { --os-operator-shortcuts: ${routes.join(' ') || 'none'}; }`);
    void sheet.catch(() => undefined); // Navigation can discard this document before insertion.
  };
  guest.addEventListener('dom-ready', apply);
  const unsubscribe = appPrefs.subscribe((prefs, prev) => {
    if (!sheet || prefs.hidden === prev.hidden) return;
    void sheet.then(key => guest.removeInsertedCSS(key)).catch(() => undefined);
    apply();
  });
  return () => {
    unsubscribe();
    guest.removeEventListener('dom-ready', apply);
  };
}

/**
 * The preferences in a component. Reads the live state on both client and
 * server render (zustand's own hook renders the launch state on the server).
 */
export function useAppPrefs(): AppPrefs {
  return useSyncExternalStore(appPrefs.subscribe, appPrefs.getState, appPrefs.getState);
}
