/**
 * One pane store per workspace. Switching workspace swaps which store the
 * centre of TERMINAL shows; the others keep their tabs, and their terminals
 * keep running (terminal-runtime.ts parks them off screen).
 *
 * The stores also say when a pane is gone for good, which is when its
 * terminal's process has to end. That is decided from the stores alone, not
 * from what React has mounted: a pane leaves when it is closed, when its tab
 * is closed, or when it is swapped for another. It has NOT left when it only
 * moved (to another tab, or to another workspace's store), so the check runs
 * a moment after the change, once a move has landed where it was going.
 */
import { createWorkspaceStore, type Pane } from '@superset/panes';
import type { PaneStore } from './commands';
import type { PresetId } from '../../shared/presets';
import { isTerminalPane, terminalPane, type TerminalPaneData, type PaneData } from './pane-data';
import type { Workspace } from './workspaces';

type TabPanes = { panes: Record<string, Pane<PaneData>> };

/** The panes `before` has that `after` no longer has, in any tab. */
export function removedPanes(before: readonly TabPanes[], after: readonly TabPanes[]): Array<Pane<PaneData>> {
  if (before === after) return [];
  const still = new Set<string>();
  for (const tab of after) for (const id of Object.keys(tab.panes)) still.add(id);
  const gone: Array<Pane<PaneData>> = [];
  for (const tab of before) {
    for (const pane of Object.values(tab.panes)) if (!still.has(pane.id)) gone.push(pane);
  }
  return gone;
}

export type StoredTerminal = Pick<TerminalPaneData, 'preset' | 'cwd'> & {
  paneId: string;
  workspaceId: string;
  title?: string;
};

export type WorkspaceStores = {
  openTerminal(workspace: Workspace, preset: PresetId): string;
  endTerminal(paneId: string): boolean;
  terminals(): StoredTerminal[];
  subscribe(listener: () => void): () => void;
  /** The workspace's store, made on first ask with one shell in its folder. */
  storeFor(workspace: Workspace, options?: { newCommand: boolean }): PaneStore;
  /** The store of a workspace that was opened before, else null. */
  peek(workspaceId: string): PaneStore | null;
  all(): PaneStore[];
  dispose(): void;
};

export function createWorkspaceStores(opts: { onPaneGone(pane: Pane<PaneData>): void }): WorkspaceStores {
  const stores = new Map<string, PaneStore>();
  const visited = new Set<string>();
  const unsubscribe: Array<() => void> = [];
  let disposed = false;
  const listeners = new Set<() => void>();
  let snapshot: StoredTerminal[] | undefined;
  const terminals = () => {
    if (snapshot) return snapshot;
    snapshot = [];
    for (const [workspaceId, store] of stores) {
      for (const tab of store.getState().tabs) {
        for (const pane of Object.values(tab.panes)) {
          if (!isTerminalPane(pane)) continue;
          const { preset, cwd } = pane.data;
          snapshot.push({ paneId: pane.id, workspaceId, preset, cwd, title: tab.titleOverride || pane.titleOverride || undefined });
        }
      }
    }
    return snapshot;
  };

  const stillOpen = (paneId: string): boolean => {
    for (const store of stores.values()) if (store.getState().getPane(paneId)) return true;
    return false;
  };

  const newStore = (workspace: Workspace) => {
    const store = createWorkspaceStore<PaneData>();
    stores.set(workspace.id, store);
    unsubscribe.push(
      store.subscribe((state, previous) => {
        if (state.tabs === previous.tabs) return;
        snapshot = undefined;
        const gone = removedPanes(previous.tabs, state.tabs);
        queueMicrotask(() => {
          if (disposed) return;
          // A workspace switch can create its store during a React render.
          for (const notify of listeners) notify();
          for (const pane of gone) if (!stillOpen(pane.id)) opts.onPaneGone(pane);
        });
      }),
    );
    return store;
  };

  return {
    terminals,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    openTerminal(workspace, preset) {
      const store = stores.get(workspace.id) ?? newStore(workspace);
      store.getState().addTab({ panes: [terminalPane(preset, workspace.cwd)], focus: false, reuse: false });
      return store.getState().getActivePane()!.pane.id;
    },
    endTerminal(paneId) {
      for (const store of stores.values()) {
        const found = store.getState().getPane(paneId);
        if (!found || !isTerminalPane(found.pane)) continue;
        store.getState().closePane({ tabId: found.tabId, paneId });
        return true;
      }
      return false;
    },
    storeFor(workspace, options) {
      const store = stores.get(workspace.id) ?? newStore(workspace);
      if (!options?.newCommand && !visited.has(workspace.id) && !store.getState().tabs.length) {
        // The first visit opens one shell. Not asked to take the keyboard here:
        // the pane does that itself once TERMINAL is on show.
        store.getState().addTab({ panes: [terminalPane('shell', workspace.cwd)], focus: false, reuse: false });
      }
      visited.add(workspace.id);
      return store;
    },
    peek: (workspaceId) => stores.get(workspaceId) ?? null,
    all: () => [...stores.values()],
    dispose() {
      disposed = true;
      listeners.clear();
      for (const off of unsubscribe.splice(0)) off();
    },
  };
}
