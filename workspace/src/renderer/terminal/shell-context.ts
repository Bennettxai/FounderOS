/**
 * What the pieces of TERMINAL's screen share: which workspace is on show,
 * its pane store, and the switches of the shell around them. TerminalTab.tsx
 * provides it; the sidebar, the toolbar, the right panel and any pane read it
 * with `useTerminalShell()`.
 */
import { createContext, useContext } from 'react';
import type { AppConfig } from '../../shared/channels';
import type { PaneStore } from './commands';
import type { WorkspaceStores } from './workspace-stores';
import type { Workspace } from './workspaces';

export type TerminalShell = {
  config: AppConfig;
  workspaces: Workspace[];
  /** The workspace on show. */
  workspace: Workspace;
  /** Its tabs and panes. */
  store: PaneStore;
  /** Every opened workspace's store (a workspace not opened yet has none). */
  stores: WorkspaceStores;
  selectWorkspace(id: string): void;
  rightPanelOpen: boolean;
  toggleRightPanel(): void;
};

export const TerminalShellContext = createContext<TerminalShell | null>(null);

export function useTerminalShell(): TerminalShell {
  const shell = useContext(TerminalShellContext);
  if (!shell) throw new Error('useTerminalShell: no TERMINAL shell above this component');
  return shell;
}

/** True while TERMINAL is the app tab on show. Its own context, so a tab switch redraws only who asks. */
export const TerminalOnShowContext = createContext(false);

export function useTerminalOnShow(): boolean {
  return useContext(TerminalOnShowContext);
}
