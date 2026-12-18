/**
 * The Changes tab of the right panel: the branch line, the scope and the
 * totals, then one row per changed file. A click opens the file's diff in the
 * centre as a preview; a double click keeps it. Read-only: there is nothing
 * to stage, commit or discard here.
 *
 * Markup and class names follow Paradev's (MIT, see THIRD_PARTY_NOTICES.md):
 *   apps/desktop/.../WorkspaceSidebar/hooks/useChangesTab (ChangesToolbar,
 *   ChangesTabContent, ViewModeToggle), .../components/ChangesScopeControl,
 *   and _dashboard/components/ChangedFileRow, ChangedFileFolderList.
 * The data is ours: main's `git.summary` and `git.changes` through
 * changes-hub.ts, worded by changes-model.ts.
 */
import { Button } from '@superset/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from '@superset/ui/dropdown-menu';
import { Tooltip, TooltipContent, TooltipTrigger } from '@superset/ui/tooltip';
import { cn } from '@superset/ui/utils';
import { ChevronDown, ChevronRight, CircleAlert, File as FileIcon, Folder, FolderGit2, GitBranch, List, Loader2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useStore } from 'zustand';
import type { ChangedFile, GitScope } from '../../../shared/workspace-data';
import type { PaneStore } from '../commands';
import { isDiffPane } from '../pane-data';
import type { ChangesEntry } from './changes-hub';
import { changesView, filesLabel, type ChangesView } from './changes-model';
import { DiffStat, StatusMark, TotalsStat } from './marks';
import { openDiffPane } from './open-panes';
import type { ChangesLayout } from './panel-prefs';
import { panelPrefs, usePanelPrefs } from './panel-store';
import { groupFilesByFolder, renameSourceLabel, splitPath } from './paths';

const SCOPE_LABELS: Record<GitScope, string> = { all: 'All changes', uncommitted: 'Uncommitted' };
const SCOPE_HINTS: Record<GitScope, string> = {
  all: 'Everything this branch changed since it left the base branch, committed or not',
  uncommitted: 'What differs from the last commit',
};

/** Rows drawn at first, and added by "Show more": every row is in the page, none are recycled. */
const ROW_STEP = 300;

const count = (n: number): string => n.toLocaleString('en-US');

function Centered({ children, state }: { children: React.ReactNode; state: string }) {
  return (
    <div className="flex h-full min-h-0 flex-1 flex-col items-center justify-center gap-2 px-6 text-center text-sm text-muted-foreground" data-changes-state={state}>
      {children}
    </div>
  );
}

function ScopeControl({ scope }: { scope: GitScope }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          data-changes-scope={scope}
          className="flex h-6 min-w-0 shrink items-center gap-1 rounded-md px-1.5 text-xs text-foreground transition-colors hover:bg-fill-hover data-[state=open]:bg-fill-hover"
        >
          <span className="truncate">{SCOPE_LABELS[scope]}</span>
          <ChevronDown className="size-3 shrink-0 text-muted-foreground" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-72">
        <DropdownMenuRadioGroup value={scope} onValueChange={(next) => panelPrefs.set({ scope: next as GitScope })}>
          {(['all', 'uncommitted'] as const).map((s) => (
            <DropdownMenuRadioItem key={s} value={s} className="items-start" data-changes-scope-option={s}>
              <span className="flex flex-col gap-0.5">
                <span>{SCOPE_LABELS[s]}</span>
                <span className="text-xs text-muted-foreground">{SCOPE_HINTS[s]}</span>
              </span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function LayoutToggle({ layout }: { layout: ChangesLayout }) {
  const next: ChangesLayout = layout === 'list' ? 'folders' : 'list';
  const label = next === 'folders' ? 'Group by folder' : 'Show as a list';
  const Icon = next === 'folders' ? Folder : List;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="size-7 text-muted-foreground hover:text-foreground"
          aria-label={label}
          data-changes-layout={layout}
          onClick={() => panelPrefs.set({ layout: next })}
        >
          <Icon className="size-3.5" />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom">{label}</TooltipContent>
    </Tooltip>
  );
}

function FileRow({ file, showDir, indent, selected, onOpen }: { file: ChangedFile; showDir: boolean; indent: boolean; selected: boolean; onOpen(file: ChangedFile, pin: boolean): void }) {
  const { dir, name } = splitPath(file.path);
  const renamed = file.status === 'renamed' && file.oldPath !== undefined && file.oldPath !== file.path;
  return (
    <button
      type="button"
      title={renamed ? `${file.oldPath} → ${file.path}` : file.path}
      data-changed-file=""
      data-status={file.status}
      data-selected={selected ? '' : undefined}
      onClick={() => onOpen(file, false)}
      onDoubleClick={() => onOpen(file, true)}
      className={cn('flex w-full items-center gap-1.5 py-1 pr-3 text-left text-xs hover:bg-accent/50', indent ? 'pl-7' : 'pl-3', selected && 'bg-accent/70')}
    >
      <FileIcon className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="flex min-w-0 flex-1 items-baseline overflow-hidden">
        {showDir && dir && <span className="truncate text-muted-foreground">{dir}</span>}
        {renamed && (
          <>
            <span className="min-w-8 truncate text-muted-foreground" dir="rtl">
              <span dir="ltr">{renameSourceLabel(file.path, file.oldPath ?? file.path)}</span>
            </span>
            <span className="shrink-0 px-1 text-muted-foreground">→</span>
          </>
        )}
        <span className={cn('shrink-0 truncate font-medium text-foreground', renamed ? 'max-w-[calc(100%-3.25rem)]' : 'max-w-full')}>{name}</span>
      </span>
      <span className="ml-auto flex shrink-0 items-center gap-1.5">
        <span className="text-[10px] text-muted-foreground">
          {file.counted ? (
            <DiffStat additions={file.additions} deletions={file.deletions} />
          ) : (
            <span title={file.binary ? 'A binary file: its lines are not counted' : 'Too large: its lines are not counted'}>{file.binary ? 'binary' : 'not counted'}</span>
          )}
        </span>
        <StatusMark status={file.status} />
      </span>
    </button>
  );
}

function FolderRow({ folder, files, open, onToggle }: { folder: string; files: number; open: boolean; onToggle(): void }) {
  return (
    <button
      type="button"
      title={folder || 'The top level'}
      data-changed-folder=""
      onClick={onToggle}
      className="flex w-full items-center gap-1.5 py-1 pr-3 pl-3 text-left text-xs text-muted-foreground hover:bg-accent/30"
    >
      <ChevronRight className={cn('size-3 shrink-0 transition-transform', open && 'rotate-90')} />
      <Folder className="size-3.5 shrink-0" />
      <span className="min-w-0 flex-1 truncate" dir="rtl">
        <span dir="ltr">{folder || './'}</span>
      </span>
      <span className="ml-auto shrink-0 text-[11px] tabular-nums">{files}</span>
    </button>
  );
}

type Ready = Extract<ChangesView, { kind: 'ready' }>;

function FileList({ view, layout, root, store }: { view: Ready; layout: ChangesLayout; root: string; store: PaneStore }) {
  const [shown, setShown] = useState(ROW_STEP);
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());

  // The row whose diff is on show in the centre.
  const selected = useStore(store, (state) => {
    const tab = state.tabs.find((t) => t.id === state.activeTabId);
    if (!tab) return null;
    const active = tab.activePaneId ? tab.panes[tab.activePaneId] : undefined;
    const pane = active && isDiffPane(active) ? active : Object.values(tab.panes).find(isDiffPane);
    return pane && isDiffPane(pane) && pane.data.root === root && pane.data.scope === view.scope ? pane.data.path : null;
  });

  const open = (file: ChangedFile, pin: boolean) => {
    openDiffPane(store, { root, path: file.path, oldPath: file.oldPath ?? null, scope: view.scope }, { pin });
  };

  const files = view.files.slice(0, shown);
  const groups = useMemo(() => (layout === 'folders' ? groupFilesByFolder(files) : []), [layout, files]);
  const toggle = (folder: string) =>
    setClosed((before) => {
      const next = new Set(before);
      if (!next.delete(folder)) next.add(folder);
      return next;
    });

  return (
    <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden pb-2" data-changes-list="" data-layout={layout}>
      {layout === 'list'
        ? files.map((file) => <FileRow key={file.path} file={file} showDir indent={false} selected={file.path === selected} onOpen={open} />)
        : groups.map((group) => (
            <div key={group.folder}>
              <FolderRow folder={group.folder} files={group.files.length} open={!closed.has(group.folder)} onToggle={() => toggle(group.folder)} />
              {!closed.has(group.folder) &&
                group.files.map((file) => <FileRow key={file.path} file={file} showDir={false} indent selected={file.path === selected} onOpen={open} />)}
            </div>
          ))}
      {view.files.length > shown && (
        <div className="px-3 pt-2">
          <Button variant="outline" size="xs" data-changes-more="" onClick={() => setShown((n) => n + ROW_STEP)}>
            Show {count(Math.min(ROW_STEP, view.files.length - shown))} more
          </Button>
        </div>
      )}
    </div>
  );
}

function ReadyView({ view, root, store, stale, onRetry }: { view: Ready; root: string; store: PaneStore; stale: string | null; onRetry(): void }) {
  const prefs = usePanelPrefs();
  return (
    <div className="flex h-full min-h-0 flex-col" data-changes-state={view.files.length === 0 ? 'empty' : 'list'} data-changes-files={view.totals.files} data-changes-for={view.scope}>
      <div className="shrink-0 pt-1">
        {view.branch && (
          <div className="flex min-w-0 items-center gap-1 overflow-hidden py-1 pr-2 pl-3 text-xs" data-changes-branch="">
            <GitBranch className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="min-w-0 truncate font-medium text-foreground" title={view.branch.detached ? `Detached at ${view.branch.branch}` : view.branch.branch}>
              {view.branch.detached ? `detached at ${view.branch.branch}` : view.branch.branch}
            </span>
            {view.branch.from && (
              <>
                <span className="shrink-0 text-muted-foreground">from</span>
                <span className="min-w-0 truncate text-muted-foreground" title={view.branch.from}>
                  {view.branch.from}
                </span>
              </>
            )}
          </div>
        )}
        <div className="flex min-w-0 items-center gap-1 overflow-hidden py-1 pr-1 pl-1.5 text-xs" data-changes-toolbar="">
          <ScopeControl scope={prefs.scope} />
          <div className="ml-auto flex shrink-0 items-center gap-1.5 pl-1 text-muted-foreground" data-changes-totals="">
            <span className="tabular-nums">{filesLabel(view.totals.files)}</span>
            {(view.totals.additions > 0 || view.totals.deletions > 0) && <TotalsStat additions={view.totals.additions} deletions={view.totals.deletions} />}
          </div>
          <LayoutToggle layout={prefs.layout} />
        </div>
        {(view.note || view.truncated || view.uncounted > 0 || stale) && (
          <div className="flex flex-col gap-1 border-y border-border bg-muted/30 px-3 py-1.5 text-[11px] leading-4 text-muted-foreground" data-changes-notes="">
            {stale && (
              <span className="flex items-center gap-1.5 text-foreground" data-changes-stale="">
                <CircleAlert className="size-3 shrink-0" />
                <span className="min-w-0 flex-1">The last refresh failed: {stale}</span>
                <Button variant="outline" size="xs" className="h-5 px-1.5 text-[11px]" onClick={onRetry}>
                  Retry
                </Button>
              </span>
            )}
            {view.note && <span data-changes-note="">{view.note}</span>}
            {view.truncated && (
              <span data-changes-truncated="">
                Showing the first {count(view.truncated.shown)} of {count(view.truncated.total)} changed files.
              </span>
            )}
            {view.uncounted > 0 && (
              <span data-changes-uncounted="">
                Lines not counted for {count(view.uncounted)} {view.uncounted === 1 ? 'file' : 'files'} (binary or too large): the totals leave {view.uncounted === 1 ? 'it' : 'them'} out.
              </span>
            )}
          </div>
        )}
      </div>
      {view.files.length === 0 ? (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 px-6 text-center text-sm text-muted-foreground" data-changes-empty="">
          <span>No changes</span>
          <span className="text-xs text-muted-foreground/70">
            {view.scope === 'uncommitted' || !view.branch?.from ? 'Nothing differs from the last commit.' : `Nothing differs from ${view.branch.from}.`}
          </span>
        </div>
      ) : (
        <FileList key={`${root}\n${view.scope}`} view={view} layout={prefs.layout} root={root} store={store} />
      )}
    </div>
  );
}

export function ChangesTab({ root, entry, store, onRetry }: { root: string; entry: ChangesEntry | null; store: PaneStore; onRetry(): void }) {
  const view = changesView({ summary: entry?.summary ?? null, changes: entry?.changes ?? null, error: entry?.error ?? null });

  if (view.kind === 'loading') {
    return (
      <Centered state="loading">
        <span className="flex items-center gap-2">
          <Loader2 className="size-3.5 animate-spin" />
          Loading changes...
        </span>
      </Centered>
    );
  }
  if (view.kind === 'not-repo') {
    return (
      <Centered state="not-repo">
        <FolderGit2 className="size-5" />
        <span>Not a git repository</span>
        <span className="text-xs text-muted-foreground/70">{view.reason}</span>
      </Centered>
    );
  }
  if (view.kind === 'error') {
    return (
      <Centered state="error">
        <CircleAlert className="size-5" />
        <span>Unable to load git status</span>
        <span className="cursor-text select-text text-xs text-muted-foreground/70">{view.message}</span>
        <Button variant="outline" size="xs" onClick={onRetry} disabled={entry?.loading === true}>
          Retry
        </Button>
      </Centered>
    );
  }
  // A list is on show; if the refresh after it threw, say so above it.
  return <ReadyView view={view} root={root} store={store} stale={entry?.error ?? null} onRetry={onRetry} />;
}
