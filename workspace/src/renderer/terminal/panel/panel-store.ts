/**
 * The two things the right panel and its panes share for the life of the app:
 * each workspace's list of changes (changes-hub.ts, fed by main over IPC) and
 * the panel's saved choices (panel-prefs.ts, in localStorage when it works).
 */
import { useSyncExternalStore } from 'react';
import { founderos } from '../../api';
import { createChangesHub, type ChangesEntry } from './changes-hub';
import { browserStorage, createPanelPrefs, type PanelPrefs } from './panel-prefs';

export const changesHub = createChangesHub({
  summary: (root) => founderos.git.summary(root),
  changes: (request) => founderos.git.changes(request),
});

export const panelPrefs = createPanelPrefs(browserStorage());

/** A workspace's changes as the hub has them; null before the first refresh. */
export function useChanges(root: string): ChangesEntry | null {
  return useSyncExternalStore(changesHub.subscribe, () => changesHub.get(root));
}

export function usePanelPrefs(): PanelPrefs {
  return useSyncExternalStore(panelPrefs.subscribe, panelPrefs.get, panelPrefs.get);
}
