/**
 * What the left sidebar and the toolbar share besides the shell
 * (shell-context.ts): how the workspace list is doing, the diff stats, the
 * notices, and what the sidebar remembers (folded projects, collapsed or
 * not). TerminalTab.tsx provides it; WorkspaceSidebar.tsx and
 * WorkspaceToolbar.tsx read it with `useTerminalSidebar()`.
 */
import { createContext, useContext } from 'react';
import type { StatLoader } from './stat-loader';
import type { NoticeStore } from './workspace-actions';
import type { WorkspaceListState } from './workspace-list';

export type TerminalSidebar = {
  /** Loading, who answered, what went wrong. */
  list: WorkspaceListState;
  /** The refresh button: read the list again now, and the diff stat of the workspace on show. */
  refresh(): void;
  stats: StatLoader;
  notices: NoticeStore;
  /** Ids of the sections folded shut. */
  folded: readonly string[];
  toggleFolded(sectionId: string): void;
  /** The sidebar is collapsed to nothing. */
  hidden: boolean;
  toggleHidden(): void;
};

export const TerminalSidebarContext = createContext<TerminalSidebar | null>(null);

export function useTerminalSidebar(): TerminalSidebar {
  const sidebar = useContext(TerminalSidebarContext);
  if (!sidebar) throw new Error('useTerminalSidebar: no TERMINAL sidebar state above this component');
  return sidebar;
}
