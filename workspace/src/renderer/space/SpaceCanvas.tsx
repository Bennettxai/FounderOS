/**
 * The Space: an open canvas of live cards. Drag the background (or scroll
 * with two fingers) to move across it, pinch or ⌘-scroll to zoom. Cards are
 * placed in world coordinates and the whole world is one transformed layer,
 * so a card keeps running while the view moves.
 *
 * Every change is an action on the pure reducer in space-model.ts; this file
 * turns pointers and wheels into those actions and draws the result.
 */
import { Orbit, Columns3, Globe, Hand, Layers, Magnet, MessageSquare, MousePointer2, RotateCw, Scan, SquareTerminal } from 'lucide-react';
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type Dispatch,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import { Popover, PopoverClose, PopoverContent, PopoverTitle, PopoverTrigger } from '@/components/ui/popover';
import { useStore } from 'zustand';
import { Box, Monitor } from 'lucide-react';
import { MACHINE_DRAG } from '../machines/choices';
import { useMachines } from '../machines/Machines';
import { MachineBody } from '../machines/MachineBody';
import { buildPrefs } from '../build/build-prefs';
import { appearance } from '../shell/appearance';
import { alignCard, type Guide } from './guides';
import type { AppConfig } from '../../shared/channels';
import { ChatPanel } from '../build/ChatPanel';
import { focusTerminal } from '../terminal/terminal-runtime';
import type { ChatController } from '../build/use-chat';
import { panBy, wheelView, type View } from '../build/viewport';
import { SESSION_DRAG, sessionLabel, sessionLocation, type BuildSession } from './sessions';
import { BarButton, TileFrame } from './TileFrame';
import { ChatTabs, tabDropAt, tabSlot } from './ChatTabs';
import { guessSize } from './use-space';
import { canvasTabs, canTab, expandedRect, fitTiles, tileTitle, type Point, type Size, type SpaceAction, type SpaceState, type TabDrop, type Tile } from './space-model';
import type { OrgFeed } from './tiles/AgentsBoard';
import { AgentViews } from './AgentViews';
import { PageBody } from './tiles/PageBody';
import { TerminalBody } from './tiles/TerminalBody';

const ICONS: Record<Tile['kind'], ReactNode> = {
  chat: <MessageSquare />,
  agents: <Orbit />,
  terminal: <SquareTerminal />,
  machine: <Monitor />,
  page: <Globe />,
};

export function SpaceCanvas(props: {
  config: AppConfig;
  sessions: Map<string, BuildSession>;
  agentSessions: BuildSession[];
  agentWarning: string | null;
  onReveal(id: string): void;
  pinned: string[];
  dragging: boolean;
  onDrop(id: string, at: Point, into?: TabDrop): void;
  onNewTerminal(): void;
  terminalActions(session: BuildSession): ReactNode;
  onFocus(): void;
  active: boolean;
  state: SpaceState;
  dispatch: Dispatch<SpaceAction>;
  chat: ChatController;
  org: OrgFeed;
  /** Told the canvas's size whenever it changes: Arrange, Fit and new cards need it. */
  size: Size;
  onSize(size: Size): void;
}) {
  const { state, dispatch, config, size } = props;
  const machines = useMachines();
  const dragging = machines.dragging || props.dragging;
  const machineFor = (t: Tile) => t.kind === 'machine' ? machines.byKey.get(t.machineKey) : undefined;
  const tileIcon = (t: Tile) => machineFor(t)?.kind === 'sandbox' ? <Box /> : ICONS[t.kind];
  const ref = useRef<HTMLDivElement>(null);
  const [hand, setHand] = useState(false);
  const { dots, snap } = useStore(buildPrefs);
  const [guides, setGuides] = useState<Guide[]>([]);
  const tools = !state.expandedId && !state.columns;
  const cards = state.tiles.filter(t => t.kind !== 'terminal' || !props.pinned.includes(t.paneId));
  const groups = canvasTabs(state);
  const groupFor = (id: string) => groups.find(g => g.ids.includes(id));
  const visible = cards.filter(t => (groupFor(t.id)?.active ?? t.id) === t.id);
  const [drop, setDrop] = useState<TabDrop>();
  const [barHint, setBarHint] = useState<Point | null>(null);

  function join(into: TabDrop, ids: string[], active: string) {
    props.onFocus();
    dispatch({ type: 'group', ids, active, size, into });
  }

  function moveTab(id: string, into?: TabDrop, event?: PointerEvent) {
    if (into) return join(into, [id], id);
    if (!ref.current) return;
    let at: Point | undefined;
    if (event) {
      const box = ref.current.getBoundingClientRect();
      at = { x: event.clientX - box.left, y: event.clientY - box.top };
      if (at.x < 0 || at.y < 0 || at.x > box.width || at.y > box.height) return;
    }
    props.onFocus();
    dispatch({ type: 'detach', id, size, at });
  }
  const selected = cards.find(t => t.id === state.focusedId);
  const photo = useStore(appearance, s => s.photo);
  useLayoutEffect(() => {
    const build = ref.current?.closest('[data-build]');
    const image = document.querySelector<HTMLImageElement>('[data-window-photo]');
    if (!photo || !props.active || state.expandedId || !build || !image) return;
    // Sample the fixed, center / cover wallpaper on layout changes only. A pan
    // or a terminal repaint doesn't move the photo underneath the controls.
    const sample = () => {
      if (!image.naturalWidth) return;
      const scale = Math.max(innerWidth / image.naturalWidth, innerHeight / image.naturalHeight);
      const buttons = build.querySelectorAll<HTMLElement>(
        '[data-space-controls] button, [data-space-status], [data-space-ui][data-sidebar-toggle], [data-canvas-tools] button, [data-dock-add]');
      const row = document.createElement('canvas');
      row.width = buttons.length;
      row.height = 1;
      const ctx = row.getContext('2d');
      if (!ctx || !row.width) return;
      ctx.imageSmoothingQuality = 'high';
      buttons.forEach((el, i) => {
        const { x, y, width, height } = el.getBoundingClientRect();
        ctx.drawImage(image, image.naturalWidth / 2 + (x - innerWidth / 2) / scale,
          image.naturalHeight / 2 + (y - innerHeight / 2) / scale, width / scale, height / scale, i, 0, 1, 1);
      });
      const pixels = ctx.getImageData(0, 0, row.width, 1).data;
      buttons.forEach((el, i) => el.style.setProperty('--tool-photo', 'rgb(' + pixels.subarray(i * 4, i * 4 + 3).join(' ') + ')'));
    };
    if (image.complete) sample();
    else image.addEventListener('load', sample);
    return () => image.removeEventListener('load', sample);
  }, [photo, props.active, size.w, size.h, state.expandedId, tools]);

  function locate(tile: Tile) {
    setHand(false);
    props.onFocus();
    dispatch({ type: 'focus', id: tile.id });
    dispatch({ type: 'view', view: fitTiles([tile], size) });
  }

  useEffect(() => {
    if (!hand) return;
    if (!tools || !props.active) return setHand(false);
    const release = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setHand(false);
    };
    window.addEventListener('keydown', release);
    return () => window.removeEventListener('keydown', release);
  }, [hand, tools, props.active]);
  const [gesture, setGesture] = useState(false);
  const [panning, setPanning] = useState(false);
  const [pageReload, setPageReload] = useState<Record<string, number>>({});
  const live = useRef({
    view: state.view,
    focusedId: state.focusedId,
    expandedId: state.expandedId,
  });
  live.current = {
    view: state.view,
    focusedId: state.focusedId,
    expandedId: state.expandedId,
  };

  const { onSize } = props;
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    let previous = guessSize();
    const measure = () => {
      const next = { w: el.clientWidth, h: el.clientHeight };
      if (next.w === 0 || next.h === 0) return; // BUILD is hidden; keep the last real size
      if (next.w !== previous.w || next.h !== previous.h) {
        dispatch({ type: 'canvas', previous, size: next });
        previous = next;
      }
      onSize(next);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [dispatch, onSize]);

  // Wheel: two fingers move the Space, a pinch or ⌘-scroll zooms at the
  // cursor. Over the focused card a plain scroll belongs to that card. Native
  // and not passive, because a zoom must stop the page from zooming itself.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      const target = e.target as Element;
      if (target.closest('[data-space-ui]')) return;
      const { view, focusedId, expandedId } = live.current;
      const zoom = e.ctrlKey || e.metaKey;
      const tile = target.closest('[data-tile]');
      const terminal = target.closest('[data-space-terminal]');
      // Stacked terminals own both scroll and pinch, just like the side pane.
      if (terminal && el.hasAttribute('data-columns')) return;
      if (tile?.getAttribute('data-tile') === focusedId && (!zoom || terminal)) return;
      if (expandedId) {
        // A card fills the Space: nothing behind it moves.
        if (zoom) e.preventDefault();
        return;
      }
      e.preventDefault();
      if (terminal) e.stopPropagation(); // An xterm in its alternate buffer can turn wheel events into keystrokes.
      const box = el.getBoundingClientRect();
      dispatch({
        type: 'view',
        view: wheelView(view, e, e.clientX - box.left, e.clientY - box.top),
      });
    };
    el.addEventListener('wheel', onWheel, { passive: false, capture: true });
    return () => el.removeEventListener('wheel', onWheel, true);
  }, [dispatch]);

  // Drag the background to move the Space; a plain click on it lets go of the focused card.
  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    // React also bubbles presses from the layers menu rendered outside this canvas.
    if (e.button !== 0 || live.current.expandedId || !e.currentTarget.contains(e.target as Node)) return;
    if ((e.target as Element).closest('[data-tile], [data-space-ui]')) return;
    const el = e.currentTarget;
    const id = e.pointerId;
    const start: View = live.current.view;
    const px = e.clientX;
    const py = e.clientY;
    let moved = false;
    el.setPointerCapture(id);
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== id) return;
      const dx = ev.clientX - px;
      const dy = ev.clientY - py;
      if (!moved && Math.hypot(dx, dy) < 3) return;
      if (!moved) {
        moved = true;
        setPanning(true);
        setGesture(true);
      }
      dispatch({ type: 'view', view: panBy(start, dx, dy) });
    };
    const end = (ev: PointerEvent) => {
      if (ev.pointerId !== id) return;
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', end);
      el.removeEventListener('pointercancel', end);
      setPanning(false);
      setGesture(false);
      if (!moved) dispatch({ type: 'focus', id: null });
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
  };

  // Escape puts an expanded card back, unless a field or a terminal is using the key.
  useEffect(() => {
    if (!props.active || !state.expandedId) return;
    const id = state.expandedId;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (e.target instanceof Element && e.target.closest('[role="dialog"]')) return;
      const t = e.target as Element | null;
      if (!e.shiftKey && t?.closest('textarea, input, .xterm, [contenteditable]')) return;
      e.preventDefault();
      e.stopPropagation();
      dispatch({ type: 'expand', id });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [props.active, state.expandedId, dispatch]);

  const { view } = state;
  // The dotted ground moves and scales with the Space, so a pan reads as movement.
  const pattern = dots ? 'radial-gradient(circle, var(--space-dot) 1px, transparent 1.4px)' : 'none';
  const grid = 28 * view.k * (view.k < 0.45 ? 2 : 1);

  return (
    <div
      ref={ref}
      data-space
      data-space-tiles={visible.length}
      data-columns={state.columns ? '' : undefined}
      data-space-zoom={Math.round(view.k * 100)}
      className="absolute inset-0 overflow-hidden"
      style={{
        cursor: panning ? 'grabbing' : 'grab',
        backgroundImage: pattern + ', radial-gradient(ellipse at 47% 44%, rgba(var(--g-accent-rgb), 0.055), transparent 76%)',
        backgroundSize: `${grid}px ${grid}px, 100% 100%`,
        backgroundPosition: `${view.x}px ${view.y}px, center`,
      }}
      onPointerDown={onPointerDown}
      onDragOver={e => {
        if (!e.dataTransfer.types.includes(SESSION_DRAG) && !e.dataTransfer.types.includes(MACHINE_DRAG)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        if (e.dataTransfer.types.includes(SESSION_DRAG)) setDrop(tabSlot(e.target as Element, e.clientX));
      }}
      onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDrop(undefined); }}
      onDrop={e => {
        const machine = e.dataTransfer.types.includes(MACHINE_DRAG);
        if (!machine && !e.dataTransfer.types.includes(SESSION_DRAG)) return;
        e.preventDefault();
        const box = e.currentTarget.getBoundingClientRect();
        const at = { x: e.clientX - box.left, y: e.clientY - box.top };
        if (machine) machines.place(e.dataTransfer.getData(MACHINE_DRAG), at);
        else props.onDrop(e.dataTransfer.getData(SESSION_DRAG), at, tabSlot(e.target as Element, e.clientX));
        setDrop(undefined);
      }}
    >
      <div
        data-space-world
        className="absolute left-0 top-0 size-0 origin-top-left"
        style={{
          transform: `translate(${view.x}px, ${view.y}px) scale(${view.k})`,
        }}
      >
        {cards.map((tile) => {
          const focused = state.focusedId === tile.id;
          const session = tile.kind === 'terminal' ? props.sessions.get(tile.paneId) : undefined;
          const group = groupFor(tile.id);
          const inactive = !!group && group.active !== tile.id;
          return (
            <TileFrame
              key={tile.id}
              tile={tile}
              stacked={!!state.columns}
              inactiveTab={inactive}
              joinTarget={drop?.target === tile.id}
              tabs={canTab(tile) && !inactive && <ChatTabs group={group ?? { ids: [tile.id], active: tile.id }}
                chatId={cards.find(t => t.kind === 'chat')?.id}
                sessionFor={id => {
                  const t = cards.find(item => item.id === id);
                  return t?.kind === 'terminal' ? props.sessions.get(t.paneId) : undefined;
                }}
                onSelect={id => {
                  props.onFocus();
                  dispatch({ type: 'focus', id });
                  if (id === tile.id && session) focusTerminal(session.paneId);
                }}
                drop={drop} onHover={setDrop} onMove={moveTab} />}
              title={session ? sessionLabel(session) : machineFor(tile)?.name ?? tileTitle(tile)}
              location={session ? sessionLocation(session) : undefined}
              icon={tileIcon(tile)}
              zoom={view.k}
              focused={focused}
              expanded={state.expandedId === tile.id && size.w > 0 ? expandedRect(view, size, 6) : null}
              gesture={gesture}
              shield={tile.kind === 'page'}
              actions={
                session ? props.terminalActions(session) : tile.kind === 'page' ? (
                  <BarButton
                    label="Load the page again"
                    onClick={() =>
                      setPageReload((r) => ({
                        ...r,
                        [tile.id]: (r[tile.id] ?? 0) + 1,
                      }))
                    }
                  >
                    <RotateCw />
                  </BarButton>
                ) : null
              }
              onFocus={() => {
                props.onFocus();
                dispatch({ type: 'focus', id: tile.id });
              }}
              onBarDrop={canTab(tile) ? e => {
                const target = tabDropAt(e, tile.id);
                if (target) join(target, group?.ids ?? [tile.id], tile.id);
              } : undefined}
              onMove={(x, y, e) => {
                if (canTab(tile) && ref.current) {
                  const target = tabDropAt(e, tile.id);
                  setDrop(target);
                  const box = ref.current.getBoundingClientRect();
                  setBarHint(target || state.columns ? { x: e.clientX - box.left, y: e.clientY - box.top } : null);
                }
                if (state.columns) return;
                const aligned = snap && alignCard({ ...tile, x, y }, visible.filter(t => t.id !== tile.id), view.k);
                if (aligned) setGuides(aligned.guides);
                dispatch({ type: 'move', id: tile.id, x: aligned ? aligned.x : x, y: aligned ? aligned.y : y });
              }}
              onResize={(rect) => dispatch({ type: 'resize', id: tile.id, rect })}
              onExpand={() => dispatch({ type: 'expand', id: tile.id })}
              onClose={() => dispatch({ type: 'close', id: tile.id, size })}
              onGesture={active => {
                setGesture(active);
                if (!active) { setGuides([]); setDrop(undefined); setBarHint(null); }
              }}
            >
              {tile.kind === 'chat' ? <ChatPanel config={config} chat={props.chat} /> : null}
              {tile.kind === 'agents' ? <AgentViews feed={props.org}
                chatPanel={<ChatPanel config={config} chat={props.chat} compact />} chatRunning={props.chat.state.running}
                sessions={props.agentSessions} warning={props.agentWarning} onReveal={props.onReveal}
                active={props.active && !state.columns && (!state.expandedId || tile.id === state.expandedId)} /> : null}
              {session && <TerminalBody session={session} active={props.active && !inactive} focused={focused} />}
              {tile.kind === 'machine' && <MachineBody machineKey={tile.machineKey} focused={focused}
                active={props.active && machines.active && !state.columns && (!state.expandedId || tile.id === state.expandedId)} />}
              {tile.kind === 'terminal' && !session && <div className="p-4 text-cap text-g-muted">Waiting for the session. Check the device connection if it stays offline.</div>}
              {tile.kind === 'page' ? (
                <PageBody base={config.baseUrl} route={tile.route} reloadSeq={pageReload[tile.id] ?? 0} />
              ) : null}
            </TileFrame>
          );
        })}
        {guides.map(g => (
          <div key={g.axis} data-align-guide={g.axis} className="pointer-events-none absolute z-[100001] bg-g-accent"
            style={g.axis === 'x'
              ? { left: g.at, top: g.start, width: 1 / view.k, height: g.end - g.start }
              : { top: g.at, left: g.start, height: 1 / view.k, width: g.end - g.start }} />
        ))}
      </div>

      {tools && hand && <div data-hand-surface className="absolute inset-0 z-10 touch-none" />}
      {tools && (
        <div data-space-ui data-canvas-tools role="group" aria-label="Canvas tools" data-glass="float"
          className="glass-float absolute start-4 top-16 z-20 flex w-10 cursor-default flex-col items-center gap-1 rounded-pill py-1.5 [&_button]:relative [&_button]:size-8 [&_button:hover]:bg-transparent [&_button[aria-pressed=true]]:text-g-accent">
          <BarButton label="Select and move cards" aria-pressed={!hand} data-canvas-select onClick={() => setHand(false)}><MousePointer2 /></BarButton>
          <BarButton label="Pan over cards (Escape to select)" aria-pressed={hand} data-canvas-hand onClick={() => setHand(!hand)}><Hand /></BarButton>
          <span className="my-0.5 h-px w-5 bg-g-line" />
          <BarButton label="Snap to card edges and centres" aria-pressed={snap} data-canvas-snap onClick={() => buildPrefs.setState({ snap: !snap })}><Magnet /></BarButton>
          <BarButton label="Zoom to selected card" disabled={!selected} data-canvas-locate onClick={() => selected && locate(selected)}><Scan /></BarButton>
          <Popover>
            <PopoverTrigger render={<button type="button" data-canvas-layers aria-label="Cards on canvas" title="Cards on canvas"
              className="grid place-items-center rounded-pill text-g-muted hover:bg-g-card-2 hover:text-g-ink focus-visible:glass-focus aria-expanded:text-g-accent" />}>
              <Layers className="size-4" />
            </PopoverTrigger>
            <PopoverContent side="right" align="start" className="max-h-[54vh] overflow-y-auto p-2">
              <PopoverTitle className="px-2 py-1.5 text-cap">Cards on canvas · {cards.length}</PopoverTitle>
              {!cards.length && <div className="p-2 text-cap text-g-muted">Add cards from the sidebar.</div>}
              {cards.map(tile => {
                const s = tile.kind === 'terminal' && props.sessions.get(tile.paneId);
                const label = s ? sessionLabel(s) : machineFor(tile)?.name ?? tileTitle(tile);
                return (
                  <PopoverClose key={tile.id} data-layer-card={tile.kind} title={label} aria-current={tile === selected}
                    className="flex w-full items-center gap-2 rounded-input p-2 text-start text-cap text-g-muted hover:bg-g-card-2 hover:text-g-ink aria-current:text-g-accent focus-visible:glass-focus [&_svg]:size-3.5 [&_svg]:shrink-0"
                    onClick={() => locate(tile)}>
                    {tileIcon(tile)} <span className="truncate">{label}</span>
                  </PopoverClose>
                );
              })}
            </PopoverContent>
          </Popover>
        </div>
      )}

      {barHint && <div data-tab-drop-hint className="pointer-events-none absolute z-30 rounded-pill border border-g-accent bg-g-bg px-3 py-1.5 text-cap text-g-ink"
        style={{ left: Math.max(8, Math.min(barHint.x + 16, size.w - 190)), top: barHint.y + 14 }}>
        {drop ? 'Join as tabs' : 'Drop on another title bar'}
      </div>}
      {dragging && !drop && (
        <div className="pointer-events-none absolute inset-2 z-10 grid place-items-center rounded-nested border border-dashed border-g-accent bg-g-card-2/30">
          <span className="glass-float rounded-pill px-4 py-2 text-body text-g-ink">Drop to place {machines.dragging ? 'machine' : 'terminal'}</span>
        </div>
      )}
      {!dragging && !cards.some(t => !state.columns || t.kind === 'terminal') ? (
        <div className="pointer-events-none absolute inset-0 grid place-items-center pb-24 text-center text-g-muted">
          <div>
            {state.columns ? <Columns3 className="mx-auto mb-4 size-10 stroke-1 text-g-accent" /> : <Layers className="mx-auto mb-3 size-7 text-g-accent" />}
            <div className="text-card-title text-g-ink">{state.columns ? 'Stack terminals' : 'Your canvas'}</div>
            <div className="mt-1 text-cap">{state.columns ? 'Click or drag sessions from any project to place them side by side.' :
              'Drag in a session from the sidebar or use + to add a card.'}</div>
            {state.columns && <button type="button" data-stack-start data-space-ui className="btn pointer-events-auto mx-auto mt-4" onClick={props.onNewTerminal}>
              <SquareTerminal className="size-3.5" /> Start a shell
            </button>}
          </div>
        </div>
      ) : null}
    </div>
  );
}
