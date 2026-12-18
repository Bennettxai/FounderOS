/**
 * TERMINAL: Paradev's workspace screen, built on its own pane engine and UI
 * kit (src/vendor/paradev). Three regions side by side, resizable:
 *
 *   left     the workspaces (WorkspaceSidebar): Home, the FounderOS repo and
 *            your Paradev workspaces. It collapses to nothing.
 *   centre   a toolbar, then Paradev's <Workspace>: its tab bar, our presets
 *            bar under it, and the split panes
 *   right    a panel that starts closed (RightPanel), opened from the toolbar:
 *            the workspace's changes and files, which open in the centre as
 *            diff and file panes
 *
 * Each workspace has its own pane store (workspace-stores.ts). Picking a
 * workspace swaps the store the centre shows, and its terminals start in its
 * folder; the other workspaces' terminals stay alive off screen
 * (terminal-runtime.ts) and are where they were when you come back. A
 * terminal ends when its pane leaves its store: the pane was closed, or its
 * tab was. Keeping sessions across app restarts is phase 2.
 *
 * The workspace on show, the projects folded shut and the sidebar's width
 * are remembered between launches (sidebar-prefs.ts); whether the sidebar
 * shows is the app's `layer` (shell/nav.ts). A remembered workspace is waited for until the list
 * has answered, so its shell is the first one opened, not Home's.
 *
 * The app menu's terminal commands arrive as `command` and are run on the
 * workspace on show (commands.ts).
 */
import { Workspace as PaneWorkspace, type Tab } from '@superset/panes';
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from '@superset/ui/resizable';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ComponentRef } from 'react';
import type { AppConfig } from '../../shared/channels';
import type { PresetId } from '../../shared/presets';
import { ParadevRoot } from '../paradev/ParadevRoot';
import { AddTabMenu } from './AddTabMenu';
import { openPreset, runTerminalCommand, type TerminalCommand } from './commands';
import { paneContextMenuActions, paneHeaderActions } from './pane-actions';
import type { PaneData } from './pane-data';
import { PANE_REGISTRY } from './pane-registry';
import { isPreviewTab, pinTab } from './panel/open-panes';
import { clampPanelWidth, PANEL_DEFAULT_WIDTH, PANEL_MAX_WIDTH, PANEL_MIN_WIDTH } from './panel/panel-prefs';
import { panelPrefs } from './panel/panel-store';
import { PresetsBar } from './PresetsBar';
import { RightPanel } from './RightPanel';
import { TerminalOnShowContext, TerminalShellContext, type TerminalShell } from './shell-context';
import { TerminalSidebarContext, type TerminalSidebar } from './sidebar-context';
import { hasOpenPanes } from './sidebar-model';
import { sharedSidebarPrefs, SIDEBAR_WIDTH, toggled } from './sidebar-prefs';
import { sharedStatLoader } from './stat-loader';
import { terminalSignals } from './terminal-runtime';
import { sharedNotices } from './workspace-actions';
import { sharedWorkspaceList, useWorkspaceListState, useWorkspaceRereads, useWorkspaces } from './workspace-list';
import type { WorkspaceStores } from './workspace-stores';
import { WorkspaceEmptyState } from './WorkspaceEmptyState';
import { WorkspaceNotices } from './WorkspaceNotices';
import { WorkspaceSidebar } from './WorkspaceSidebar';
import { WorkspaceToolbar } from './WorkspaceToolbar';
import { canOpen, pickWorkspace, type Workspace } from './workspaces';

export type { TerminalCommand } from './commands';

/** Hidden tabs of view-only panes (`keepAlive` in the registry) that stay mounted, as in Paradev. */
const KEPT_TABS = 2;

/** "ended" beside a tab's title once every terminal in it has exited. */
function TabEnded({ tab }: { tab: Tab<PaneData> }) {
  const ids = useMemo(() => Object.keys(tab.panes), [tab.panes]);
  const ended = useSyncExternalStore(terminalSignals.subscribeAll, () => terminalSignals.allEnded(ids));
  return ended ? <span className="shrink-0 text-[10px] text-muted-foreground/70">ended</span> : null;
}

/** Whether a workspace has panes open in this app. */
const hasPanes = (stores: WorkspaceStores, workspaceId: string): boolean => hasOpenPanes(stores.peek(workspaceId)?.getState().tabs);

/** A folder whose diff stat can be asked for: a listed checkout that is there. */
const hasStat = (workspace: Workspace): boolean => workspace.cwd !== 'home' && workspace.exists !== false;

export function TerminalTab({
  stores,
  config,
  active,
  command,
  layer,
  onLayer,
  onSettings,
}: {
  stores: WorkspaceStores;
  config: AppConfig;
  active: boolean;
  command: TerminalCommand | null;
  /** Whether the workspaces sidebar (TERMINAL's layer of the sidebar) shows; the app owns it (shell/nav.ts). */
  layer: boolean;
  onLayer(shown: boolean): void;
  onSettings(): void;
}) {
  const [prefs] = useState(sharedSidebarPrefs);
  const [stats] = useState(sharedStatLoader);
  const [notices] = useState(sharedNotices);

  // The list of workspaces, kept fresh. A workspace it stops listing stays
  // for as long as it has panes open here.
  const list = sharedWorkspaceList(config);
  const workspaces = useWorkspaces(config);
  const listState = useWorkspaceListState(list);
  useWorkspaceRereads(list, active);
  const listed = listState.status !== 'loading';

  const [selected, setSelected] = useState<string | null>(() => prefs.get().selected);
  const selectWorkspace = useCallback(
    (id: string) => {
      setSelected(id);
      prefs.set({ selected: id });
    },
    [prefs],
  );
  // A remembered workspace the list has not named yet: wait for the list
  // rather than open a shell in Home that nobody asked for.
  const waiting = !listed && selected !== null && !workspaces.some((w) => w.id === selected);
  const workspace = waiting ? null : pickWorkspace(workspaces, selected, (w) => canOpen(w, hasPanes(stores, w.id)));
  const handled = useRef(0);
  const newCommand = command?.type === 'new' && command.seq > handled.current;
  const store = useMemo(() => workspace ? stores.storeFor(workspace, { newCommand }) : null, [stores, workspace, newCommand]);

  // The diff stat of the workspace on show is read again when it is picked,
  // and by the refresh button.
  const statRoot = workspace && hasStat(workspace) && listed ? workspace.path : null;
  useEffect(() => {
    if (statRoot) stats.refresh(statRoot);
  }, [stats, statRoot]);
  const refresh = useCallback(() => {
    void list.read('manual');
    if (statRoot) stats.refresh(statRoot);
  }, [list, stats, statRoot]);

  // The sidebar collapses to nothing; the button that brings it back moves to the toolbar.
  const sidebarPanel = useRef<ComponentRef<typeof ResizablePanel>>(null);
  const [sidebarHidden, setSidebarHidden] = useState(!layer);
  const toggleSidebar = useCallback(() => {
    const panel = sidebarPanel.current;
    if (!panel) return;
    if (panel.isCollapsed()) panel.expand(prefs.get().width ?? SIDEBAR_WIDTH.initial);
    else panel.collapse();
  }, [prefs]);
  const sidebarShown = useCallback(
    (shown: boolean) => {
      setSidebarHidden(!shown);
      onLayer(shown);
    },
    [onLayer],
  );
  // Its width is saved once a drag has come to rest, not on every pixel of it.
  const widthTimer = useRef<number | null>(null);
  const saveSidebarWidth = useCallback(
    (size: number) => {
      if (size < SIDEBAR_WIDTH.min) return; // collapsed, or on its way there
      if (widthTimer.current !== null) window.clearTimeout(widthTimer.current);
      widthTimer.current = window.setTimeout(() => {
        widthTimer.current = null;
        prefs.set({ width: Math.round(size * 100) / 100 });
      }, 300);
    },
    [prefs],
  );
  useEffect(
    () => () => {
      if (widthTimer.current !== null) window.clearTimeout(widthTimer.current);
    },
    [],
  );

  const [folded, setFolded] = useState<readonly string[]>(() => prefs.get().collapsed);
  const toggleFolded = useCallback(
    (sectionId: string) => setFolded(prefs.set({ collapsed: toggled(prefs.get().collapsed, sectionId) }).collapsed),
    [prefs],
  );

  // The right panel starts closed; the toolbar's button opens and closes it.
  // It opens at the width it was last dragged to (panel/panel-prefs.ts).
  const rightPanel = useRef<ComponentRef<typeof ResizablePanel>>(null);
  const [rightPanelOpen, setRightPanelOpen] = useState(false);
  const toggleRightPanel = useCallback(() => {
    const panel = rightPanel.current;
    if (!panel) return;
    if (panel.isCollapsed()) panel.resize(panelPrefs.get().width ?? PANEL_DEFAULT_WIDTH);
    else panel.collapse();
  }, []);
  const rememberRightPanelWidth = useCallback((size: number) => {
    const width = clampPanelWidth(Math.round(size * 10) / 10);
    // 0 is the panel closing, not a width to come back to.
    if (size >= PANEL_MIN_WIDTH && width !== null) panelPrefs.set({ width });
  }, []);

  // A pending New command supplies the first shell itself, even on first mount.
  useEffect(() => {
    if (!command || command.seq <= handled.current || !workspace || !store) return;
    handled.current = command.seq;
    runTerminalCommand(store, command.type, workspace.cwd);
  }, [command, workspace, store]);

  const cwd = workspace?.cwd ?? 'home';
  const paneActions = useMemo(() => paneHeaderActions(cwd), [cwd]);
  const contextMenuActions = useMemo(() => paneContextMenuActions(cwd, PANE_REGISTRY), [cwd]);

  // The smoke run never starts an agent (main refuses both, too).
  const presetDisabled = useCallback((preset: PresetId) => config.smoke && preset !== 'shell', [config.smoke]);
  const open = useCallback(
    (preset: PresetId, target: 'tab' | 'split' = 'tab') => {
      if (store) openPreset(store, preset, cwd, target);
    },
    [store, cwd],
  );

  const shell = useMemo<TerminalShell | null>(
    () =>
      workspace && store
        ? {
            config,
            workspaces,
            workspace,
            store,
            stores,
            selectWorkspace,
            rightPanelOpen,
            toggleRightPanel,
          }
        : null,
    [config, workspaces, workspace, store, stores, selectWorkspace, rightPanelOpen, toggleRightPanel],
  );

  const sidebar = useMemo<TerminalSidebar>(
    () => ({ list: listState, refresh, stats, notices, folded, toggleFolded, hidden: sidebarHidden, toggleHidden: toggleSidebar }),
    [listState, refresh, stats, notices, folded, toggleFolded, sidebarHidden, toggleSidebar],
  );

  // What the panel starts at is read once; from then on the panel owns its size.
  const [sidebarStart] = useState(() => (layer ? (prefs.get().width ?? SIDEBAR_WIDTH.initial) : 0));
  // The main sidebar folds and shows this layer too: the panel follows, once it is up and on show.
  const panelUp = shell !== null;
  useEffect(() => {
    const panel = sidebarPanel.current;
    if (!active || !panel || panel.isCollapsed() === !layer) return;
    if (layer) panel.expand(prefs.get().width ?? SIDEBAR_WIDTH.initial);
    else panel.collapse();
  }, [active, layer, panelUp, prefs]);

  if (!shell || !workspace || !store) {
    // Not inside Paradev's root (only one may be mounted), so styled by hand.
    return waiting ? (
      <div data-workspaces-waiting="" style={{ display: 'grid', placeItems: 'center', height: '100%', fontSize: 12, opacity: 0.6 }}>
        Loading workspaces…
      </div>
    ) : null;
  }

  const screen = (
    <TerminalOnShowContext.Provider value={active}>
      <TerminalShellContext.Provider value={shell}>
        <ParadevRoot className="relative h-full w-full">
          <ResizablePanelGroup direction="horizontal" className="h-full w-full">
            <ResizablePanel
              id="terminal-sidebar"
              order={1}
              ref={sidebarPanel}
              collapsible
              collapsedSize={0}
              defaultSize={sidebarStart}
              minSize={SIDEBAR_WIDTH.min}
              maxSize={SIDEBAR_WIDTH.max}
              onCollapse={() => sidebarShown(false)}
              onExpand={() => sidebarShown(true)}
              onResize={saveSidebarWidth}
            >
              {!sidebarHidden && <WorkspaceSidebar />}
            </ResizablePanel>
            <ResizableHandle hitAreaSize="large" className={sidebarHidden ? 'hidden' : undefined} />
            <ResizablePanel id="terminal-centre" order={2} minSize={30}>
              <div className="flex h-full min-h-0 min-w-0 flex-col" data-pane-area="center" data-workspace-id={workspace.id}>
                <WorkspaceToolbar />
                <PaneWorkspace<PaneData>
                  key={workspace.id}
                  className="min-h-0 flex-1"
                  store={store}
                  registry={PANE_REGISTRY}
                  keepAliveTabs={KEPT_TABS}
                  isPreviewTab={isPreviewTab}
                  onTabClick={(tab) => pinTab(store, tab)}
                  paneActions={paneActions}
                  contextMenuActions={contextMenuActions}
                  renderTabAccessory={(tab) => <TabEnded tab={tab} />}
                  renderBelowTabBar={() => <PresetsBar disabled={presetDisabled} onOpen={open} onSettings={onSettings} />}
                  renderAddTabMenu={({ runAfterClose }) => (
                    <AddTabMenu
                      runAfterClose={runAfterClose}
                      onOpen={open}
                      disabled={presetDisabled}
                    />
                  )}
                  renderEmptyState={() => <WorkspaceEmptyState onOpen={open} disabled={presetDisabled} />}
                />
              </div>
            </ResizablePanel>
            <ResizableHandle hitAreaSize="large" className={rightPanelOpen ? undefined : 'hidden'} />
            <ResizablePanel
              id="terminal-right"
              order={3}
              ref={rightPanel}
              collapsible
              collapsedSize={0}
              defaultSize={0}
              minSize={PANEL_MIN_WIDTH}
              maxSize={PANEL_MAX_WIDTH}
              onResize={rememberRightPanelWidth}
              onCollapse={() => setRightPanelOpen(false)}
              onExpand={() => setRightPanelOpen(true)}
            >
              {rightPanelOpen && <RightPanel />}
            </ResizablePanel>
          </ResizablePanelGroup>
          <WorkspaceNotices store={notices} />
        </ParadevRoot>
      </TerminalShellContext.Provider>
    </TerminalOnShowContext.Provider>
  );
  // What the sidebar and the toolbar share besides the shell.
  return <TerminalSidebarContext.Provider value={sidebar}>{screen}</TerminalSidebarContext.Provider>;
}
