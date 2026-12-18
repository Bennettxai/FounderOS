/**
 * Where a file clicked in the right panel opens in the centre, in Paradev's
 * preview style: a pane opens unpinned, and the next file clicked takes its
 * place, until the pane is pinned (a double click on the row, a click on the
 * pane's header or on its tab).
 *
 *   a changed file   beside what is on show, splitting the active pane; any
 *                    unpinned diff pane is reused first
 *   a file           in a tab of its own; any unpinned file pane is reused
 *                    first
 *
 * A file that is already open is brought forward instead of opened twice.
 *
 * Modelled on Paradev (MIT, see THIRD_PARTY_NOTICES.md):
 * apps/desktop/.../workspace/$workspaceId/utils/openChangesPaneInStore,
 * openFileFromTree, and `isPreviewTab` in components/RightPaneArea. Ours has
 * one diff pane per file where Paradev's Changes pane lists every file.
 */
import type { Pane, Tab } from '@superset/panes';
import type { PaneStore } from '../commands';
import { diffPane, filePane, isDiffPane, isFilePane, type DiffTarget, type FileTarget, type PaneData } from '../pane-data';

export type OpenOptions = {
  /** Keep the pane: a double click. A single click opens a preview. */
  pin?: boolean;
};

type Found = { tabId: string; pane: Pane<PaneData> };

function findPane(store: PaneStore, match: (pane: Pane<PaneData>) => boolean): Found | null {
  const state = store.getState();
  // The tab on show first, so the pane that is reused is the one in view.
  const tabs = [...state.tabs].sort((a, b) => Number(b.id === state.activeTabId) - Number(a.id === state.activeTabId));
  for (const tab of tabs) {
    for (const pane of Object.values(tab.panes)) if (match(pane)) return { tabId: tab.id, pane };
  }
  return null;
}

function bringForward(store: PaneStore, found: Found, pin: boolean): string {
  const state = store.getState();
  if (state.activeTabId !== found.tabId) state.setActiveTab(found.tabId);
  state.setActivePane({ tabId: found.tabId, paneId: found.pane.id });
  if (pin && !found.pane.pinned) state.setPanePinned({ paneId: found.pane.id, pinned: true });
  if (pin) state.focusPane(found.pane.id);
  return found.pane.id;
}

/** Open a changed file's diff. Returns the id of the pane that shows it. */
export function openDiffPane(store: PaneStore, target: DiffTarget, options: OpenOptions = {}): string {
  const pin = options.pin === true;
  const shows = (pane: Pane<PaneData>) => isDiffPane(pane) && pane.data.root === target.root && pane.data.path === target.path && pane.data.scope === target.scope;

  const open = findPane(store, shows);
  if (open) return bringForward(store, open, pin);

  const next = diffPane(target, pin);
  const preview = findPane(store, (pane) => isDiffPane(pane) && !pane.pinned);
  if (preview) {
    store.getState().setPaneData({ paneId: preview.pane.id, data: next.data });
    return bringForward(store, preview, pin);
  }

  // No diff pane to reuse: the engine splits the active pane, or starts a tab.
  store.getState().openPane({ pane: next, focus: pin, reuse: false });
  const made = findPane(store, shows);
  if (!made) throw new Error('openDiffPane: the pane store did not open the pane');
  return bringForward(store, made, pin);
}

/** Open a file from the tree. Returns the id of the pane that shows it. */
export function openFilePane(store: PaneStore, target: FileTarget, options: OpenOptions = {}): string {
  const pin = options.pin === true;
  const shows = (pane: Pane<PaneData>) => isFilePane(pane) && pane.data.root === target.root && pane.data.path === target.path;

  const open = findPane(store, shows);
  if (open) return bringForward(store, open, pin);

  const next = filePane(target, pin);
  const preview = findPane(store, (pane) => isFilePane(pane) && !pane.pinned);
  if (preview) {
    store.getState().setPaneData({ paneId: preview.pane.id, data: next.data });
    return bringForward(store, preview, pin);
  }

  store.getState().addTab({ panes: [next], focus: pin, reuse: false });
  const made = findPane(store, shows);
  if (!made) throw new Error('openFilePane: the pane store did not open the tab');
  return bringForward(store, made, pin);
}

/** A tab that is only a preview: one pane, a file, not pinned. Its title is drawn in italics. */
export function isPreviewTab(tab: Tab<PaneData>): boolean {
  const panes = Object.values(tab.panes);
  const only = panes[0];
  return panes.length === 1 && only !== undefined && isFilePane(only) && !only.pinned;
}

/** Keep every preview pane of a tab (a click on the tab). Terminals have nothing to pin. */
export function pinTab(store: PaneStore, tab: Tab<PaneData>): void {
  for (const pane of Object.values(tab.panes)) {
    if ((isFilePane(pane) || isDiffPane(pane)) && !pane.pinned) store.getState().setPanePinned({ paneId: pane.id, pinned: true });
  }
}
