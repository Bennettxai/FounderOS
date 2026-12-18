/**
 * The Space: BUILD's canvas of cards. A card ("tile") is a chat, a terminal,
 * a machine, a FounderOS page or the agents board; it has a place and a size in world
 * coordinates, and the view (viewport.ts) maps world to screen.
 *
 * Pure: every gesture and button is an action on this reducer, so the canvas
 * is tested without a DOM. What is remembered between launches goes through
 * serialize / parseSaved, which trust nothing they read back.
 */
import { MACHINE_KEY_RE, WORKSPACE_ID_RE } from '../../shared/ids';
import { matchAppRoute } from '../../shared/apps';
import { MAX_ZOOM, MIN_ZOOM, clampZoom, fitView, type Rect, type View } from '../build/viewport';

export type Size = { w: number; h: number };
type Placed = {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  z: number;
};

export type ChatTile = Placed & { kind: 'chat' };
export type AgentsTile = Placed & { kind: 'agents' };
/** A card borrows the pane from its workspace. No process or launch data lives on the canvas. */
export type TerminalTile = Placed & { kind: 'terminal'; paneId: string };
export type Point = { x: number; y: number };
/** A FounderOS page, by its route in shared/apps.ts. */
export type PageTile = Placed & { kind: 'page'; route: string; label: string };
export type MachineTile = Placed & { kind: 'machine'; machineKey: string };
export type Tile = ChatTile | AgentsTile | TerminalTile | PageTile | MachineTile;
export type TileKind = Tile['kind'];

export type TileSpec =
  | { kind: 'chat' }
  | { kind: 'agents' }
  | { kind: 'terminal'; paneId: string }
  | { kind: 'machine'; machineKey: string }
  | { kind: 'page'; route: string; label: string };

type Columns = { focus: string | null; view?: View; ids?: string[] };
export type TabGroup = { ids: string[]; active: string };
export type TabDrop = { target: string; before?: string };

export type SpaceState = {
  tiles: Tile[];
  /** Card IDs only. Each tab keeps its workspace session and borrows the same rectangle. */
  tabs?: TabGroup[];
  view: View;
  /** The card that has the keyboard and scrolls on its own; null when none. */
  focusedId: string | null;
  /** The card filling the Space, if any. */
  expandedId: string | null;
  nextId: number;
  nextZ: number;
  stack?: { ids: string[]; view: View; focus: string | null; size: Size; columns?: Columns };
  /** Terminal columns borrow the canvas, keeping freeform card positions and zoom intact. */
  columns?: Columns;
};

export type SpaceAction =
  | { type: 'add'; spec: TileSpec; size: Size; at?: Point; into?: TabDrop }
  | { type: 'group'; ids: string[]; active: string; size: Size; into?: TabDrop }
  | { type: 'dock'; paneId: string; size: Size; into: TabDrop }
  | { type: 'detach'; id: string; size: Size; at?: Point }
  | { type: 'move'; id: string; x: number; y: number }
  | { type: 'resize'; id: string; rect: Rect }
  | { type: 'focus'; id: string | null }
  | { type: 'close'; id: string; size?: Size }
  | { type: 'stack'; ids: string[] | null; size: Size }
  | { type: 'columns'; size: Size; ids?: string[] }
  | { type: 'expand'; id: string }
  | { type: 'view'; view: View }
  | { type: 'canvas'; previous: Size; size: Size }
  | { type: 'arrange'; size: Size }
  | { type: 'fit'; size: Size }
  | { type: 'load'; state: SpaceState };

export const MAX_TILES = 12;
export const MIN_TILE: Size = { w: 300, h: 220 };
export const GAP = 28;
/**
 * Room kept clear when the cards are fitted in view: the floating pills at
 * the top, the bar at the bottom, a margin at the sides.
 */
export const FIT_INSET = { top: 64, side: 66, bottom: 112 } as const;

const DEFAULT_SIZE: Record<TileKind, Size> = {
  chat: { w: 440, h: 620 },
  agents: { w: 960, h: 620 },
  terminal: { w: 760, h: 480 },
  machine: { w: 560, h: 390 },
  page: { w: 980, h: 660 },
};

const ZOOM_STEPS = [0.2, 0.25, 0.33, 0.5, 0.67, 0.75, 0.9, 1, 1.25, 1.5, 2, 2.5];

const round = (n: number) => Math.round(n);

export function tileTitle(t: Tile): string {
  switch (t.kind) {
    case 'chat':
      return 'Agent chat';
    case 'agents':
      return 'Agents';
    case 'page':
      return t.label;
    case 'terminal':
      return 'Terminal';
    case 'machine':
      return 'Machine';
  }
}

export function boundsOf(tiles: readonly Rect[]): Rect | null {
  if (tiles.length === 0) return null;
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const t of tiles) {
    x0 = Math.min(x0, t.x);
    y0 = Math.min(y0, t.y);
    x1 = Math.max(x1, t.x + t.w);
    y1 = Math.max(y1, t.y + t.h);
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** The room the cards are fitted into: the canvas less FIT_INSET. */
function fitRoom(size: Size): Size {
  return { w: Math.max(1, size.w - 2 * FIT_INSET.side), h: Math.max(1, size.h - FIT_INSET.top - FIT_INSET.bottom) };
}

export function fitTiles(tiles: readonly Rect[], size: Size): View {
  const b = boundsOf(tiles);
  if (!b) return { x: 0, y: 0, k: 1 };
  const v = fitView(b, fitRoom(size), 0, 1);
  return { x: v.x + FIT_INSET.side, y: v.y + FIT_INSET.top, k: v.k };
}

/** The next round zoom level above (`dir` 1) or below (`dir` -1) `k`. */
export function stepZoom(k: number, dir: 1 | -1): number {
  const eps = 0.001;
  if (dir === 1) return ZOOM_STEPS.find((s) => s > k + eps) ?? MAX_ZOOM;
  return [...ZOOM_STEPS].reverse().find((s) => s < k - eps) ?? MIN_ZOOM;
}

/**
 * Where an expanded card goes: in world coordinates, with the scale that
 * cancels the view's zoom, so on screen it fills the window at full size,
 * `pad` pixels in from every edge. The card stays where it is in the DOM, so
 * a page or a terminal inside it is not started again.
 */
export function expandedRect(view: View, size: Size, pad: number): Rect & { scale: number } {
  return {
    x: (pad - view.x) / view.k,
    y: (pad - view.y) / view.k,
    w: Math.max(MIN_TILE.w, size.w - 2 * pad),
    h: Math.max(MIN_TILE.h, size.h - 2 * pad),
    scale: 1 / view.k,
  };
}

/** Top to bottom, then left to right: cards within 120px of each other in height count as one row. */
function readingOrder(tiles: readonly Tile[]): Tile[] {
  return [...tiles].sort((a, b) => (Math.abs(a.y - b.y) > 120 ? a.y - b.y : a.x - b.x));
}

/**
 * Rows of cards, left to right in the order they read on screen (top to
 * bottom, then left to right), wrapping at `rowWidth`. Sizes are kept; the
 * result is in the same order as the input.
 */
export function arrangeTiles(tiles: readonly Tile[], rowWidth: number): Tile[] {
  const order = readingOrder(tiles);
  const placed = new Map<string, { x: number; y: number }>();
  let x = 0;
  let y = 0;
  let rowH = 0;
  for (const t of order) {
    if (x > 0 && x + t.w > rowWidth) {
      x = 0;
      y += rowH + GAP;
      rowH = 0;
    }
    placed.set(t.id, { x, y });
    x += t.w + GAP;
    rowH = Math.max(rowH, t.h);
  }
  return tiles.map((t) => ({ ...t, ...placed.get(t.id)! }));
}

/** A row width that makes the arrangement roughly as wide as the window is. */
/**
 * The row width that shows the arranged cards largest in a window of `size`.
 * Every width at which a row could end is tried (the widths of runs of cards
 * in reading order); with at most MAX_TILES cards that is a handful.
 */
function rowWidthFor(tiles: readonly Tile[], size: Size): number {
  const order = readingOrder(tiles);
  const room = fitRoom(size);
  const candidates = new Set<number>();
  for (let i = 0; i < order.length; i++) {
    let run = 0;
    for (let j = i; j < order.length; j++) {
      run += order[j]!.w + (j > i ? GAP : 0);
      candidates.add(run);
    }
  }
  let best = Math.max(0, ...tiles.map((t) => t.w));
  let bestScale = -1;
  for (const width of [...candidates].sort((a, b) => a - b)) {
    const b = boundsOf(arrangeTiles(tiles, width));
    if (!b) continue;
    const scale = Math.min(room.w / b.w, room.h / b.h);
    // On a tie the wider row wins: fewer rows read better.
    if (scale >= bestScale - 1e-9) {
      bestScale = Math.max(scale, bestScale);
      best = width;
    }
  }
  return best;
}

function sameSpot(a: TileSpec, t: Tile): boolean {
  if (a.kind !== t.kind) return false;
  if (a.kind === 'chat' || a.kind === 'agents') return true;
  if (a.kind === 'page') return t.kind === 'page' && t.route === a.route;
  if (a.kind === 'machine') return t.kind === 'machine' && t.machineKey === a.machineKey;
  return t.kind === 'terminal' && t.paneId === a.paneId;
}

export const canTab = (t: Tile) => t.kind === 'terminal' || t.kind === 'chat';

// Also used when restoring saved layouts. Never let one card belong to two groups.
function readTabs(raw: unknown, tiles: Tile[]): TabGroup[] {
  if (!Array.isArray(raw)) return [];
  const available = new Set(tiles.filter(canTab).map(t => t.id));
  const groups: TabGroup[] = [];
  for (const group of raw.slice(0, MAX_TILES)) {
    if (!Array.isArray(group?.ids)) continue;
    const ids = [...new Set<string>(group.ids.slice(0, MAX_TILES))].filter(id => available.has(id));
    if (ids.length < 2) continue;
    ids.forEach(id => available.delete(id));
    groups.push({ ids, active: ids.includes(group.active) ? group.active : ids[0]! });
  }
  return groups;
}

/** Columns show every terminal. A temporary side pane only borrows its own tabs. */
export function canvasTabs(state: SpaceState): TabGroup[] {
  if (!state.tabs || state.columns) return [];
  return state.stack ? readTabs(state.tabs, canvasTiles(state)) : state.tabs;
}

function activeTab(state: SpaceState, id: string) {
  return state.tabs?.find(g => g.ids.includes(id))?.active ?? id;
}

function withoutTabs(state: SpaceState, ids: string[], successor?: string | null) {
  return (state.tabs ?? []).flatMap(g => {
    const keep = g.ids.filter(id => !ids.includes(id));
    if (keep.length < 2) return [];
    const active = successor && keep.includes(successor) ? successor
      : keep.includes(g.active) ? g.active : keep[g.ids.indexOf(g.active)] ?? keep.at(-1)!;
    return [{ ids: keep, active }];
  });
}

function moveTogether(state: SpaceState, id: string, rect: Partial<Rect>) {
  const ids = state.tabs?.find(g => g.ids.includes(id))?.ids ?? [id];
  return { ...state, tiles: state.tiles.map(t => ids.includes(t.id) ? { ...t, ...rect } : t) };
}

function raise(state: SpaceState, id: string): SpaceState {
  const top = Math.max(0, ...state.tiles.map((t) => t.z));
  const tile = state.tiles.find((t) => t.id === id);
  if (!tile) return state;
  const group = !state.columns && state.tabs?.find(g => g.ids.includes(id));
  if (group && group.active !== id) {
    state = { ...state, tabs: state.tabs!.map(g => g === group ? { ...g, active: id } : g),
      expandedId: state.expandedId && group.ids.includes(state.expandedId) ? id : state.expandedId };
  }
  if (tile.z === top && state.focusedId === id) return state;
  if (state.columns || tile.z === top) return { ...state, focusedId: id };
  return {
    ...state,
    focusedId: id,
    tiles: state.tiles.map((t) => (t.id === id || (group && group.ids.includes(t.id)) ? { ...t, z: state.nextZ } : t)),
    nextZ: state.nextZ + 1,
  };
}

/** Drop in canvas pixels, with room to grab the title bar even at the edges. */
function dropPosition(at: Point, dim: Size, size: Size, view: View): Point {
  const { k } = view;
  const left = Math.max(8, Math.min(at.x - dim.w * k / 2, size.w - dim.w * k - 8));
  const top = Math.max(FIT_INSET.top, Math.min(at.y - dim.h * k / 2, size.h - dim.h * k - FIT_INSET.bottom));
  return { x: round((left - view.x) / k), y: round((top - view.y) / k) };
}

/** Terminals focus individually. For machines, keep the whole collection as large as possible. */
function freeSpot(tiles: Tile[], centre: Point, dim: Size, fit?: Size): Point {
  const clear = (p: Point) => tiles.every(t =>
    p.x >= t.x + t.w + GAP || p.x + dim.w + GAP <= t.x || p.y >= t.y + t.h + GAP || p.y + dim.h + GAP <= t.y);
  if (clear(centre)) return centre;
  const distance = (p: Point) => Math.hypot(p.x - centre.x, p.y - centre.y);
  const scale = (p: Point) => fit ? fitTiles([...tiles, { ...p, ...dim }], fit).k : 0;
  return tiles.flatMap(t => [
    { x: t.x, y: t.y + t.h + GAP }, { x: t.x + t.w + GAP, y: t.y },
    { x: t.x - dim.w - GAP, y: t.y }, { x: t.x, y: t.y - dim.h - GAP },
  ]).filter(clear).sort((a, b) => scale(b) - scale(a) || distance(a) - distance(b))[0]!;
}

function fullyVisible(t: Tile, { x, y, k }: View, size: Size) {
  return x + t.x * k >= 0 && x + (t.x + t.w) * k <= size.w &&
    y + t.y * k >= FIT_INSET.top && y + (t.y + t.h) * k <= size.h - FIT_INSET.bottom;
}

function addTile(state: SpaceState, spec: TileSpec, size: Size, at?: Point): SpaceState {
  const there = state.tiles.find((t) => sameSpot(spec, t));
  if (there) {
    if (at && state.tabs?.some(g => g.ids.includes(there.id))) {
      return spaceReducer(state, { type: 'detach', id: there.id, size, at });
    }
    const next = { ...raise(state, there.id), expandedId: null };
    if (at) return spaceReducer(next, { type: 'move', id: there.id, ...dropPosition(at, there, size, state.view) });
    return fullyVisible(there, state.view, size) && state.view.k >= 0.8 ? next : { ...next, view: fitTiles([there], size) };
  }
  if (state.tiles.length >= MAX_TILES) return state;

  const dim = DEFAULT_SIZE[spec.kind];
  // The middle of what is on screen, stepping down and right past a card already there.
  let x = round((size.w / 2 - state.view.x) / state.view.k - dim.w / 2);
  let y = round((size.h / 2 - state.view.y) / state.view.k - dim.h / 2);
  const autoPlace = !at && (spec.kind === 'terminal' || spec.kind === 'machine');
  if (at) ({ x, y } = dropPosition(at, dim, size, state.view));
  else if (autoPlace) ({ x, y } = freeSpot(state.tiles, { x, y }, dim, spec.kind === 'machine' ? size : undefined));
  else while (state.tiles.some((t) => Math.abs(t.x - x) < 8 && Math.abs(t.y - y) < 8)) {
    x += 36;
    y += 36;
  }
  const id = `t${state.nextId}`;
  const tile = {
    ...spec,
    id,
    x,
    y,
    w: dim.w,
    h: dim.h,
    z: state.nextZ,
  } as Tile;
  return {
    ...state,
    tiles: [...state.tiles, tile],
    view: autoPlace ? fitTiles(spec.kind === 'machine' ? [...state.tiles, tile] : [tile], size) : state.view,
    focusedId: id,
    expandedId: null,
    nextId: state.nextId + 1,
    nextZ: state.nextZ + 1,
  };
}

function canvasTiles(state: SpaceState) {
  const ids = state.columns?.ids;
  return state.tiles.filter(t => t.kind !== 'terminal' || (!state.stack?.ids.includes(t.paneId) && (!ids || ids.includes(t.paneId))));
}

/** Up to three terminals across, using a second row for four. Keep headers legible at narrow sizes. */
export function canvasLayout(state: SpaceState, size: Size): SpaceState {
  if (!state.columns) return state;
  const visible = canvasTiles(state);
  const panes = visible.filter(t => t.kind === 'terminal');
  const rows = Math.max(1, Math.ceil(panes.length / 3));
  const across = Math.max(1, Math.ceil(panes.length / rows));
  const width = Math.max(1, size.w - 24);
  const height = Math.max(1, size.h - 64 - 92);
  const k = clampZoom(Math.min(1, width / across / 320, height / rows / 220));
  const rowHeight = height / rows / k;
  const tiles = visible.map(t => {
    const i = t.kind === 'terminal' ? panes.indexOf(t) : -1;
    if (i < 0) return t;
    const row = Math.floor(i / across);
    const cols = Math.min(across, panes.length - row * across);
    const columnWidth = width / cols / k;
    return { ...t, x: (i % across) * columnWidth, y: row * rowHeight, w: columnWidth, h: rowHeight };
  });
  return { ...state, tiles, view: state.columns.view ?? { x: 12, y: 64, k } };
}

function inView(t: Tile, { x, y, k }: View, size: Size) {
  return x + t.x * k < size.w && x + (t.x + t.w) * k > 0 &&
    y + t.y * k < size.h - FIT_INSET.bottom && y + (t.y + t.h) * k > FIT_INSET.top;
}

function visibleView(tiles: Tile[], view: View, size: Size): View {
  return tiles.some(t => inView(t, view, size)) ? view : fitTiles(tiles, size);
}

export function spaceReducer(state: SpaceState, action: SpaceAction): SpaceState {
  switch (action.type) {
    case 'dock': {
      // The ADE references workspace panes, including ones borrowed by the side tray.
      const { size, paneId, into } = action;
      if (paneId === into.target && state.stack?.ids.includes(paneId)) return state;
      const next = state.stack ? spaceReducer(state, { type: 'columns', ids: state.stack.ids, size }) : state;
      const card = (pane: string) => canvasTiles(next).find(t => t.kind === 'terminal' && t.paneId === pane)?.id;
      const target = card(into.target);
      if (!target || next.stack) return state;
      const before = into.before && card(into.before);
      return spaceReducer(next, { type: 'add', spec: { kind: 'terminal', paneId }, size, into: { target, before } });
    }
    case 'group': {
      const { into } = action;
      let ids = [...new Set(action.ids)];
      if (!ids.includes(action.active)) return state;
      if (into) {
        const strip = canvasTabs(state).find(g => g.ids.includes(into.target))?.ids ?? [into.target];
        const slot = into.before ? strip.indexOf(into.before) : strip.length;
        if (slot < 0) return state;
        // Compute the slot before removing the dragged tab, including moves within one strip.
        const rest = (id: string) => !action.ids.includes(id);
        ids = [...strip.slice(0, slot).filter(rest), ...ids, ...strip.slice(slot).filter(rest)];
        if (ids.length === strip.length && ids.every(id => strip.includes(id))) {
          const tabs = state.tabs?.map(g => {
            if (!g.ids.includes(into.target)) return g;
            // A pane borrowed by the side tray keeps its slot until it returns.
            let i = 0;
            return { ...g, ids: g.ids.map(id => strip.includes(id) ? ids[i++]! : id) };
          });
          return raise({ ...state, tabs }, action.active);
        }
      }
      const available = canvasTiles(state).filter(t => state.columns ? t.kind === 'terminal' : canTab(t));
      if (ids.length < 2 || !ids.every(id => available.some(t => t.id === id))) return state;
      const anchor = available.find(t => t.id === (into?.target ?? ids[0]))!;
      const { x, y, w, h } = anchor;
      const tabs = [...withoutTabs(state, ids), { ids, active: action.active }];
      let next = moveTogether({ ...state, tabs, columns: undefined, expandedId: null, focusedId: null },
        action.active, { x, y, w, h });
      // Stack 3 can expose just part of a group. Leave the rest beside the new group.
      const leftover = state.tabs?.find(g => g.ids.includes(anchor.id))?.ids.find(id => !ids.includes(id));
      if (leftover) next = moveTogether(next, leftover, freeSpot(next.tiles, { x: x + w + GAP, y }, anchor, action.size));
      if (state.columns || leftover) next.view = fitTiles(canvasTiles(next), action.size);
      else if (!fullyVisible(anchor, state.view, action.size)) next.view = fitTiles([anchor], action.size);
      return raise(next, action.active);
    }
    case 'detach': {
      const tile = state.tiles.find(t => t.id === action.id);
      if (!tile || !canTab(tile) || (!action.at && !canvasTabs(state).some(g => g.ids.includes(tile.id)))) return state;
      const next = { ...state, columns: undefined, tabs: withoutTabs(state, [tile.id]), focusedId: null, expandedId: null };
      // The pointer holds the title bar, so clamp that bar to the screen.
      const point = action.at
        ? dropPosition(action.at, { w: tile.w, h: 36 / state.view.k }, action.size, state.view)
        : freeSpot(canvasTiles(state), { x: tile.x + tile.w + GAP, y: tile.y }, tile, action.size);
      const moved = moveTogether(next, tile.id, point);
      if (!action.at) moved.view = fitTiles(canvasTiles(moved), action.size);
      return raise(moved, tile.id);
    }
    case 'columns': {
      if (state.columns && !state.stack && !action.ids) {
        const { columns, ...free } = state;
        const restore = free.tiles.find(t => t.id === columns.focus && inView(t, free.view, action.size));
        return { ...free, focusedId: restore ? activeTab(free, restore.id) : null };
      }
      const missing = (action.ids ?? state.stack?.ids ?? []).filter(id => !state.tiles.some(t => t.kind === 'terminal' && t.paneId === id));
      if (state.tiles.length + missing.length > MAX_TILES) return state;
      const size = state.stack?.size ?? action.size;
      let next = state.stack ? spaceReducer(state, { type: 'stack', ids: null, size }) : state;
      // A side-only session becomes a normal canvas card when brought across.
      const view = next.view;
      const focus = next.columns ? next.columns.focus : next.focusedId;
      for (const paneId of missing) next = addTile(next, { kind: 'terminal', paneId }, size);
      const panes = next.tiles.filter(t => t.kind === 'terminal' && (!action.ids || action.ids.includes(t.paneId)));
      const focusedId = panes.find(t => t.id === next.focusedId)?.id ?? panes[0]?.id ?? null;
      return { ...next, view, columns: { focus, ids: action.ids }, focusedId, expandedId: null };
    }
    case 'add': {
      if (action.into) {
        const { into, spec, size } = action;
        if (spec.kind !== 'terminal' || !canvasTiles(state).some(t => t.id === into.target && canTab(t))) return state;
        const next = canvasTiles(state).some(t => sameSpot(spec, t)) ? state
          : spaceReducer(state, { type: 'add', spec, size });
        const tile = canvasTiles(next).find(t => sameSpot(spec, t));
        if (!tile) return state;
        return spaceReducer({ ...next, view: state.view }, { type: 'group', ids: [tile.id], active: tile.id, size, into });
      }
      if (!state.columns) return addTile(state, action.spec, action.size, action.at);
      const { columns, ...free } = state;
      if (action.spec.kind !== 'terminal') return addTile(free, action.spec, action.size, action.at);
      const next = addTile(state, action.spec, action.size);
      const ids = columns.ids && !columns.ids.includes(action.spec.paneId) ? [...columns.ids, action.spec.paneId] : columns.ids;
      const focus = columns.focus && !state.tiles.some(t => t.id === columns.focus) ? next.focusedId : columns.focus;
      return { ...next, view: state.view, columns: { focus, ids } };
    }
    case 'move':
      return moveTogether(state, action.id, { x: round(action.x), y: round(action.y) });
    case 'resize':
      return moveTogether(state, action.id, {
        x: round(action.rect.x), y: round(action.rect.y),
        w: Math.max(MIN_TILE.w, round(action.rect.w)), h: Math.max(MIN_TILE.h, round(action.rect.h)),
      });
    case 'focus':
      if (action.id === null) return state.focusedId === null ? state : { ...state, focusedId: null };
      return raise(state, action.id);
    case 'close': {
      const group = canvasTabs(state).find(g => g.active === action.id);
      const index = group?.ids.indexOf(action.id) ?? -1;
      const peer = group?.ids[index + 1] ?? group?.ids[index - 1] ?? null;
      const next = {
        ...state,
        ...(state.tabs && { tabs: withoutTabs(state, [action.id], peer) }),
        tiles: state.tiles.filter((t) => t.id !== action.id),
        focusedId: state.focusedId === action.id ? peer : state.focusedId,
        expandedId: state.expandedId === action.id ? peer : state.expandedId,
      };
      if (action.size) next.view = visibleView(canvasTiles(next), state.view, action.size);
      if (state.columns) {
        next.columns = { ...state.columns, view: undefined };
        next.focusedId ??= canvasTiles(next).find(t => t.kind === 'terminal')?.id ?? null;
      }
      return next;
    }
    case 'stack': {
      if (action.ids === null) {
        const { stack, ...rest } = state;
        if (!stack) return state;
        const restore = state.tiles.find(t => t.id === stack.focus);
        const focusedId = restore ? stack.columns ? restore.id : activeTab(rest, restore.id) : null;
        return { ...rest, columns: stack.columns, view: visibleView(state.tiles, stack.view, stack.size), focusedId };
      }
      const saved = state.stack ?? { view: state.view, focus: state.focusedId, size: action.size, columns: state.columns };
      const next = { ...state, columns: undefined, stack: { ...saved, ids: action.ids }, focusedId: null, expandedId: null };
      return { ...next, view: fitTiles(canvasTiles(next), action.size) };
    }
    case 'expand': {
      if (state.expandedId === action.id) return { ...state, expandedId: null };
      if (!state.tiles.some((t) => t.id === action.id)) return state;
      return { ...raise(state, action.id), expandedId: action.id };
    }
    case 'view':
      return state.columns ? { ...state, columns: { ...state.columns, view: action.view } } : { ...state, view: action.view };
    case 'canvas': {
      // Follow the available room only while the user has left the cards fitted.
      const fit = fitTiles(canvasTiles(state), action.previous);
      const { x, y, k } = state.view;
      if (x !== fit.x || y !== fit.y || k !== fit.k) return state;
      return { ...state, view: fitTiles(canvasTiles(state), action.size) };
    }
    case 'arrange': {
      if (state.columns) return { ...state, columns: { ...state.columns, view: undefined } };
      const onePerGroup = state.tiles.filter(t => activeTab(state, t.id) === t.id);
      const arranged = arrangeTiles(onePerGroup, rowWidthFor(onePerGroup, action.size));
      const tiles = state.tiles.map(t => {
        const { x, y } = arranged.find(a => a.id === activeTab(state, t.id))!;
        return { ...t, x, y };
      });
      return {
        ...state,
        tiles,
        view: fitTiles(tiles, action.size),
        expandedId: null,
      };
    }
    case 'fit':
      if (state.columns) return { ...state, columns: { ...state.columns, view: undefined } };
      return {
        ...state,
        view: fitTiles(canvasTiles(state), action.size),
        expandedId: null,
      };
    case 'load':
      return action.state;
  }
}

/** A new Space: the chat beside the agents board, fitted in the window. */
export function defaultSpace(size: Size): SpaceState {
  const agents: Tile = {
    id: 't1',
    kind: 'agents',
    x: 0,
    y: 0,
    ...DEFAULT_SIZE.agents,
    z: 1,
  };
  const chat: Tile = {
    id: 't2',
    kind: 'chat',
    x: agents.w + GAP,
    y: 0,
    ...DEFAULT_SIZE.chat,
    z: 2,
  };
  const tiles = [agents, chat];
  return {
    tiles,
    view: fitTiles(tiles, size),
    focusedId: null,
    expandedId: null,
    nextId: 3,
    nextZ: 3,
  };
}

// ---------------------------------------------------------------- remembered

const SAVE_VERSION = 1;
const LIMIT = 100_000; // a card further out than this was not put there by hand

/** Only Paradev can reconnect after an app restart. Its own live list must still match. */
export function isExternalPane(id: string): boolean {
  const [owner, ...parts] = id.split('/');
  return owner === 'paradev' && (parts.length === 2 || parts.length === 3) && parts.every(p => WORKSPACE_ID_RE.test(p));
}

export function remoteHost(id: string): string | null {
  const parts = id.split('/');
  return parts.length === 4 && isExternalPane(id) ? parts[1]! : null;
}

export function serialize(state: SpaceState): string {
  const columns = state.columns ?? state.stack?.columns;
  const ids = columns?.ids?.filter(id => isExternalPane(id) && state.tiles.some(t => t.kind === 'terminal' && t.paneId === id));
  const tiles = state.tiles.filter(t => t.kind !== 'terminal' || isExternalPane(t.paneId));
  return JSON.stringify({
    v: SAVE_VERSION,
    columns: ids ? (ids.length ? ids : undefined) : columns && state.tiles.some(t => t.kind === 'terminal' && isExternalPane(t.paneId)) ? true : undefined,
    view: state.stack?.view ?? state.view,
    tiles, tabs: state.tabs && readTabs(state.tabs, tiles),
  });
}

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const inRange = (v: unknown): v is number => num(v) && Math.abs(v) <= LIMIT;

function readTile(raw: unknown): Tile | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== 'string' || !/^t\d{1,6}$/.test(r.id)) return null;
  if (!inRange(r.x) || !inRange(r.y) || !num(r.w) || !num(r.h) || !num(r.z)) return null;
  if (r.w < MIN_TILE.w || r.h < MIN_TILE.h || r.w > 6000 || r.h > 6000 || r.z < 0) return null;
  const base = {
    id: r.id,
    x: round(r.x),
    y: round(r.y),
    w: round(r.w),
    h: round(r.h),
    z: Math.floor(r.z),
  };
  switch (r.kind) {
    case 'machine':
      return typeof r.machineKey === 'string' && MACHINE_KEY_RE.test(r.machineKey)
        ? { ...base, kind: 'machine', machineKey: r.machineKey } : null;
    case 'terminal':
      return typeof r.paneId === 'string' && isExternalPane(r.paneId) ? { ...base, kind: 'terminal', paneId: r.paneId } : null;
    case 'chat':
      return { ...base, kind: 'chat' };
    case 'agents':
      return { ...base, kind: 'agents' };
    case 'page':
      // Only a page from the list; the label is whatever was shown, cut to size.
      if (typeof r.route !== 'string' || matchAppRoute(r.route) !== r.route) return null;
      return {
        ...base,
        kind: 'page',
        route: r.route,
        label: typeof r.label === 'string' ? r.label.slice(0, 80) : r.route,
      };
    default:
      return null;
  }
}

/** The saved Space, or the first one when nothing usable was saved. Never throws. */
export function parseSaved(raw: string | null, size: Size): SpaceState {
  let data: unknown;
  try {
    data = raw ? JSON.parse(raw) : null;
  } catch {
    data = null;
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return defaultSpace(size);
  const d = data as Record<string, unknown>;
  if (d.v !== SAVE_VERSION || !Array.isArray(d.tiles)) return defaultSpace(size);

  const tiles: Tile[] = [];
  for (const item of d.tiles) {
    const t = readTile(item);
    if (!t || tiles.length >= MAX_TILES) continue;
    if (tiles.some((o) => o.id === t.id)) continue;
    if (tiles.some((o) => sameSpot(t, o))) continue;
    tiles.push(t);
  }

  const v = (typeof d.view === 'object' && d.view !== null ? d.view : {}) as Record<string, unknown>;
  const view: View = inRange(v.x) && inRange(v.y) && num(v.k) ? { x: v.x, y: v.y, k: clampZoom(v.k) } : fitTiles(tiles, size);

  const nextId = Math.max(0, ...tiles.map((t) => Number(t.id.slice(1)))) + 1;
  const nextZ = Math.max(0, ...tiles.map((t) => t.z)) + 1;
  const saved = d.columns;
  const ids = Array.isArray(saved) ? tiles.flatMap(t => t.kind === 'terminal' && saved.includes(t.paneId) ? [t.paneId] : []) : undefined;
  const columns = ids?.length || (saved === true && tiles.some(t => t.kind === 'terminal'));
  const tabs = readTabs(d.tabs, tiles);
  return { tiles, view: visibleView(tiles, view, size), focusedId: null, expandedId: null, nextId, nextZ,
    ...(tabs.length && { tabs }), ...(columns && { columns: { focus: null, ids } }) };
}
