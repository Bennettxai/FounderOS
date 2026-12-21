/**
 * BUILD: the Space. A canvas of live cards (the chat with Claude, terminals
 * running claude or codex, FounderOS pages sent over from Apps, the agents
 * board), its layer of the sidebar that adds them, floating view controls,
 * and a bar at the bottom to talk to Claude from anywhere on the canvas.
 */
import { Columns3, PanelLeft, PanelsTopLeft } from 'lucide-react';
import { Activity, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { AppConfig, OrgResult } from '../../shared/channels';
import { founderos, isMac } from '../api';
import { useSidebarEdge } from '../shell/SidebarEdge';
import { useMachines } from '../machines/Machines';
import { ConductorDock } from '../space/ConductorDock';
import { SpaceCanvas } from '../space/SpaceCanvas';
import { AgentsTab } from '../space/AgentsTab';
import { AgentViews } from '../space/AgentViews';
import { ACTIVE_ORG_MS } from '../space/agent-map';
import { agentSources } from '../space/agent-projects';
import { SpaceHud } from '../space/SpaceHud';
import { SpaceSidebar } from '../space/SpaceSidebar';
import { CanvasPicker } from '../space/CanvasPicker';
import { canvasId, canvasList, chooseCanvas, createCanvas, destinationFor, editCanvas, removeCanvas, renameCanvas, stackPlan } from '../space/project-canvases';
import { TerminalArea } from '../terminal/TerminalArea';
import type { TerminalCommand } from '../terminal/commands';
import type { PresetId } from '../../shared/presets';
import type { Workspace } from '../terminal/workspaces';
import type { WorkspaceStores } from '../terminal/workspace-stores';
import { disposeTerminal, focusTerminal, terminalScreen, zoomTerminal } from '../terminal/terminal-runtime';
import { useSessions, type Devices, type SessionFeed } from '../space/use-sessions';
import { MAX_PINNED, nextPane, sessionLabel, togglePinned, type BuildSession } from '../space/sessions';
import { TerminalStack, TerminalTools } from '../space/TerminalStack';
import { redact } from '../space/terminal-screen';
import { canvasLayout, canvasTabs, canTab, isExternalPane, remoteHost, MAX_TILES, stepZoom, type Point, type TabDrop, type TileSpec } from '../space/space-model';
import type { FailedOrg, OkOrg, OrgFeed } from '../space/tiles/AgentsBoard';
import { guessSize, useSpace } from '../space/use-space';
import { zoomAt } from './viewport';
import { useChat } from './use-chat';
import { ChatPanel } from './ChatPanel';

const REFRESH_MS = 60_000;

function useOrg(baseUrl: string, reloadSeq: number, mapVisible: boolean): OrgFeed {
  // `data` is the last good read; `error` the latest failure. Both can be set:
  // the board then keeps the last good read and says it is stale.
  const [data, setData] = useState<OkOrg | null>(null);
  const [error, setError] = useState<FailedOrg | null>(null);
  const [loading, setLoading] = useState(true);
  const inFlight = useRef(false);

  const refresh = useCallback(async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setLoading(true);
    try {
      const r: OrgResult = await founderos.org();
      if (r.ok) {
        setData(r);
        setError(null);
      } else {
        setError(r);
      }
    } catch (err) {
      setError({
        ok: false,
        reason: 'unreachable',
        message: String(err),
        url: baseUrl,
        fetchedAt: new Date().toISOString(),
      });
    } finally {
      inFlight.current = false;
      setLoading(false);
    }
  }, [baseUrl]);

  useEffect(() => {
    const tick = () => { if (!document.hidden) void refresh(); };
    tick();
    const timer = setInterval(tick, mapVisible ? ACTIVE_ORG_MS : REFRESH_MS);
    document.addEventListener('visibilitychange', tick);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', tick); };
  }, [refresh, mapVisible]);

  useEffect(() => {
    if (reloadSeq > 0) void refresh();
  }, [reloadSeq, refresh]);

  return { data, error, loading, refresh: () => void refresh() };
}

export type BuildCommand = { step: 'next' | 'previous' | 'plugin-shell'; seq: number };

export function BuildTab({
  devices,
  stores,
  command,
  terminal,
  onPlugins,
  agentsOpen,
  agentNav,
  onShowBuild,
  onGraph,
  config,
  active,
  reloadSeq,
  layer,
  onLayer,
  card,
}: {
  devices: Devices;
  stores: WorkspaceStores;
  command: BuildCommand | null;
  terminal: { active: boolean; command: TerminalCommand | null; onSettings(): void } | null;
  onPlugins(): void;
  agentsOpen: boolean;
  agentNav: import('../space/AgentsTab').AgentNav;
  onShowBuild(): void;
  onGraph(): void;
  config: AppConfig;
  active: boolean;
  reloadSeq: number;
  /** Whether BUILD's layer of the sidebar shows; the app owns it (shell/nav.ts). */
  layer: boolean;
  onLayer(shown: boolean): void;
  /** A card asked for from another screen; `seq` grows with every ask. */
  card: { spec: TileSpec; seq: number; at?: Point } | null;
}) {
  const host = devices.selected?.id ?? '';
  const { book, setBook, page, dispatch } = useSpace(host);
  const source = page.space;
  const [size, onSize] = useState(guessSize);
  const space = canvasLayout(source, size);
  const chat = useChat(config);
  const area = useRef<HTMLDivElement>(null);
  const mapVisible = agentsOpen || (active && !space.columns &&
    space.tiles.some(t => t.kind === 'agents' && (!space.expandedId || space.expandedId === t.id)));
  const org = useOrg(config.baseUrl, reloadSeq, mapVisible);
  const local = useSessions(config, active || mapVisible || !!terminal?.active, stores, mapVisible);
  const feed: SessionFeed = devices.remote ?? local;
  const items = canvasList(book, host, feed.workspaces, feed.sessions);
  const selected = items.find(c => c.id === page.id);
  const picker = {
    items, current: page.id,
    onSelect(id: string) {
      const choice = items.find(c => c.id === id);
      if (choice) setBook(b => chooseCanvas(b, host, choice, feed.sessions, feed.workspaces, size));
    },
    onCreate(name: string) {
      const id = 'custom:' + crypto.randomUUID();
      setBook(b => createCanvas(b, host, id, name));
    },
    onRename(id: string, name: string) { setBook(b => renameCanvas(b, id, name)); },
    onDelete(id: string) { setBook(b => removeCanvas(b, id)); },
  };
  const byId = new Map([...local.byId, ...devices.byId]);
  const agents = agentSources(local, devices.remote);
  const currentAgents = agents.error ? [] : agents.sessions;
  const lastStack = useRef<string[]>([]);
  const pinned = space.stack?.ids ?? [];
  const [sideFocus, setSideFocus] = useState<string | null>(null);
  const [sideFull, setSideFull] = useState<string | null>(null);
  const { screens, setScreens } = chat;
  const [notice, setNotice] = useState('');
  const [stacking, setStacking] = useState(false);
  const [dragging, setDragging] = useState(false);
  const dragId = useRef<string | null>(null);
  const placed = space.tiles.flatMap(t => t.kind === 'terminal' ? [t.paneId] : []);
  const expanded = !!space.expandedId;
  const shown = !!space.stack && !expanded;
  const [available, setAvailable] = useState(window.innerWidth);
  useLayoutEffect(() => {
    const build = area.current!.parentElement!;
    const measure = () => { if (build.clientWidth) setAvailable(build.clientWidth); };
    const observer = new ResizeObserver(measure);
    observer.observe(build);
    measure();
    return () => observer.disconnect();
  }, []);
  const workspaces = useSidebarEdge('workspaces', available, layer, onLayer);
  const room = available - workspaces.width;
  const terminals = useSidebarEdge('terminals', room, shown, toggleStack);
  const sideIds = shown ? pinned.filter(id => byId.has(id)) : [];
  const focused = space.tiles.find(t => t.id === space.focusedId);
  const current = shown && sideFocus && sideIds.includes(sideFocus) ? sideFocus : focused?.kind === 'terminal' ? focused.paneId : null;
  const folders = useMemo(() => page.projectId ? feed.workspaces.filter(w => canvasId(host, w) === page.projectId) : feed.workspaces,
    [page.projectId, feed.workspaces, host]);
  const members = new Set(folders.map(w => w.id));
  const sessions = page.projectId ? feed.sessions.filter(s => members.has(s.workspaceId)) : feed.sessions;
  const currentFolder = current && byId.get(current)?.workspaceId;
  const target = page.projectId
    ? folders.find(w => w.id === (feed.device ? feed.target?.id : currentFolder) && w.exists !== false)
      ?? folders.find(w => w.exists !== false && w.type === 'local') ?? folders.find(w => w.exists !== false)
    : feed.device ? feed.target : folders.find(w => w.id === 'repo');
  const sidebar = page.projectId ? { ...feed, workspaces: folders, sessions, target } : feed;
  const plan = stackPlan(placed, pinned, sessions);
  const groups = canvasTabs(space);
  const mirror = shown || !!space.columns || page.id !== 'overview' || (!!space.tabs && placed.length > 0);
  const mirrored = (shown ? sideIds : mirror ? placed : []).flatMap(id => byId.get(id) ?? []);
  const paneFor = (id: string) => {
    const tile = space.tiles.find(t => t.id === id);
    return tile?.kind === 'terminal' && byId.has(tile.paneId) ? tile.paneId : undefined;
  };
  const mirrorTabs = shown ? [] : groups.flatMap(g => {
    const ids = g.ids.flatMap(id => paneFor(id) ?? []);
    return ids.length > 1 ? [{ ids, active: paneFor(g.active) ?? ids[0]! }] : [];
  });
  const visible = [...new Set([...placed, ...sideIds])].flatMap(id => byId.get(id) ?? []);
  const full = source.tiles.length >= MAX_TILES;
  const { setLayout } = useMachines();
  // Keep sidebar updates independent of every drag/resize frame.
  const machineKeys = source.tiles.flatMap(t => t.kind === 'machine' ? [t.machineKey] : []).join(',');
  const allMachines = [...book.pages.values()].flatMap(p => p.space.tiles.flatMap(t => t.kind === 'machine' ? [t.machineKey] : [])).join(',');
  useEffect(() => {
    setLayout({ placed: machineKeys ? machineKeys.split(',') : [], all: allMachines ? allMachines.split(',') : [], full });
  }, [setLayout, machineKeys, allMachines, full]);
  const limit = `The canvas holds ${MAX_TILES} cards. Remove one to make space.`;

  const activePage = useRef(page.id);
  useLayoutEffect(() => {
    activePage.current = page.id;
    lastStack.current = [];
    setSideFocus(null);
    setSideFull(null);
    setScreens([]);
    setNotice('');
    dragId.current = null;
    setDragging(false);
  }, [page.id, host]);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(''), 4200);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const hosts = [...new Set([...placed, ...pinned].map(remoteHost).filter(Boolean))].join('/');
  useEffect(() => {
    void devices.store.watch(hosts ? hosts.split('/') : []);
  }, [devices.store, hosts]);

  // Losing a view never ends a workspace pane. An unused external bridge can detach safely.
  const bridges = useRef(new Set<string>());
  useEffect(() => {
    const live = (id: string) => {
      const host = remoteHost(id);
      const current = host ? devices.remotes.get(host)?.current : local.current;
      return byId.has(id) || (isExternalPane(id) && !current);
    };
    const next = new Set<string>();
    for (const t of space.tiles) {
      if (t.kind !== 'terminal') continue;
      if (!live(t.paneId)) dispatch({ type: 'close', id: t.id, size });
      else if (isExternalPane(t.paneId)) next.add(t.paneId);
    }
    for (const id of pinned) if (shown && live(id) && isExternalPane(id)) next.add(id);
    for (const id of bridges.current) if (!next.has(id) && !remoteHost(id)) disposeTerminal(id);
    bridges.current = next;
    if (pinned.some(id => !live(id))) dispatch({ type: 'stack', ids: pinned.filter(live), size });
    if (sideFull && !live(sideFull)) setSideFull(null);
    if (screens.some(s => !live(s.paneId))) setScreens(screens.filter(s => live(s.paneId)));
  }, [local.byId, devices.byId, devices.remotes, local.current, pinned, shown, sideFull, screens, space.tiles, size, dispatch]);

  const add = useCallback((spec: TileSpec, at?: Point) => {
    setSideFocus(null);
    setSideFull(null);
    if (space.stack && !at) dispatch({ type: 'stack', ids: null, size });
    dispatch({ type: 'add', spec, size: (!at && space.stack?.size) || size, at });
  }, [dispatch, space.stack, size]);

  const handledCard = useRef(card?.seq ?? 0);
  useEffect(() => {
    if (!card || card.seq <= handledCard.current) return;
    handledCard.current = card.seq;
    add(card.spec, card.at);
  }, [card, add]);

  function routeToCanvas(id: string, paneId: string) {
    const choice = items.find(item => item.id === id);
    if (!choice) return;
    setBook(b => {
      let next = chooseCanvas(b, host, choice, [], feed.workspaces, size);
      if (next.pages.get(id)?.space.stack) next = editCanvas(next, id, { type: 'stack', ids: null, size });
      return editCanvas(next, id, { type: 'add', spec: { kind: 'terminal', paneId }, size });
    });
  }

  function reveal(id: string, at?: Point, into?: TabDrop) {
    const session = byId.get(id);
    if (!session) return;
    if (session.attach?.hostId) devices.store.target(session.attach.hostId, session.workspaceId);
    const destination = destinationFor(page, host, feed.workspaces, session.attach?.hostId ?? '', session.workspaceId);
    if (destination !== page.id) {
      const tiles = book.pages.get(destination)?.space.tiles ?? [];
      if (tiles.length >= MAX_TILES && !tiles.some(t => t.kind === 'terminal' && t.paneId === id)) return setNotice(limit);
      return routeToCanvas(destination, id);
    }
    if (full && !placed.includes(id)) {
      if (sideIds.includes(id) && !at) return focusSide(id);
      return setNotice(limit);
    }
    if (sideIds.includes(id) && !at) return focusSide(id);
    if (pinned.includes(id)) dispatch({ type: 'stack', ids: pinned.filter(other => other !== id), size });
    if (into) {
      setSideFocus(null);
      dispatch({ type: 'add', spec: { kind: 'terminal', paneId: id }, size, into });
    } else add({ kind: 'terminal', paneId: id }, at);
    focusTerminal(id);
  }

  function dragSession(id: string | null) {
    dragId.current = id;
    setDragging(!!id);
  }

  function dockPane(paneId: string, into: TabDrop) {
    if (!byId.has(paneId) || !mirrored.some(s => s.paneId === into.target)) return;
    if (shown && paneId === into.target) return focusSide(paneId);
    const added = [...new Set([...sideIds, paneId])].filter(id => !source.tiles.some(t => t.kind === 'terminal' && t.paneId === id));
    if (source.tiles.length + added.length > MAX_TILES) return setNotice(limit);
    setSideFocus(null);
    setSideFull(null);
    dispatch({ type: 'dock', paneId, into, size });
    focusTerminal(paneId);
  }

  function dropSession(id: string, into?: TabDrop) {
    if (id && id === dragId.current) {
      if (into) dockPane(id, into);
      else selectPane(id);
    }
    dragSession(null);
  }

  async function start(preset: PresetId, ws?: Workspace, side = false) {
    const workspace = ws ?? target;
    if (devices.selected && !workspace) {
      onLayer(true);
      return setNotice('Choose a workspace on ' + devices.selected.name + ' first.');
    }
    if (!workspace || workspace.exists === false) return setNotice('This workspace folder is unavailable.');
    if (side ? pinned.length >= MAX_PINNED : full) return setNotice(side ? 'The side pane holds three terminals.' : limit);
    let id: string;
    if (devices.selected) {
      try {
        id = await devices.store.start(devices.selected.id, workspace.id, preset);
      } catch (error) {
        return setNotice(error instanceof Error ? error.message : String(error));
      }
      if (devices.store.getState().selected?.id !== devices.selected.id) return;
    } else {
      id = stores.openTerminal(workspace, preset);
    }
    if (side) pin(id);
    else add({ kind: 'terminal', paneId: id });
  }

  async function stackThree() {
    if (stacking) return;
    const ids = [...plan.ids];
    const newCards = ids.filter(id => !source.tiles.some(t => t.kind === 'terminal' && t.paneId === id));
    if (source.tiles.length + newCards.length + plan.missing > MAX_TILES) return setNotice(limit);
    if (plan.missing && (!target || target.exists === false)) return setNotice('Choose an available workspace to start the remaining shells.');
    setStacking(true);
    try {
      while (target && ids.length < MAX_PINNED) {
        ids.push(host ? await devices.store.start(host, target.id, 'shell') : stores.openTerminal(target, 'shell'));
        if (activePage.current !== page.id || (devices.store.getState().selected?.id ?? '') !== host) return;
      }
      setSideFocus(null);
      setSideFull(null);
      dispatch({ type: 'columns', ids, size });
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error));
    } finally {
      setStacking(false);
    }
  }

  function back() {
    setSideFull(null);
    setSideFocus(null);
    lastStack.current = pinned;
    dispatch({ type: 'stack', ids: null, size });
  }

  function focusSide(id: string) {
    dispatch({ type: 'focus', id: null });
    setSideFocus(id);
    if (sideFull) setSideFull(id);
    focusTerminal(id);
  }

  function pin(id: string) {
    const removing = sideIds.includes(id);
    const next = togglePinned(pinned, id);
    if (!removing && !next.includes(id)) return setNotice('Remove a terminal from the side pane first.');
    lastStack.current = next;
    dispatch({ type: 'stack', ids: next.length ? next : null, size });
    setSideFull(null);
    setSideFocus(removing ? next[0] ?? null : id);
  }

  function toggleColumns() {
    if (space.tiles.length + pinned.filter(id => !placed.includes(id)).length > MAX_TILES) return setNotice(limit);
    if (shown) lastStack.current = pinned;
    setSideFull(null);
    setSideFocus(null);
    dispatch({ type: 'columns', size });
  }

  function toggleStack() {
    if (shown) return back();
    const previous = lastStack.current.filter(id => byId.has(id));
    const next = previous.length ? previous : [...placed].reverse().slice(0, MAX_PINNED);
    dispatch({ type: 'stack', ids: next, size });
    setSideFocus(next[0] ?? null);
  }

  function share(session: BuildSession) {
    const { paneId } = session;
    if (screens.some(s => s.paneId === paneId)) return setScreens(screens.filter(s => s.paneId !== paneId));
    if (screens.length >= MAX_PINNED) return setNotice('Select up to three screens for one prompt.');
    const text = terminalScreen(paneId);
    if (!text) return setNotice('This terminal has no live screen yet. Wait for output or reconnect it.');
    if (space.expandedId) dispatch({ type: 'expand', id: space.expandedId });
    // In a compact window the stack overlays the entire canvas, including the prompt.
    if (terminals.overlay) back();
    else setSideFull(null);
    setScreens([...screens, { paneId, label: redact(sessionLabel(session)).slice(0, 140), text }]);
  }

  const tools = { shared: screens.map(s => s.paneId), onPin: pin, onShare: share };

  function zoom(k: number) {
    const view = space.view;
    // Keep the selected card under the same screen point, including the first pixel of a scrub.
    const anchorX = focused ? view.x + (focused.x + focused.w / 2) * view.k : size.w / 2;
    const anchorY = focused ? view.y + (focused.y + focused.h / 2) * view.k : size.h / 2;
    const visible = anchorX >= 0 && anchorX <= size.w && anchorY >= 0 && anchorY <= size.h;
    dispatch({ type: 'view', view: zoomAt(view, k / view.k, visible ? anchorX : size.w / 2, visible ? anchorY : size.h / 2) });
  }

  const handled = useRef(command?.seq);
  useEffect(() => {
    if (!active || !command || command.seq === handled.current) return;
    handled.current = command.seq;
    if (command.step === 'plugin-shell') {
      // This Mac's plugin catalogs always open a fresh local shell, even when a remote host is selected.
      const home = local.workspaces.find(w => w.id === 'home');
      if (!home || home.exists === false) return setNotice('The Home workspace is unavailable.');
      const destination = destinationFor(page, host, feed.workspaces, '', home.id);
      if ((book.pages.get(destination)?.space.tiles.length ?? 0) >= MAX_TILES) return setNotice(limit);
      routeToCanvas(destination, stores.openTerminal(home, 'shell'));
      return setNotice('Setup command copied. Paste it into the new local shell to review and run.');
    }
    const next = nextPane(sideIds.length ? sideIds : placed, current, command.step === 'next' ? 1 : -1, mirrorTabs);
    if (!next) return;
    if (sideIds.length) focusSide(next);
    else if (expanded) {
      const target = space.tiles.find(t => t.kind === 'terminal' && t.paneId === next);
      if (target && target.id !== space.expandedId) dispatch({ type: 'expand', id: target.id });
      focusTerminal(next);
    } else reveal(next);
  }, [command, active]);

  useEffect(() => {
    if (!active) return;
    function key(e: KeyboardEvent) {
      if (e.isComposing || e.defaultPrevented || (e.target instanceof Element && e.target.closest('[role="dialog"]'))) return;
      const mod = isMac ? e.metaKey : e.ctrlKey;
      if (mod && e.shiftKey && e.code === 'KeyS') toggleStack();
      else if (e.key === 'Escape' && e.shiftKey && shown) back();
      else if (e.key === 'Escape' && e.shiftKey && space.columns && !expanded) toggleColumns();
      else if (mod && e.shiftKey && e.key === 'Enter') {
        if (shown && sideFocus) setSideFull(sideFull ? null : sideFocus);
        else if (focused) dispatch({ type: 'expand', id: focused.id });
      } else if (mod && ['Equal', 'Minus', 'Digit0'].includes(e.code)) {
        const dir = e.code === 'Equal' ? 1 : e.code === 'Minus' ? -1 : 0;
        if (current) zoomTerminal(current, dir);
        else if (!expanded) zoom(dir === 0 ? 1 : stepZoom(space.view.k, dir));
      } else return;
      e.preventDefault();
      e.stopPropagation();
    }
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  });

  const showSession = (id: string) => { onShowBuild(); reveal(id); };
  function selectPane(id: string) {
    if (shown) return sideIds.includes(id) ? focusSide(id) : pin(id);
    const tile = space.tiles.find(t => t.kind === 'terminal' && t.paneId === id);
    if (!tile) return reveal(id);
    if (expanded && tile.id !== space.expandedId) dispatch({ type: 'expand', id: tile.id });
    dispatch({ type: 'focus', id: tile.id });
    focusTerminal(id);
  }
  const canvasPicker = <CanvasPicker {...picker} />;
  const stackLabel = plan.missing
    ? `Stack 3 terminals, starting ${plan.missing} new shell${plan.missing === 1 ? '' : 's'} in ${target?.name ?? 'the selected workspace'}`
    : 'Stack three running terminals on this canvas and in Terminal';
  const stackButton = <button type="button" data-stack-three title={stackLabel} aria-label={stackLabel}
    disabled={stacking || !!feed.creating || !!feed.ending || (!!feed.device && !feed.current) || (plan.missing > 0 && feed.loading)}
    onClick={stackThree}
    className="flex h-6 shrink-0 items-center gap-1 rounded-input px-1.5 text-cap font-medium text-g-ink hover:bg-g-card-2 focus-visible:glass-focus disabled:opacity-40">
    <Columns3 className="size-3.5" /> Stack 3
  </button>;
  const chatIds = space.tiles.filter(t => canTab(t) && (t.kind === 'terminal'
    ? !sideIds.includes(t.paneId) : !space.columns && !terminal?.active)).map(t => t.id);
  const tabButton = chatIds.length > 1 && !groups.some(g => chatIds.every(id => g.ids.includes(id))) &&
    <button type="button" data-group-chats title="Join these chats as tabs · Drag a tab out to separate it"
      aria-label="Join chats as tabs" disabled={stacking}
      onClick={() => {
        setSideFocus(null);
        dispatch({ type: 'group', ids: chatIds, active: chatIds.find(id => id === space.focusedId) ?? chatIds[0]!, size });
      }}
      className="flex h-6 shrink-0 items-center gap-1 rounded-input px-1.5 text-cap font-medium text-g-ink hover:bg-g-card-2 focus-visible:glass-focus">
      <PanelsTopLeft className="size-3.5" /> Tabs
    </button>;
  const message = notice && <div role="status" className="glass-float absolute start-1/2 top-16 z-50 -translate-x-1/2 rounded-pill px-4 py-2 text-cap text-g-ink">{notice}</div>;
  return <>
    {terminal && <TerminalArea {...terminal} devices={devices} stores={stores} config={config}
      enabled={mirror} notice={message} stackButton={stackButton}
      layer={layer} onLayer={onLayer} onShowBuild={onShowBuild} name={selected?.name ?? page.name}
      sidebar={<SpaceSidebar key={page.id} terminal feed={sidebar} current={current} placed={mirrored.map(s => s.paneId)}
        pinned={[]} canvasPicker={canvasPicker} stackThree={!shown && tabButton} onOpen={selectPane} onSplit={selectPane} onDrag={dragSession}
        onNew={(preset, ws) => start(preset, ws, shown)} />}
      stack={{
        sessions: mirrored, current, vertical: shown, onFocus: selectPane,
        tabs: mirrorTabs,
        onDock: dockPane,
        onSessionDrop: dropSession,
        onDetach(id) {
          const tile = space.tiles.find(t => t.kind === 'terminal' && t.paneId === id);
          if (tile) dispatch({ type: 'detach', id: tile.id, size });
        },
        disableAgents: !!config.smoke,
        onRemove(id) {
          if (shown) return pin(id);
          const tile = space.tiles.find(t => t.kind === 'terminal' && t.paneId === id);
          if (tile) dispatch({ type: 'close', id: tile.id, size });
        },
        onNew(preset, beside) {
          const session = beside ? byId.get(beside) : null;
          if (session && (session.attach?.hostId ?? '') !== host) return setNotice('Select that terminal’s device first.');
          void start(preset, session ? folders.find(w => w.id === session.workspaceId) : undefined, shown);
        },
      }} />}
    <Activity mode={agentsOpen ? 'visible' : 'hidden'}>
      <section className="panel" data-panel="agents">
        <AgentsTab feed={org} sessions={agents.sessions} error={agents.error} loading={local.loading || !!devices.remote?.loading}
          {...agentNav} base={config.baseUrl} reloadSeq={reloadSeq}
          onReveal={showSession} onGraph={onGraph}>
          <div className="glass-well mx-4 h-[calc(100%-1rem)] rounded-nested p-1">
            <AgentViews feed={org} active={agentsOpen} chatPanel={<ChatPanel config={config} chat={chat} compact />} chatRunning={chat.state.running}
              sessions={currentAgents} onReveal={showSession} warning={agents.warning} />
          </div>
        </AgentsTab>
      </section>
    </Activity>
    <section className="panel" data-panel="build" hidden={!active}>
      <div className="relative flex h-full min-h-0" data-build data-overlay-stack={terminals.overlay || undefined}>
        <div hidden={!layer || expanded || !!sideFull} className="flex-none" style={{ width: workspaces.width }}>
          <SpaceSidebar
            key={host + page.id} feed={sidebar} placed={placed} pinned={sideIds} current={current}
            canvasPicker={canvasPicker}
            stackThree={<>{tabButton}{stackButton}</>}
            onNew={start} onOpen={id => reveal(id)} onPin={pin}
            onAgents={() => add({ kind: 'agents' })}
            onPlugins={onPlugins}
            onNewChat={() => { chat.reset(); add({ kind: 'chat' }); }}
            onDrag={dragSession}
          />
        </div>
        {!expanded && !sideFull && workspaces.handle}
        <div ref={area} className="relative flex min-w-0 flex-1 @container">
          <div className="relative min-w-0 flex-1 @container/canvas" style={{ visibility: sideFull || terminals.overlay ? 'hidden' : undefined }}>
            <SpaceCanvas key={page.id} config={config} active={active} state={space} dispatch={dispatch} chat={chat} org={org}
              agentSessions={currentAgents} agentWarning={agents.warning ?? agents.error} onReveal={reveal}
              size={size} onSize={onSize} sessions={byId} pinned={sideIds} dragging={dragging}
              onFocus={() => setSideFocus(null)} onNewTerminal={() => start('shell')}
              onDrop={(id, at, into) => {
                if (id && id === dragId.current) reveal(id, at, into);
                dragSession(null);
              }}
              terminalActions={s => <TerminalTools session={s} tools={tools} canPin={sideIds.length < MAX_PINNED} />} />
            <div hidden={expanded}>
              <button type="button" data-space-ui data-glass="float" data-sidebar-toggle
                aria-label={layer ? 'Hide the sidebar' : 'Show the sidebar'} aria-pressed={layer}
                title={layer ? 'Hide the sidebar' : 'Show the sidebar'} onClick={() => onLayer(!layer)}
                className="glass-float glass-transition absolute start-4 top-3 z-20 inline-flex size-10 items-center justify-center rounded-full text-g-muted outline-none hover:text-g-ink focus-visible:glass-focus [&_svg]:size-4">
                <PanelLeft />
              </button>
              <SpaceHud org={org} baseUrl={config.baseUrl} zoom={space.view.k}
                picker={layer ? undefined : <CanvasPicker {...picker} compact />}
                cards={space.tiles.filter(t => t.kind === 'terminal' ? !sideIds.includes(t.paneId) : !space.columns).length
                  - groups.reduce((sum, g) => sum + g.ids.length - 1, 0)}
                columns={!!space.columns} onColumns={toggleColumns}
                onZoom={zoom} stackOpen={shown} onStack={toggleStack}
                onArrange={() => dispatch({ type: 'arrange', size })}
                onFit={() => dispatch({ type: 'fit', size })} />
              <ConductorDock deviceName={devices.selected?.name} chat={chat} home={config.home} cards={space.tiles.length} onAdd={add}
                onOpenChat={() => add({ kind: 'chat' })} onNewTerminal={start}
                sessions={visible} onShare={share}
                onJump={id => sideIds.includes(id) ? focusSide(id) : reveal(id)} />
            </div>
          </div>
          {!expanded && !sideFull && terminals.handle}
          {shown && <TerminalStack active={active} width={terminals.width} sessions={sideIds.map(id => byId.get(id)!)} current={sideFocus}
            full={sideFull} onFocus={focusSide} onExpand={setSideFull} tools={tools} onBack={back} onColumns={toggleColumns}
            onSessionDrop={dropSession}
            onNew={() => start('shell', undefined, true)} />}
        </div>
        {active && message}
      </div>
    </section>
  </>;
}
