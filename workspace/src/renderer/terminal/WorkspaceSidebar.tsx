/**
 * TERMINAL's left sidebar, modelled on Paradev's: Your workspaces under
 * their projects, read from `founderos.workspaces.list()` (workspace-list.ts).
 *
 *   header    the title, the refresh button and the collapse button, then a
 *             search field (Escape clears it)
 *   notices   what the list is doing when it is not simply there: loading,
 *             a failed read, the git fallback standing in for Paradev and why
 *   This Mac  the two built-ins, Home and the FounderOS repo
 *   Projects  one section per project: a header that folds it (thumbnail,
 *             name, how many workspaces), then its workspaces
 *   foot      how much is listed and who listed it
 *
 * A row shows the kind of workspace (house, laptop for a project's main
 * checkout, branch for a worktree), a green dot when it has terminals running
 * here, its name, and its diff stat against the base branch (stat-loader.ts).
 * A click swaps the centre of the screen to that workspace's tabs; the one
 * left behind keeps its terminals running. A workspace whose folder is
 * missing is dimmed, says so, and cannot be opened. Right-click: Reveal in
 * Finder, Open in Paradev, Copy Path.
 *
 * What is drawn is worked out in sidebar-model.ts; this file only draws it.
 * The markup and classes follow Paradev's dashboard sidebar (apps/desktop/
 * src/renderer/routes/_authenticated/_dashboard/components/DashboardSidebar:
 * DashboardSidebarHeader, DashboardSidebarSectionHeader,
 * DashboardSidebarProjectsFilterInput, DashboardSidebarProjectRow and
 * DashboardSidebarExpandedWorkspaceRow, and DiffStatText beside it; MIT, see
 * THIRD_PARTY_NOTICES.md). Paradev's automations, tasks, ports and pinned
 * sections, and creating or reordering workspaces, are not here.
 */
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuTrigger } from '@superset/ui/context-menu';
import { OverflowFadeContainer } from '@superset/ui/overflow-fade-container';
import { OverflowFadeText } from '@superset/ui/overflow-fade-text';
import { Tooltip, TooltipContent, TooltipTrigger } from '@superset/ui/tooltip';
import { cn } from '@superset/ui/utils';
import { ChevronRight, Clipboard, ExternalLink, FolderOpen, GitBranch, House, Laptop, Layers, RefreshCw, Search, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useStore } from 'zustand';
import { timeOfDay, workspaceLabel } from '../format';
import type { PaneStore } from './commands';
import { ProjectAvatar, useProjectAvatars } from './ProjectAvatar';
import { useTerminalOnShow, useTerminalShell } from './shell-context';
import { useTerminalSidebar } from './sidebar-context';
import {
  hasOpenPanes,
  listNotices,
  listSummary,
  liveTerminals,
  rowTitle,
  sidebarSections,
  statRoots,
  workspaceIcon,
  type SidebarSection,
  type WorkspaceIconKind,
} from './sidebar-model';
import { SidebarToggle } from './SidebarToggle';
import { useDiffStat } from './stat-loader';
import { terminalSignals } from './terminal-runtime';
import { useWorkspaceActions } from './use-workspace-actions';
import { canOpen, projectKey, THIS_MAC_ID, type Workspace } from './workspaces';

const ICON_STROKE = 1.5;

/** The +N −N pair at the end of a row, as Paradev's DiffStatText writes it. Nothing when there is nothing to count. */
function DiffStat({ root }: { root: string }) {
  const { stats } = useTerminalSidebar();
  const stat = useDiffStat(stats, root);
  if (!stat) return null;
  return (
    <span
      className="shrink-0 font-mono text-[11px] tabular-nums"
      data-diff-stat=""
      title={`${stat.files} changed ${stat.files === 1 ? 'file' : 'files'} against the base branch`}
    >
      {stat.additions > 0 && <span className="text-green-400">+{stat.additions}</span>}
      {stat.additions > 0 && stat.deletions > 0 && ' '}
      {stat.deletions > 0 && <span className="text-red-400">−{stat.deletions}</span>}
    </span>
  );
}

/** A green dot on the row's icon while the workspace has terminals running in this app. */
function LiveMark({ store }: { store: PaneStore }) {
  const tabs = useStore(store, (s) => s.tabs);
  const live = useSyncExternalStore(terminalSignals.subscribeAll, () => liveTerminals(tabs, (id) => terminalSignals.get(id).ended));
  if (live === 0) return null;
  return (
    <span
      className="absolute -top-0.5 -right-0.5 size-1.5 rounded-full bg-emerald-500"
      data-live-terminals={live}
      title={`${live} ${live === 1 ? 'terminal' : 'terminals'} running here`}
    />
  );
}

function LeadIcon({ kind }: { kind: WorkspaceIconKind }) {
  if (kind === 'home') return <House className="size-3.5 text-muted-foreground" strokeWidth={ICON_STROKE} />;
  if (kind === 'main') return <Laptop className="size-4 text-muted-foreground" strokeWidth={ICON_STROKE} />;
  if (kind === 'branch') return <GitBranch className="size-3.5 text-muted-foreground" strokeWidth={ICON_STROKE} />;
  return <span className="size-1.5 rounded-full bg-muted-foreground/50" />;
}

function WorkspaceRow({ workspace, active, nested }: { workspace: Workspace; active: boolean; nested: boolean }) {
  const { config, stores, selectWorkspace } = useTerminalShell();
  const actions = useWorkspaceActions(workspace);
  const store = stores.peek(workspace.id);
  const missing = workspace.exists === false;
  const openable = canOpen(workspace, hasOpenPanes(store?.getState().tabs));

  const className = cn(
    'group relative mx-2 flex min-h-7 w-[calc(100%-1rem)] items-center rounded-md py-1 pr-2 text-left text-sm transition-colors',
    nested ? 'pl-6 @max-[210px]:pl-3' : 'pl-2',
    active ? 'bg-fill-selected' : openable && 'hover:bg-fill-hover',
    !openable && 'cursor-default opacity-50',
  );
  const title = rowTitle(workspace, config.home);
  const kind = workspace.type === 'builtin' ? 'builtin' : 'listed';
  const body = (
    <>
      <span className="relative mr-2 flex size-4 shrink-0 items-center justify-center">
        <LeadIcon kind={workspaceIcon(workspace)} />
        {store && <LiveMark store={store} />}
      </span>
      <span className="grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-1.5 @max-[210px]:grid-cols-1">
        <OverflowFadeText className={cn('text-[13px] leading-tight transition-colors', active ? 'text-foreground' : 'text-foreground/80')}>
          {workspaceLabel(workspace.name)}
        </OverflowFadeText>
        <span className="flex flex-wrap items-center gap-x-2 text-xs empty:hidden">
          {workspace.unlisted && <span className="text-[10px] text-muted-foreground">not listed</span>}
          {missing ? (
            <span className="text-[10px] text-muted-foreground">folder missing</span>
          ) : (
            workspace.cwd !== 'home' && <DiffStat root={workspace.path} />
          )}
        </span>
      </span>
    </>
  );

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        {openable ? (
          <button
            type="button"
            className={className}
            aria-current={active ? 'true' : undefined}
            data-workspace={workspace.id}
            data-workspace-kind={kind}
            title={title}
            onClick={() => selectWorkspace(workspace.id)}
          >
            {body}
          </button>
        ) : (
          <div className={className} aria-disabled="true" data-workspace-missing="" data-workspace-kind={kind} title={title}>
            {body}
          </div>
        )}
      </ContextMenuTrigger>
      <ContextMenuContent className="w-48">
        <ContextMenuItem disabled={missing} onSelect={actions.reveal}>
          <FolderOpen strokeWidth={ICON_STROKE} />
          Reveal in Finder
        </ContextMenuItem>
        {actions.openInParadev && (
          <ContextMenuItem onSelect={actions.openInParadev}>
            <ExternalLink strokeWidth={ICON_STROKE} />
            Open in Paradev
          </ContextMenuItem>
        )}
        <ContextMenuSeparator />
        <ContextMenuItem onSelect={actions.copyPath}>
          <Clipboard strokeWidth={ICON_STROKE} />
          Copy Path
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}

const STRIP_CLASS =
  'group flex h-7 w-full shrink-0 items-center gap-1.5 pr-2 pl-4 text-[10px] font-semibold tracking-[0.075em] text-muted-foreground uppercase transition-colors';

/** The This Mac group: Paradev's section header strip, whose chevron stays on show while the group is folded. */
function BuiltinSection({ section, activeId, locked }: { section: SidebarSection; activeId: string; locked: boolean }) {
  const { toggleFolded } = useTerminalSidebar();
  return (
    <section data-builtin-section="">
      <button
        type="button"
        className={cn(STRIP_CLASS, !locked && 'hover:text-foreground')}
        aria-expanded={!section.collapsed}
        disabled={locked}
        onClick={() => toggleFolded(section.id)}
      >
        <span className="min-w-0 truncate text-left">{section.name}</span>
        <ChevronRight
          className={cn(
            'size-3 shrink-0 transition-[opacity,transform] duration-150',
            section.collapsed ? 'opacity-100' : 'rotate-90 opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100',
          )}
        />
      </button>
      {section.rows.map((w) => (
        <WorkspaceRow key={w.id} workspace={w} active={w.id === activeId} nested={false} />
      ))}
    </section>
  );
}

/** One project: a header that folds it, then its workspaces. */
function ProjectSection({ section, activeId, locked, image }: { section: SidebarSection; activeId: string; locked: boolean; image?: string }) {
  const { toggleFolded } = useTerminalSidebar();
  return (
    <section className="mt-1 first:mt-0" data-project="" data-collapsed={section.collapsed ? 'true' : 'false'}>
      <button
        type="button"
        className={cn(
          'group mx-2 flex h-7 w-[calc(100%-1rem)] items-center rounded-md pr-1 pl-2 text-left text-[13px] font-medium transition-colors',
          section.holdsActive ? 'bg-fill-selected hover:bg-fill-selected' : 'hover:bg-fill-hover',
        )}
        aria-expanded={!section.collapsed}
        disabled={locked}
        title={section.name}
        data-project-header=""
        onClick={() => toggleFolded(section.id)}
      >
        <span className="flex min-w-0 flex-1 items-center gap-2">
          <span className="flex size-4 shrink-0 items-center justify-center">
            <span className="group-hover:hidden">
              <ProjectAvatar name={section.name} src={image} />
            </span>
            <ChevronRight className={cn('hidden size-4 text-muted-foreground transition-transform group-hover:block', !section.collapsed && 'rotate-90')} />
          </span>
          <span className="truncate">{section.name}</span>
        </span>
        <span className="ml-1 flex size-6 shrink-0 items-center justify-center text-[11px] font-normal tabular-nums text-muted-foreground" data-project-count="">
          {section.count}
        </span>
      </button>
      {section.rows.map((w) => (
        <WorkspaceRow key={w.id} workspace={w} active={w.id === activeId} nested />
      ))}
    </section>
  );
}

function SearchField({ query, onQuery }: { query: string; onQuery(next: string): void }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className="flex h-7 min-w-0 items-center gap-1 rounded-md bg-fill-hover px-2">
      <Search className="size-3 shrink-0 text-muted-foreground" />
      <input
        ref={input}
        type="text"
        value={query}
        placeholder="Search workspaces"
        aria-label="Search workspaces, projects and branches"
        autoComplete="off"
        spellCheck={false}
        data-workspace-search=""
        className="h-6 w-full min-w-0 bg-transparent text-xs font-normal tracking-normal text-foreground normal-case placeholder:text-muted-foreground focus:outline-none"
        onChange={(event) => onQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== 'Escape') return;
          event.preventDefault();
          event.stopPropagation();
          if (query) onQuery('');
          else input.current?.blur();
        }}
      />
      {query && (
        <button
          type="button"
          className="flex size-4 shrink-0 items-center justify-center rounded text-muted-foreground hover:text-foreground"
          aria-label="Clear the search"
          onClick={() => {
            onQuery('');
            input.current?.focus();
          }}
        >
          <X className="size-3" />
        </button>
      )}
    </div>
  );
}

function RefreshButton() {
  const { list, refresh } = useTerminalSidebar();
  const label = list.reading ? 'Reading the workspaces…' : `Refresh the workspaces${list.readAt ? ` (read at ${timeOfDay(new Date(list.readAt).toISOString())})` : ''}`;
  return (
    <Tooltip delayDuration={1000}>
      <TooltipTrigger asChild>
        <button
          type="button"
          className="flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-fill-hover hover:text-foreground"
          aria-label="Refresh the workspaces"
          aria-busy={list.reading}
          data-workspace-refresh=""
          onClick={refresh}
        >
          <RefreshCw className={cn('size-3.5', list.reading && 'animate-spin')} strokeWidth={ICON_STROKE} />
        </button>
      </TooltipTrigger>
      <TooltipContent side="bottom">{label}</TooltipContent>
    </Tooltip>
  );
}

const NOTICE_TONE = { info: 'text-muted-foreground', warn: 'text-amber-400', error: 'text-destructive' } as const;

export function WorkspaceSidebar() {
  const { workspaces, workspace } = useTerminalShell();
  const { list, stats, folded } = useTerminalSidebar();
  const avatars = useProjectAvatars(list.status === 'ready' && !list.reading ? workspaces : null);
  const onShow = useTerminalOnShow();
  const [query, setQuery] = useState('');
  const searching = query.trim() !== '';

  const sections = useMemo(
    () => sidebarSections({ workspaces, query, collapsed: folded, activeId: workspace.id }),
    [workspaces, query, folded, workspace.id],
  );
  const counts = useMemo(() => {
    const listed = workspaces.filter((w) => projectKey(w) !== THIS_MAC_ID);
    return { workspaces: listed.length, projects: new Set(listed.map(projectKey)).size };
  }, [workspaces]);

  // Diff stats for the rows on show, and only while TERMINAL is. Asked again
  // after each read of the list; the loader skips what it still knows.
  useEffect(() => {
    if (!onShow || list.status === 'loading') return;
    stats.want(statRoots(sections));
  }, [onShow, list.status, list.readAt, sections, stats]);

  // The workspace on show stays in view (a remembered one may be far down the list).
  const scroller = useRef<HTMLDivElement>(null);
  useEffect(() => {
    scroller.current?.querySelector('[aria-current="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [workspace.id, list.status]);

  const builtins = sections.find((s) => s.builtin);
  const projects = sections.filter((s) => !s.builtin);
  const notices = listNotices(list, counts.workspaces);
  const summary = listSummary(list, counts);

  return (
    <aside
      className="@container flex h-full min-w-0 flex-col bg-sidebar dark:bg-muted/35"
      data-workspace-sidebar=""
      data-list-status={list.status}
      data-list-source={list.source ?? ''}
    >
      <div className="flex flex-col gap-1 px-2 pt-2 pb-2">
        <div className="flex min-h-7 w-full flex-wrap items-center gap-x-1 pl-2 text-[13px] font-medium text-foreground @max-[185px]:pl-0">
          <Layers className="size-4 shrink-0 text-muted-foreground @max-[185px]:hidden" strokeWidth={ICON_STROKE} />
          <span className="min-w-0 flex-1 truncate text-left">Workspaces</span>
          <span className="flex shrink-0 items-center @max-[150px]:w-full">
            <RefreshButton />
            <SidebarToggle />
          </span>
        </div>
        <SearchField query={query} onQuery={setQuery} />
      </div>

      {notices.map((notice) => (
        <p
          key={notice.text}
          role={notice.tone === 'error' ? 'alert' : 'status'}
          data-list-notice={notice.tone}
          className={cn('shrink-0 cursor-text px-4 pb-2 text-xs leading-snug select-text', NOTICE_TONE[notice.tone])}
        >
          {notice.text}
        </p>
      ))}

      <OverflowFadeContainer
        ref={scroller}
        fadeEdges={['top', 'bottom']}
        className="hide-scrollbar min-h-0 flex-1 overflow-y-auto pb-2"
        data-workspace-list=""
      >
        {builtins && <BuiltinSection section={builtins} activeId={workspace.id} locked={searching} />}
        {projects.length > 0 && (
          <div className={cn(STRIP_CLASS, builtins && 'mt-2')} data-projects-strip="">
            <span className="min-w-0 truncate text-left">Projects</span>
          </div>
        )}
        {projects.map((section) => (
          <ProjectSection key={section.id} section={section} image={avatars?.get(section.id)} activeId={workspace.id} locked={searching} />
        ))}
        {searching && sections.length === 0 && (
          <p className="cursor-text px-4 py-2 text-xs text-muted-foreground select-text" data-no-matches="">
            No workspaces match "{query.trim()}"
          </p>
        )}
      </OverflowFadeContainer>

      {summary && (
        <div className="shrink-0 border-t border-border/60 px-4 py-1.5 text-[11px] text-muted-foreground" data-list-summary="">
          {summary}
        </div>
      )}
    </aside>
  );
}
