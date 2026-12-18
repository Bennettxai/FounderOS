/**
 * TERMINAL's commands, as changes to a workspace's pane store (Paradev's
 * `createWorkspaceStore`). The app menu, the presets bar, the add-tab menu
 * and the pane header all end up here, so a shortcut and a click do the same
 * thing. Pure: no DOM, no terminals. Ending a closed pane's process is
 * workspace-stores.ts's job, from what the store looks like afterwards.
 */
import type { LayoutNode, WorkspaceStore } from '@superset/panes';
import type { StoreApi } from 'zustand/vanilla';
import type { MenuCommand } from '../../shared/channels';
import type { PtyCwd } from '../../shared/ipc-schemas';
import type { PresetId } from '../../shared/presets';
import { isTerminalPane, terminalPane, type PaneData } from './pane-data';

export type PaneStore = StoreApi<WorkspaceStore<PaneData>>;

export type TerminalCommandType = 'new' | 'close' | 'split-right' | 'split-down' | 'next-pane' | 'previous-pane';

/** `seq` grows with every command, so the same command twice is two commands. */
export type TerminalCommand = { type: TerminalCommandType; seq: number };

/** The menu command as a TERMINAL command, or null when it is not one. */
export function terminalCommandFor(cmd: MenuCommand): TerminalCommandType | null {
  switch (cmd.type) {
    case 'new-terminal':
      return 'new';
    case 'close-terminal':
      return 'close';
    case 'split-terminal':
      return cmd.direction === 'right' ? 'split-right' : 'split-down';
    case 'focus-pane':
      return cmd.step === 'next' ? 'next-pane' : 'previous-pane';
    default:
      return null;
  }
}

/** A tab's panes in reading order: the split tree, first branch first. */
export function paneOrder(layout: LayoutNode | null | undefined): string[] {
  if (!layout) return [];
  if (layout.type === 'pane') return [layout.paneId];
  return [...paneOrder(layout.first), ...paneOrder(layout.second)];
}

/**
 * Split the focused pane of the tab on show: a new shell to its right or
 * below it, in the focused pane's folder (`cwd` when that pane is not a
 * terminal), which takes the keyboard. False when there is nothing to split.
 */
export function splitActivePane(store: PaneStore, position: 'right' | 'down', cwd: PtyCwd, preset: PresetId = 'shell'): boolean {
  const state = store.getState();
  const active = state.getActivePane();
  if (!active) return false;
  const folder = isTerminalPane(active.pane) ? active.pane.data.cwd : cwd;
  state.splitPane({
    tabId: active.tabId,
    paneId: active.pane.id,
    position: position === 'down' ? 'bottom' : 'right',
    newPane: terminalPane(preset, folder),
  });
  return true;
}

/**
 * Open a preset the way Paradev's presets bar does: in a tab of its own. With
 * `split` it goes beside the focused pane instead (a tab when there is none).
 * Always a new terminal: an open one is never reused or replaced.
 */
export function openPreset(store: PaneStore, preset: PresetId, cwd: PtyCwd, target: 'tab' | 'split' = 'tab'): void {
  const state = store.getState();
  if (target === 'split') {
    const active = state.getActivePane();
    if (active) {
      state.splitPane({ tabId: active.tabId, paneId: active.pane.id, position: 'right', newPane: terminalPane(preset, cwd) });
      return;
    }
  }
  state.addTab({ panes: [terminalPane(preset, cwd)], reuse: false });
}

/** Remote tabs hold references only. Their IDs are shared with the canvas. */
export function openRemotePane(store: StoreApi<WorkspaceStore<string>>, id: string, split?: 'right' | 'bottom', beside?: string) {
  const state = store.getState();
  if (state.getPane(id)) return state.focusPane(id);
  const pane = { kind: 'remote', id, data: id, pinned: true };
  const active = beside ? state.getPane(beside) : state.getActivePane();
  if (split && active) {
    state.splitPane({ tabId: active.tabId, paneId: active.pane.id, position: split, newPane: pane });
  } else {
    state.addTab({ panes: [pane] });
  }
}

/** Close the focused pane; the last pane takes its tab with it. False when no tab is open. */
export function closeActivePane<T>(store: StoreApi<WorkspaceStore<T>>): boolean {
  const state = store.getState();
  const active = state.getActivePane();
  if (!active) return false;
  state.closePane({ tabId: active.tabId, paneId: active.pane.id });
  return true;
}

/** Hand the keyboard to the next or previous pane of the tab on show, wrapping. False when there is no other pane. */
export function cyclePane<T>(store: StoreApi<WorkspaceStore<T>>, step: 'next' | 'previous'): boolean {
  const state = store.getState();
  const tab = state.getActiveTab();
  if (!tab) return false;
  const order = paneOrder(tab.layout);
  if (order.length < 2) return false;
  const at = tab.activePaneId ? order.indexOf(tab.activePaneId) : -1;
  const next = order[(Math.max(at, 0) + (step === 'next' ? 1 : order.length - 1)) % order.length];
  if (!next || next === tab.activePaneId) return false;
  state.focusPane(next);
  return true;
}

/** Run one command on the workspace on show. `cwd` is that workspace's folder. */
export function runTerminalCommand(store: PaneStore, type: TerminalCommandType, cwd: PtyCwd): void {
  switch (type) {
    case 'new':
      openPreset(store, 'shell', cwd);
      break;
    case 'close':
      closeActivePane(store);
      break;
    case 'split-right':
      splitActivePane(store, 'right', cwd);
      break;
    case 'split-down':
      splitActivePane(store, 'down', cwd);
      break;
    case 'next-pane':
      cyclePane(store, 'next');
      break;
    case 'previous-pane':
      cyclePane(store, 'previous');
      break;
  }
}
