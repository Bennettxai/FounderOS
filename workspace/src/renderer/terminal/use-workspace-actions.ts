/**
 * A workspace's menu actions, bound to this window: the sidebar row's
 * right-click menu and the toolbar's Open button both use it. How each one
 * ended goes to the notices (workspace-actions.ts), so a failure is seen.
 */
import { useMemo } from 'react';
import { useTerminalSidebar } from './sidebar-context';
import {
  canOpenInParadev,
  copyWorkspacePath,
  openWorkspaceInParadev,
  revealWorkspace,
  type ActionOutcome,
} from './workspace-actions';
import type { Workspace } from './workspaces';

export type WorkspaceActions = {
  reveal(): void;
  /** Null for a workspace Paradev does not list: there is nothing to open there. */
  openInParadev: (() => void) | null;
  copyPath(): void;
};

export function useWorkspaceActions(workspace: Workspace): WorkspaceActions {
  const { notices } = useTerminalSidebar();
  return useMemo(() => {
    const run = (action: Promise<ActionOutcome>) => void action.then((outcome) => notices.show(outcome));
    return {
      reveal: () => run(revealWorkspace(window.founderos.workspaces, workspace)),
      openInParadev: canOpenInParadev(workspace) ? () => run(openWorkspaceInParadev(window.founderos.workspaces, workspace)) : null,
      copyPath: () => run(copyWorkspacePath(navigator.clipboard, workspace)),
    };
  }, [notices, workspace]);
}
