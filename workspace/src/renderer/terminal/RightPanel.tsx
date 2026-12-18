/**
 * TERMINAL's right panel: the workspace's git changes and its files, in two
 * tabs. Closed until the toolbar's button opens it; it comes back on the tab
 * it was last on, at the width it last had (panel/panel-prefs.ts).
 *
 *   Changes   the branch, the scope, the totals, one row per changed file;
 *             a click opens the file's diff in the centre  (panel/ChangesTab)
 *   Files     the folder as a tree, listed as folders are opened; a click
 *             opens the file in the centre                   (panel/FilesTab)
 *
 * Everything here is read-only. The changes are refreshed when the panel
 * opens, when the workspace or the scope changes, when the refresh button is
 * pressed, when the window gets the focus back, and every 10 seconds while
 * the panel is on show and the window has the focus (panel/changes-hub.ts
 * keeps two requests for one workspace from overlapping).
 *
 * The header follows Paradev's SidebarHeader and its tab styles
 * (apps/desktop/.../WorkspaceSidebar/components/SidebarHeader and
 * screens/main/components/WorkspaceView/RightSidebar/headerTabStyles, MIT,
 * see THIRD_PARTY_NOTICES.md). Paradev's third tab, Review, needs pull
 * request data this app does not have.
 */
import { Button } from '@superset/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@superset/ui/tooltip';
import { cn } from '@superset/ui/utils';
import { File as FileIcon, GitCompareArrows, RefreshCw, type LucideIcon } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ChangesTab } from './panel/ChangesTab';
import { createRefreshTimer } from './panel/changes-hub';
import { FilesTab } from './panel/FilesTab';
import { PANEL_TABS, type PanelTab } from './panel/panel-prefs';
import { changesHub, panelPrefs, useChanges, usePanelPrefs } from './panel/panel-store';
import { useTerminalOnShow, useTerminalShell } from './shell-context';

const REFRESH_EVERY_MS = 10_000;

const TABS: Record<PanelTab, { label: string; icon: LucideIcon }> = {
  changes: { label: 'Changes', icon: GitCompareArrows },
  files: { label: 'Files', icon: FileIcon },
};

/** Paradev's: below this width per tab the tabs show their icon only; 20px of slack so it does not flicker. */
const COMPACT_TAB_WIDTH = 88;
const COMPACT_SLACK = 20;

function useCompact(tabs: number) {
  const ref = useRef<HTMLDivElement>(null);
  const [compact, setCompact] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const threshold = tabs * COMPACT_TAB_WIDTH;
    const observer = new ResizeObserver(([entry]) => {
      const width = entry?.contentRect.width ?? 0;
      if (width === 0) return;
      setCompact((was) => (was ? width < threshold + COMPACT_SLACK : width < threshold));
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [tabs]);
  return { ref, compact };
}

/** Paradev's `getSidebarHeaderTabButtonClassName({ inverted: true })`: the open tab is a card joined to the body below. */
function tabClassName(isActive: boolean, compact: boolean): string {
  return cn(
    'relative h-full min-w-0 flex-auto shrink-0 justify-center transition-all',
    compact ? 'flex w-10 items-center' : 'flex items-center gap-1.5 px-3 text-xs',
    isActive
      ? 'rounded-t-md border border-border/70 border-b-transparent bg-background text-foreground'
      : 'rounded-t-md border border-transparent border-b-border text-muted-foreground/70 hover:bg-muted/40 hover:text-muted-foreground',
  );
}

export function RightPanel() {
  const { workspace, store } = useTerminalShell();
  const onShow = useTerminalOnShow();
  const prefs = usePanelPrefs();
  const root = workspace.path;
  const scope = prefs.scope;
  const entry = useChanges(root);
  const { ref: tabsRef, compact } = useCompact(PANEL_TABS.length);
  const [refreshSeq, setRefreshSeq] = useState(0);

  // Opening the panel, coming back to TERMINAL, another workspace, another scope: ask.
  useEffect(() => {
    if (!onShow) return;
    changesHub.select(root);
    void changesHub.refresh(root, scope);
    return () => changesHub.select(null);
  }, [root, scope, onShow]);

  // The window getting the focus back, and every 10 s while it has it.
  useEffect(() => {
    if (!onShow) return;
    const refresh = () => void changesHub.refresh(root, scope);
    const timer = createRefreshTimer({ everyMs: REFRESH_EVERY_MS, canRun: () => document.hasFocus(), run: refresh });
    timer.start();
    window.addEventListener('focus', refresh);
    return () => {
      timer.stop();
      window.removeEventListener('focus', refresh);
    };
  }, [root, scope, onShow]);

  const refreshNow = useCallback(() => {
    void changesHub.refresh(root, scope, { manual: true });
    setRefreshSeq((n) => n + 1);
  }, [root, scope]);

  const changes = entry?.changes && entry.changes.ok && entry.changes.isRepo ? entry.changes : null;
  const loading = entry?.loading === true;

  return (
    <aside
      className="isolate flex h-full w-full min-h-0 min-w-0 flex-col overflow-hidden bg-background"
      data-right-panel=""
      data-workspace-id={workspace.id}
      data-panel-tab={prefs.tab}
    >
      <div className="flex h-10 shrink-0 items-stretch bg-muted/45 shadow-[inset_0_-1px_0_var(--border)] dark:bg-muted/35" data-right-panel-header="">
        <div ref={tabsRef} role="tablist" className="flex h-full min-w-0 flex-1 items-center overflow-hidden pt-1 pl-1">
          {PANEL_TABS.map((id) => {
            const { label, icon: Icon } = TABS[id];
            const isActive = prefs.tab === id;
            const badge = id === 'changes' && changes && changes.totals.files > 0 ? changes.totals.files : null;
            return (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={isActive}
                aria-label={label}
                title={compact ? label : undefined}
                data-panel-tab-button={id}
                onClick={() => panelPrefs.set({ tab: id })}
                className={tabClassName(isActive, compact)}
              >
                <Icon className="size-3 shrink-0" />
                {!compact && <span className="truncate">{label}</span>}
                {badge !== null && !compact && (
                  <span
                    className={cn(
                      'shrink-0 rounded-full bg-muted px-1.5 text-[10px] font-medium leading-4 tabular-nums text-muted-foreground',
                      isActive && 'bg-muted/80 text-foreground',
                    )}
                    data-panel-tab-badge=""
                  >
                    {badge.toLocaleString('en-US')}
                  </span>
                )}
              </button>
            );
          })}
        </div>
        <div className="flex h-10 shrink-0 items-center gap-0.5 pr-2 pl-1">
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                className="size-7 text-muted-foreground hover:text-foreground"
                aria-label="Refresh"
                data-right-panel-refresh=""
                data-refreshing={loading ? '' : undefined}
                onClick={refreshNow}
              >
                <RefreshCw className={cn('size-3.5', loading && 'animate-spin')} />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom">Refresh</TooltipContent>
          </Tooltip>
        </div>
      </div>

      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden" role="tabpanel">
        {prefs.tab === 'changes' ? (
          <ChangesTab root={root} entry={entry} store={store} onRetry={refreshNow} />
        ) : (
          <FilesTab root={root} entry={entry} store={store} refreshSeq={refreshSeq} />
        )}
      </div>
    </aside>
  );
}
