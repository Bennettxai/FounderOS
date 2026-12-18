/**
 * The strip above the tab bar, modelled on Paradev's: which workspace the
 * centre shows (its name, its branch, its folder with home as `~`), an Open
 * button for it, and the switch for the right panel. While the sidebar is
 * collapsed, the button that brings it back stands first.
 *
 * The branch is the list's own word for it (`Workspace.branch`); a workspace
 * the list gave none for (the FounderOS repo) asks `git.summary`.
 *
 * The Open button follows Paradev's OpenInMenuButton and its
 * PathActionsMenuItems (apps/desktop/src/renderer/routes/_authenticated/
 * _dashboard/workspace/$workspaceId/components), a split button: the left
 * half does the usual thing, here Reveal in Finder, and the chevron opens the
 * menu (Reveal in Finder, Open in Paradev for a Paradev workspace, Copy
 * Path). The right panel's toggle follows Paradev's RightSidebarToggle
 * (apps/desktop/src/renderer/routes/_authenticated/_dashboard/components/
 * RightSidebarToggle): the icon turns into the action under the pointer.
 * Both MIT, see THIRD_PARTY_NOTICES.md.
 */
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@superset/ui/dropdown-menu';
import { HEADER_ICON_BUTTON_CLASS, HEADER_ICON_STROKE_WIDTH } from '@superset/ui/lib/header-controls';
import { OverflowFadeText } from '@superset/ui/overflow-fade-text';
import { Tooltip, TooltipContent, TooltipTrigger } from '@superset/ui/tooltip';
import { cn } from '@superset/ui/utils';
import { ChevronDown, Clipboard, ExternalLink, FolderOpen, GitBranch, PanelRight, PanelRightClose, PanelRightOpen } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { GitSummaryResult } from '../../shared/workspace-data';
import { useTerminalShell } from './shell-context';
import { useTerminalSidebar } from './sidebar-context';
import { shortPath, toolbarBranch } from './sidebar-model';
import { SidebarToggle } from './SidebarToggle';
import { useWorkspaceActions } from './use-workspace-actions';
import type { Workspace } from './workspaces';

/** The branch of the workspace on show. Git is asked only when the list did not say, and again after each read of the list. */
function useBranch(workspace: Workspace): string | null {
  const { list } = useTerminalSidebar();
  const [answer, setAnswer] = useState<{ path: string; summary: GitSummaryResult } | null>(null);
  const ask = !workspace.branch?.trim() && workspace.cwd !== 'home' && workspace.exists !== false && list.status !== 'loading';
  const { path } = workspace;
  const { readAt } = list;
  useEffect(() => {
    if (!ask) return;
    let stale = false;
    window.founderos.git.summary(path).then(
      (summary) => {
        if (!stale) setAnswer({ path, summary });
      },
      () => undefined, // no branch to name; the folder is still shown
    );
    return () => {
      stale = true;
    };
  }, [ask, path, readAt]);
  return toolbarBranch(workspace, answer?.path === path ? answer.summary : null);
}

const SPLIT_BUTTON_CLASS = cn(
  'border border-border/60 bg-secondary/50',
  'transition-all duration-150 ease-out',
  'hover:border-border hover:bg-secondary',
  'focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none',
  'active:scale-[0.98]',
  'disabled:pointer-events-none disabled:opacity-50',
);

function OpenButton({ workspace }: { workspace: Workspace }) {
  const actions = useWorkspaceActions(workspace);
  const missing = workspace.exists === false;
  return (
    <div className="flex shrink-0 items-center" data-open-button="">
      <Tooltip delayDuration={1000}>
        <TooltipTrigger asChild>
          <button
            type="button"
            className={cn('group flex h-6 items-center justify-center gap-1.5 rounded-l border-r-0 px-2 text-xs font-medium', SPLIT_BUTTON_CLASS)}
            disabled={missing}
            data-open-primary=""
            onClick={actions.reveal}
          >
            <FolderOpen className="size-3.5 shrink-0 text-muted-foreground" strokeWidth={1.5} />
            Open
          </button>
        </TooltipTrigger>
        <TooltipContent side="bottom" sideOffset={6}>
          Reveal in Finder
        </TooltipContent>
      </Tooltip>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            className={cn('flex h-6 w-6 items-center justify-center rounded-r text-muted-foreground hover:text-foreground', SPLIT_BUTTON_CLASS)}
            aria-label="More ways to open this workspace"
            data-open-menu=""
          >
            <ChevronDown className="size-3" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-48">
          <DropdownMenuItem disabled={missing} onSelect={actions.reveal}>
            <FolderOpen strokeWidth={1.5} />
            Reveal in Finder
          </DropdownMenuItem>
          {actions.openInParadev && (
            <DropdownMenuItem onSelect={actions.openInParadev}>
              <ExternalLink strokeWidth={1.5} />
              Open in Paradev
            </DropdownMenuItem>
          )}
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={actions.copyPath}>
            <Clipboard strokeWidth={1.5} />
            Copy Path
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

export function WorkspaceToolbar() {
  const { config, workspace, rightPanelOpen, toggleRightPanel } = useTerminalShell();
  const { hidden } = useTerminalSidebar();
  const branch = useBranch(workspace);
  const HoverIcon = rightPanelOpen ? PanelRightClose : PanelRightOpen;
  const label = rightPanelOpen ? 'Hide the side panel' : 'Show the side panel';
  return (
    <div
      className={cn('flex h-10 min-w-0 shrink-0 items-center gap-2 border-b border-border bg-muted/45 pr-2 dark:bg-muted/35', hidden ? 'pl-1.5' : 'pl-3')}
      data-workspace-toolbar=""
    >
      {hidden && <SidebarToggle />}
      <OverflowFadeText className="max-w-[45%] shrink-0 text-[13px] font-medium text-foreground" title={workspace.name} data-toolbar-name="">
        {workspace.name}
      </OverflowFadeText>
      {branch && (
        <span className="flex min-w-0 shrink-0 items-center gap-1 text-xs text-muted-foreground" title={branch} data-toolbar-branch="">
          <GitBranch className="size-3 shrink-0" strokeWidth={HEADER_ICON_STROKE_WIDTH} />
          <OverflowFadeText className="max-w-[220px] tabular-nums">{branch}</OverflowFadeText>
        </span>
      )}
      <span className="min-w-0 flex-1 cursor-text truncate text-xs text-muted-foreground/80 select-text" title={workspace.path} data-toolbar-path="">
        {shortPath(workspace.path, config.home)}
      </span>
      <OpenButton workspace={workspace} />
      <Tooltip delayDuration={1000}>
        <TooltipTrigger asChild>
          <button
            type="button"
            className={cn('group', HEADER_ICON_BUTTON_CLASS)}
            aria-label={label}
            aria-pressed={rightPanelOpen}
            data-right-panel-toggle=""
            onClick={toggleRightPanel}
          >
            <span className="group-hover:hidden">
              <PanelRight className="size-4" strokeWidth={HEADER_ICON_STROKE_WIDTH} />
            </span>
            <span className="hidden group-hover:block">
              <HoverIcon className="size-4" strokeWidth={HEADER_ICON_STROKE_WIDTH} />
            </span>
          </button>
        </TooltipTrigger>
        <TooltipContent side="left">{label}</TooltipContent>
      </Tooltip>
    </div>
  );
}
