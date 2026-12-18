import { describe, expect, test } from 'vitest';
import {
  MAX_TILES,
  MIN_TILE,
  FIT_INSET,
  arrangeTiles,
  boundsOf,
  canvasLayout,
  canvasTabs,
  defaultSpace,
  remoteHost,
  isExternalPane,
  expandedRect,
  parseSaved,
  serialize,
  spaceReducer,
  stepZoom,
  tileTitle,
  type SpaceState,
  type Tile,
} from '../src/renderer/space/space-model';

const SIZE = { w: 1400, h: 860 };
const start = () => defaultSpace(SIZE);
const add = (s: SpaceState, spec: Parameters<typeof spaceReducer>[1] & { type: 'add' }) => spaceReducer(s, spec);
let seq = 0;
const term = (paneId = `pane-${++seq}`) =>
  ({ type: 'add', spec: { kind: 'terminal', paneId }, size: SIZE }) as const;
const overlap = (a: Tile, b: Tile) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

describe('chat tabs', () => {
  const three = ['paradev/ws/a', 'paradev/ws/b', 'paradev/ws/c'].reduce((s, id) => add(s, term(id)), start());
  const [a, b, c] = three.tiles.slice(-3).map(t => t.id) as [string, string, string];
  const join = (s: SpaceState, ids = [a, b, c], active = b) => spaceReducer(s, { type: 'group', ids, active, size: SIZE });
  const rect = (s: SpaceState, id: string) => {
    const { x, y, w, h } = s.tiles.find(t => t.id === id)!;
    return { x, y, w, h };
  };

  test('dropping a workspace chat inserts it into an existing strip without moving the destination', () => {
    const s = join(three, [a, b], a);
    const inserted = add(s, { ...term('paradev/ws/d'), into: { target: a, before: b } });
    const d = inserted.tiles.at(-1)!.id;
    expect(canvasTabs(inserted)).toEqual([{ ids: [a, d, b], active: d }]);
    expect(rect(inserted, d)).toEqual(rect(s, a));
    expect(inserted.tiles.length).toBe(s.tiles.length + 1);
    const first = add(inserted, { ...term('paradev/ws/c'), into: { target: d, before: a } });
    expect(canvasTabs(first)).toEqual([{ ids: [c, a, d, b], active: c }]);
    expect(rect(first, c)).toEqual(rect(s, a));
    expect(first.tiles).toHaveLength(inserted.tiles.length);
    expect(add(first, { ...term('paradev/ws/extra'), into: { target: 'stale' } })).toBe(first);
  });

  test('reorders a tab at either end and between two others without splitting or shifting the bubble', () => {
    const s = join(three);
    const move = (state: SpaceState, id: string, target: string, before?: string) =>
      spaceReducer(state, { type: 'group', ids: [id], active: id, into: { target, before }, size: SIZE });
    const left = move(s, c, b, a);
    expect(canvasTabs(left)).toEqual([{ ids: [c, a, b], active: c }]);
    const middle = move(left, b, c, a);
    expect(canvasTabs(middle)).toEqual([{ ids: [c, b, a], active: b }]);
    const last = move(middle, c, b);
    expect(canvasTabs(last)).toEqual([{ ids: [b, a, c], active: c }]);
    expect(canvasTabs(move(last, a, c, a))).toEqual([{ ids: [b, a, c], active: a }]);
    expect(last.view).toEqual(s.view);
    expect(last.tiles.map(t => t.id)).toEqual(s.tiles.map(t => t.id));
    expect(rect(last, c)).toEqual(rect(s, a));
  });

  test('a self-drop in the side stack keeps the side layout', () => {
    const side = spaceReducer(three, { type: 'stack', ids: ['paradev/ws/a', 'paradev/ws/b'], size: SIZE });
    const paneId = 'paradev/ws/a';
    for (const before of [undefined, paneId]) {
      expect(spaceReducer(side, { type: 'dock', paneId, into: { target: paneId, before }, size: SIZE })).toBe(side);
    }
  });

  test('reorders only visible tabs while a side pane borrows one from the middle', () => {
    const side = spaceReducer(join(three), { type: 'stack', ids: ['paradev/ws/b'], size: SIZE });
    const changed = spaceReducer(side, { type: 'group', ids: [c], active: c, into: { target: a, before: a }, size: SIZE });
    expect(canvasTabs(changed)).toEqual([{ ids: [c, a], active: c }]);
    const back = spaceReducer(changed, { type: 'stack', ids: null, size: SIZE });
    expect(canvasTabs(back)).toEqual([{ ids: [c, b, a], active: c }]);
  });

  test('one workspace drop in Stack 3 groups only the requested terminals', () => {
    const s = spaceReducer(three, { type: 'columns', ids: ['paradev/ws/a', 'paradev/ws/b'], size: SIZE });
    const next = add(s, { ...term('paradev/ws/c'), into: { target: b, before: b } });
    expect(canvasTabs(next)).toEqual([{ ids: [c, b], active: c }]);
    expect(rect(next, b)).toEqual(rect(three, b));
    expect(rect(next, a)).toEqual(rect(three, a));
    expect(next.tiles.length).toBe(three.tiles.length);
  });

  test('docking side-only sessions from Terminal brings them onto the canvas without losing their neighbor', () => {
    const side = spaceReducer(start(), { type: 'stack', ids: ['one', 'two', 'three'], size: SIZE });
    const paired = spaceReducer(side, { type: 'dock', paneId: 'two', into: { target: 'one', before: 'one' }, size: SIZE });
    const [one, two, other] = paired.tiles.filter(t => t.kind === 'terminal');
    expect(paired.stack).toBeUndefined();
    expect(other?.paneId).toBe('three');
    expect(canvasTabs(paired)).toEqual([{ ids: [two!.id, one!.id], active: two!.id }]);
    const reordered = spaceReducer(paired, { type: 'dock', paneId: 'two', into: { target: 'two' }, size: SIZE });
    expect(canvasTabs(reordered)).toEqual([{ ids: [one!.id, two!.id], active: two!.id }]);
    expect(spaceReducer(side, { type: 'dock', paneId: 'two', into: { target: 'missing' }, size: SIZE })).toBe(side);
  });

  test('dragging a single tab onto blank canvas moves that bubble and does not duplicate its session', () => {
    const s = spaceReducer(three, { type: 'columns', size: SIZE });
    const moved = spaceReducer(s, { type: 'detach', id: a, size: SIZE, at: { x: 440, y: 300 } });
    expect(moved.columns).toBeUndefined();
    expect(rect(moved, a)).not.toEqual(rect(three, a));
    expect(moved.focusedId).toBe(a);
    expect(moved.tiles.map(t => t.id)).toEqual(three.tiles.map(t => t.id));
  });

  test('Stack 3 joins into one free bubble and changing the selected tab keeps its bounds and fullscreen', () => {
    const s = join(spaceReducer(three, { type: 'columns', size: SIZE }));
    expect(s.columns).toBeUndefined();
    expect(canvasTabs(s)).toEqual([{ ids: [a, b, c], active: b }]);
    expect(s.tiles.map(t => t.id)).toEqual(three.tiles.map(t => t.id));
    const moved = spaceReducer(s, { type: 'move', id: b, x: 80, y: 91 });
    const resized = spaceReducer(moved, { type: 'resize', id: b, rect: { x: 80, y: 91, w: 600, h: 390 } });
    const full = spaceReducer(resized, { type: 'expand', id: b });
    const focused = spaceReducer(full, { type: 'focus', id: a });
    expect(focused.expandedId).toBe(a);
    expect(focused.focusedId).toBe(a);
    expect(canvasTabs(focused)[0]).toEqual({ ids: [a, b, c], active: a });
    expect(rect(focused, a)).toEqual({ x: 80, y: 91, w: 600, h: 390 });
    const arranged = spaceReducer(focused, { type: 'arrange', size: SIZE });
    expect(rect(arranged, c)).toEqual(rect(arranged, a));
    expect(rect(arranged, a)).toEqual(rect(arranged, b));
  });

  test('pulling a tab out honors zoom and pan, keeps the remaining group and never creates or kills a session', () => {
    const state = { ...join(three), view: { x: 44, y: -80, k: .5 } };
    const detached = spaceReducer(state, { type: 'detach', id: b, at: { x: 980, y: 260 }, size: SIZE });
    expect(canvasTabs(detached)).toEqual([{ ids: [a, c], active: c }]);
    expect(detached.focusedId).toBe(b);
    expect(detached.view).toEqual(state.view);
    const { x, y, w } = rect(detached, b);
    expect(44 + (x + w / 2) * .5).toBeCloseTo(980);
    expect(-80 + y * .5).toBeGreaterThan(210);
    expect(-80 + y * .5).toBeLessThanOrEqual(260);
    const last = spaceReducer(detached, { type: 'detach', id: a, size: SIZE });
    expect(canvasTabs(last)).toEqual([]);
    expect(last.tiles.map(t => t.id)).toEqual(three.tiles.map(t => t.id));
    expect(overlap(last.tiles.find(t => t.id === a)!, last.tiles.find(t => t.id === c)!)).toBe(false);
  });

  test('moving one chat between groups, closing the current tab, and dropping from the sidebar leave peers available', () => {
    const chat = three.tiles.find(t => t.kind === 'chat')!.id;
    const two = join(join(three, [a, b]), [chat, c], c);
    const moved = join(two, [chat, c, b]);
    expect(canvasTabs(moved)).toEqual([{ ids: [chat, c, b], active: b }]);
    const closed = spaceReducer(moved, { type: 'close', id: b, size: SIZE });
    expect(closed.focusedId).toBe(c);
    expect(canvasTabs(closed)).toEqual([{ ids: [chat, c], active: c }]);
    const selected = add(closed, { type: 'add', spec: { kind: 'chat' }, size: SIZE });
    expect(canvasTabs(selected)[0]?.active).toBe(chat);
    const ungrouped = add(selected, { ...term('paradev/ws/c'), at: { x: 200, y: 300 } });
    expect(canvasTabs(ungrouped)).toEqual([]);
    expect(ungrouped.tiles).toHaveLength(three.tiles.length - 1);
    expect(join(three, [a, 't1', 'missing'], a)).toBe(three);
    expect(join(three, [a, a], a)).toBe(three);
  });

  test('pulling a large bubble out at high zoom keeps the grabbed title under the pointer', () => {
    const view = { x: -1010, y: 90, k: 2.5 };
    const s = spaceReducer({ ...join(three), view }, { type: 'detach', id: a, at: { x: 760, y: 455 }, size: SIZE });
    const top = rect(s, a).y * view.k + view.y;
    expect(top).toBeGreaterThan(400);
    expect(top).toBeLessThanOrEqual(455);
  });

  test('dropping near the right edge keeps the new bubble controls within reach', () => {
    const size = { w: 992, h: 780 };
    const view = { x: -900, y: 110, k: 1 };
    const s = spaceReducer({ ...join(three), view }, { type: 'detach', id: a, at: { x: 944, y: 330 }, size });
    const { x, w } = rect(s, a);
    expect(view.x + (x + w) * view.k).toBeLessThanOrEqual(size.w - 8);
  });

  test('joining after panning to a distant chat brings the tab strip into reach', () => {
    const group = join({ ...three, view: { x: -20_000, y: -1500, k: 1 } });
    const { x, y, w } = rect(group, b);
    const { view } = group;
    expect(view.x + x * view.k).toBeGreaterThanOrEqual(0);
    expect(view.x + (x + w) * view.k).toBeLessThanOrEqual(SIZE.w);
    expect(view.y + y * view.k).toBeGreaterThanOrEqual(FIT_INSET.top);
  });

  test('joining two chats from a fanned-out group leaves the third bubble reachable', () => {
    const columns = spaceReducer(join(three), { type: 'columns', size: SIZE });
    const pair = join(columns, [a, b], b);
    expect(canvasTabs(pair)).toEqual([{ ids: [a, b], active: b }]);
    expect(overlap(pair.tiles.find(t => t.id === a)!, pair.tiles.find(t => t.id === c)!)).toBe(false);
  });

  test('side panes borrow a member, Stack 3 fans tabs out and unstack restores their active tab', () => {
    const s = join(three);
    const side = spaceReducer(s, { type: 'stack', ids: ['paradev/ws/b'], size: SIZE });
    expect(canvasTabs(side)).toEqual([{ ids: [a, c], active: a }]);
    const back = spaceReducer(side, { type: 'stack', ids: null, size: SIZE });
    expect(canvasTabs(back)).toEqual(canvasTabs(s));
    const changed = spaceReducer(side, { type: 'focus', id: c });
    const resumed = spaceReducer(changed, { type: 'stack', ids: null, size: SIZE });
    expect(resumed.focusedId).toBe(canvasTabs(resumed)[0]!.active);
    const columns = spaceReducer(back, { type: 'columns', size: SIZE });
    expect(canvasTabs(columns)).toEqual([]);
    expect(canvasTabs(spaceReducer(columns, { type: 'columns', size: SIZE }))).toEqual(canvasTabs(s));
  });

  test('closing a tab next to a pinned one focuses the next tab still on the canvas', () => {
    const four = add(three, term('paradev/ws/four'));
    const d = four.focusedId!;
    const side = spaceReducer(join(four, [a, b, c, d]), { type: 'stack', ids: ['paradev/ws/c'], size: SIZE });
    const closed = spaceReducer({ ...side, focusedId: b }, { type: 'close', id: b, size: SIZE });
    expect(closed.focusedId).toBe(d);
    expect(canvasTabs(closed)).toEqual([{ ids: [a, d], active: d }]);
  });

  test('persists only live-addressable tab references and rejects bogus or overlapping groups', () => {
    const local = add(three, term('unrecoverable-private-shell'));
    const text = serialize(join(local, [local.focusedId!, c, a, b], a));
    expect(text).not.toContain('unrecoverable-private-shell');
    const saved = parseSaved(text, SIZE);
    expect(canvasTabs(saved)).toEqual([{ ids: [c, a, b], active: a }]);
    const forged = { ...JSON.parse(text), tabs: [null, {}, { ids: [a, a, 't1', 'dead'] },
      { ids: [b, a], active: 'bad' }, { ids: [b, c] }, { ids: 'x' }] };
    expect(canvasTabs(parseSaved(JSON.stringify(forged), SIZE))).toEqual([{ ids: [b, a], active: b }]);
  });
});

test('a mixed device layout survives relaunch with distinct host identities and refuses malformed references', () => {
  const local = 'paradev/ws/term';
  const remote = 'paradev/mini/ws/term';
  const saved = parseSaved(serialize(add(add(start(), term(local)), term(remote))), SIZE);
  expect(saved?.tiles.flatMap(t => t.kind === 'terminal' ? [t.paneId] : [])).toEqual([local, remote]);
  expect(remoteHost(local)).toBeNull();
  expect(remoteHost(remote)).toBe('mini');
  for (const bad of ['paradev/--local/ws/term', 'paradev/x/y/z/w', 'paradev/x//y', 'paradev/x/y/..', 'a/b/c/d']) {
    expect(remoteHost(bad)).toBeNull();
    expect(isExternalPane(bad)).toBe(false);
  }
});

test('Stack 3 keeps extra cards offstage until Unstack, even after fitting or reopening', () => {
  const ids = ['a', 'b', 'c', 'd'].map(name => 'paradev/ws/' + name);
  const original = ids.reduce((s, id) => add(s, term(id)), start());
  const trio = ids.slice(0, 3);
  const panes = (s: SpaceState) => canvasLayout(s, SIZE).tiles.flatMap(t => t.kind === 'terminal' ? [t.paneId] : []);
  const stacked = spaceReducer(original, { type: 'columns', ids: trio, size: SIZE });
  expect(panes(stacked)).toEqual(trio);
  expect(panes(spaceReducer(stacked, { type: 'fit', size: SIZE }))).toEqual(trio);
  expect(panes(parseSaved(serialize(stacked), SIZE))).toEqual(trio);
  expect(panes(spaceReducer(stacked, { type: 'columns', size: SIZE }))).toEqual(ids);
  expect(panes(add(stacked, term('added')))).toEqual([...trio, 'added']);
  const first = stacked.tiles.find(t => t.kind === 'terminal' && t.paneId === trio[0])!;
  expect(panes(spaceReducer(stacked, { type: 'close', id: first.id }))).toEqual(trio.slice(1));
  expect(stacked.focusedId).toBe(first.id);
});

test('reopening a parked pane restores focus on Unstack even though the new card has a different ID', () => {
  const free = add(add(start(), term('one')), term('two'));
  let stacked = spaceReducer(free, { type: 'columns', size: SIZE });
  stacked = spaceReducer(stacked, { type: 'close', id: free.focusedId!, size: SIZE });
  stacked = add(stacked, term('two'));
  const other = stacked.tiles.find(t => t.kind === 'terminal' && t.paneId === 'one')!;
  const changed = spaceReducer(stacked, { type: 'focus', id: other.id });
  expect(spaceReducer(changed, { type: 'columns', size: SIZE }).focusedId).toBe(stacked.focusedId);
});

describe('the first Space', () => {
  test('keeps a fitted view in bounds when the sidebar opens, without resetting a custom view', () => {
    const size = { w: 648, h: 640 };
    const change = { type: 'canvas', previous: SIZE, size } as const;
    const fitted = spaceReducer(start(), change);
    expect(fitted.view).toEqual(defaultSpace(size).view);
    expect(spaceReducer(fitted, { type: 'canvas', previous: size, size: SIZE }).view).toEqual(start().view);
    const custom = { ...start(), view: { x: -20, y: 12, k: 1.2 } };
    expect(spaceReducer(custom, change)).toBe(custom);
  });

  test('opens with the chat and the agents board, side by side, all of it in view', () => {
    const s = start();
    expect(s.tiles.map((t) => t.kind).sort()).toEqual(['agents', 'chat']);
    const [a, b] = s.tiles as [Tile, Tile];
    expect(overlap(a, b)).toBe(false);
    // Every tile sits inside the window at the starting zoom.
    for (const t of s.tiles) {
      expect(t.x * s.view.k + s.view.x).toBeGreaterThanOrEqual(0);
      expect((t.x + t.w) * s.view.k + s.view.x).toBeLessThanOrEqual(SIZE.w);
      expect(t.y * s.view.k + s.view.y).toBeGreaterThanOrEqual(0);
      expect((t.y + t.h) * s.view.k + s.view.y).toBeLessThanOrEqual(SIZE.h);
    }
    expect(s.view.k).toBeLessThanOrEqual(1);
    expect(s.expandedId).toBeNull();
  });
});

describe('adding cards', () => {
  test('a new card gets its own id, comes to the front and is the focused one', () => {
    const s = add(start(), term());
    expect(s.tiles).toHaveLength(3);
    const t = s.tiles.at(-1)!;
    expect(t.kind).toBe('terminal');
    expect(new Set(s.tiles.map((x) => x.id)).size).toBe(3);
    expect(t.z).toBeGreaterThan(Math.max(...s.tiles.slice(0, 2).map((x) => x.z)));
    expect(s.focusedId).toBe(t.id);
  });

  test('new terminals open at a readable size in free space and never move existing cards', () => {
    let state = start();
    for (let i = 0; i < 5; i++) {
      const before = state.tiles;
      state = add(state, term());
      const added = state.tiles.at(-1)!;
      expect(state.tiles.slice(0, -1)).toEqual(before);
      expect(before.every(t => !overlap(t, added))).toBe(true);
      expect(state.view.k).toBe(1);
      expect(added.x + added.w / 2 + state.view.x).toBeCloseTo(SIZE.w / 2);
      expect(added.y + state.view.y).toBeGreaterThanOrEqual(FIT_INSET.top);
    }
  });

  test('a first card alone opens centered and another at the same spot is stepped away', () => {
    const empty = { ...start(), tiles: [] };
    const page = (route: string) => ({ type: 'add', spec: { kind: 'page', route, label: route }, size: SIZE }) as const;
    const state = add(add(empty, page('/')), page('/apps'));
    const [a, b] = state.tiles as [Tile, Tile];
    expect(Math.abs((a.x + a.w / 2) * state.view.k + state.view.x - SIZE.w / 2)).toBeLessThan(1);
    expect(Math.abs((a.y + a.h / 2) * state.view.k + state.view.y - SIZE.h / 2)).toBeLessThan(1);
    expect(b.x).not.toBe(a.x);
    expect(b.y).not.toBe(a.y);
  });

  test('there is one chat and one agents board: adding another brings the one there to the front', () => {
    const s0 = add(start(), term());
    const chat = s0.tiles.find((t) => t.kind === 'chat')!;
    const s = add(s0, { type: 'add', spec: { kind: 'chat' }, size: SIZE });
    expect(s.tiles).toHaveLength(3);
    expect(s.focusedId).toBe(chat.id);
    expect(s.tiles.find((t) => t.id === chat.id)!.z).toBe(Math.max(...s.tiles.map((t) => t.z)));
  });

  test('a page that is already open is brought to the front, a different page opens beside it', () => {
    const s1 = add(start(), { type: 'add', spec: { kind: 'page', route: '/finances', label: 'Finances' }, size: SIZE });
    const s2 = add(s1, { type: 'add', spec: { kind: 'page', route: '/finances', label: 'Finances' }, size: SIZE });
    expect(s2.tiles).toHaveLength(3);
    const s3 = add(s2, { type: 'add', spec: { kind: 'page', route: '/comms', label: 'Comms' }, size: SIZE });
    expect(s3.tiles).toHaveLength(4);
  });

  test(`stops at ${MAX_TILES} cards`, () => {
    let s = start();
    for (let i = 0; i < MAX_TILES + 5; i++) s = add(s, term());
    expect(s.tiles).toHaveLength(MAX_TILES);
  });
});

describe('moving, sizing, closing', () => {
  test('a move keeps the size; a resize never goes under the smallest card', () => {
    const s0 = start();
    const t = s0.tiles[0]!;
    const moved = spaceReducer(s0, { type: 'move', id: t.id, x: -300.4, y: 90.6 }).tiles[0]!;
    expect(moved).toMatchObject({ x: -300, y: 91, w: t.w, h: t.h });
    const small = spaceReducer(s0, { type: 'resize', id: t.id, rect: { x: 10, y: 20, w: 5, h: 5 } }).tiles[0]!;
    expect(small).toMatchObject({ x: 10, y: 20, w: MIN_TILE.w, h: MIN_TILE.h });
  });

  test('focus raises a card above the others without touching them', () => {
    const s0 = add(start(), term());
    const first = s0.tiles[0]!;
    const s = spaceReducer(s0, { type: 'focus', id: first.id });
    expect(s.focusedId).toBe(first.id);
    expect(s.tiles.find((t) => t.id === first.id)!.z).toBe(Math.max(...s.tiles.map((t) => t.z)));
    expect(s.tiles.filter((t) => t.id !== first.id)).toEqual(s0.tiles.filter((t) => t.id !== first.id));
    // Focusing the card already in front changes nothing at all.
    expect(spaceReducer(s, { type: 'focus', id: first.id })).toBe(s);
  });

  test('closing a card removes it, and un-expands it if it was filling the Space', () => {
    const s0 = add(start(), term());
    const id = s0.tiles.at(-1)!.id;
    const big = spaceReducer(s0, { type: 'expand', id });
    expect(big.expandedId).toBe(id);
    const s = spaceReducer(big, { type: 'close', id });
    expect(s.tiles.map((t) => t.id)).not.toContain(id);
    expect(s.expandedId).toBeNull();
    expect(s.focusedId).toBeNull();
    expect(spaceReducer(big, { type: 'expand', id })).toMatchObject({ expandedId: null });
  });
});

describe('Arrange and Fit', () => {
  test('Arrange lays every card out with no overlap, keeps sizes and reading order, then fits them in view', () => {
    let s = start();
    for (let i = 0; i < 5; i++) s = add(s, term());
    // Pile them up first.
    for (const t of s.tiles) s = spaceReducer(s, { type: 'move', id: t.id, x: 0, y: 0 });
    const before = s.tiles;
    s = spaceReducer(s, { type: 'arrange', size: SIZE });
    for (let i = 0; i < s.tiles.length; i++) {
      expect(s.tiles[i]).toMatchObject({ id: before[i]!.id, w: before[i]!.w, h: before[i]!.h });
      for (let j = i + 1; j < s.tiles.length; j++) expect(overlap(s.tiles[i]!, s.tiles[j]!)).toBe(false);
    }
    const b = boundsOf(s.tiles)!;
    expect(b.x * s.view.k + s.view.x).toBeGreaterThanOrEqual(0);
    expect((b.x + b.w) * s.view.k + s.view.x).toBeLessThanOrEqual(SIZE.w + 0.5);
    expect((b.y + b.h) * s.view.k + s.view.y).toBeLessThanOrEqual(SIZE.h + 0.5);
  });

  test('arrangeTiles fills rows left to right in the order the cards read on screen', () => {
    const mk = (id: string, x: number, y: number): Tile => ({ id, kind: 'terminal', x, y, w: 400, h: 300, z: 1, paneId: id });
    const out = arrangeTiles([mk('c', 900, 500), mk('a', 0, 0), mk('b', 600, 20)], 1000);
    const at = (id: string) => out.find((t) => t.id === id)!;
    expect(at('a')).toMatchObject({ x: 0, y: 0 });
    expect(at('b').x).toBeGreaterThan(at('a').x);
    expect(at('b').y).toBe(0);
    // The third does not fit in a 1000 wide row, so it starts the next one.
    expect(at('c')).toMatchObject({ x: 0 });
    expect(at('c').y).toBeGreaterThan(300);
    // Input order is kept in the output.
    expect(out.map((t) => t.id)).toEqual(['c', 'a', 'b']);
  });

  test('Arrange uses the room the window has: rows in a wide window, a column in a tall one', () => {
    const four = (): SpaceState => {
      let s = start();
      for (const t of s.tiles) s = spaceReducer(s, { type: 'close', id: t.id });
      for (let i = 0; i < 4; i++) s = add(s, term());
      return s;
    };
    const rows = (s: SpaceState) => new Set(s.tiles.map((t) => t.y)).size;
    const wide = spaceReducer(four(), { type: 'arrange', size: { w: 1400, h: 860 } });
    expect(rows(wide)).toBe(2);
    const tall = spaceReducer(four(), { type: 'arrange', size: { w: 900, h: 2400 } });
    expect(rows(tall)).toBe(4);
    // Whatever the shape, the choice is the one that shows the cards largest.
    expect(wide.view.k).toBeGreaterThan(0.6);

    // Cards of different sizes: the first two, a terminal and a page make two rows on a laptop, not three.
    let mixed = add(start(), term());
    mixed = add(mixed, { type: 'add', spec: { kind: 'page', route: '/', label: 'Home' }, size: SIZE });
    mixed = spaceReducer(mixed, { type: 'arrange', size: { w: 1220, h: 852 } });
    expect(rows(mixed)).toBe(2);
    expect(mixed.view.k).toBeGreaterThan(0.45);
  });

  test('Fit keeps the cards clear of the pills at the top and the bar at the bottom', () => {
    let s = start();
    for (let i = 0; i < 3; i++) s = add(s, term());
    s = spaceReducer(s, { type: 'arrange', size: SIZE });
    const b = boundsOf(s.tiles)!;
    const top = b.y * s.view.k + s.view.y;
    const bottom = (b.y + b.h) * s.view.k + s.view.y;
    const left = b.x * s.view.k + s.view.x;
    const right = (b.x + b.w) * s.view.k + s.view.x;
    expect(top).toBeGreaterThanOrEqual(FIT_INSET.top - 0.5);
    expect(bottom).toBeLessThanOrEqual(SIZE.h - FIT_INSET.bottom + 0.5);
    expect(left).toBeGreaterThanOrEqual(FIT_INSET.side - 0.5);
    expect(right).toBeLessThanOrEqual(SIZE.w - FIT_INSET.side + 0.5);
  });

  test('fitted cards leave the left tool strip clear', () => {
    const state = defaultSpace({ w: 1040, h: 960 });
    expect(Math.min(...state.tiles.map(t => t.x * state.view.k + state.view.x))).toBeGreaterThanOrEqual(64);
  });

  test('a new Space opens large enough to read: the two first cards fit a laptop window at 75% or more', () => {
    expect(defaultSpace({ w: 1220, h: 852 }).view.k).toBeGreaterThanOrEqual(0.75);
  });

  test('Fit on an empty Space goes back to 100% at the origin', () => {
    let s = start();
    for (const t of s.tiles) s = spaceReducer(s, { type: 'close', id: t.id });
    s = spaceReducer(s, { type: 'view', view: { x: 300, y: -40, k: 0.4 } });
    expect(spaceReducer(s, { type: 'fit', size: SIZE }).view).toEqual({ x: 0, y: 0, k: 1 });
  });

  test('the zoom buttons step through round levels and stop at the ends', () => {
    expect(stepZoom(1, 1)).toBe(1.25);
    expect(stepZoom(1, -1)).toBe(0.9);
    expect(stepZoom(0.26, -1)).toBe(0.25);
    expect(stepZoom(0.25, -1)).toBe(0.2);
    expect(stepZoom(0.2, -1)).toBe(0.2);
    expect(stepZoom(2.5, 1)).toBe(2.5);
    expect(stepZoom(0.42, 1)).toBe(0.5);
  });

  test('an expanded card fills the window at full size whatever the zoom', () => {
    const view = { x: 120, y: -60, k: 0.5 };
    const r = expandedRect(view, SIZE, 16);
    // On screen: 16px in from every edge.
    expect(r.x * view.k + view.x).toBeCloseTo(16);
    expect(r.y * view.k + view.y).toBeCloseTo(16);
    expect(r.w).toBe(SIZE.w - 32);
    expect(r.h).toBe(SIZE.h - 32);
    expect(r.scale).toBe(2);
  });
});

describe('what is remembered between launches', () => {
  test('cards, their places and the view come back; terminals do not (their sessions ended with the app)', () => {
    let s = add(start(), term('claude'));
    s = add(s, { type: 'add', spec: { kind: 'page', route: '/finances', label: 'Finances' }, size: SIZE });
    s = spaceReducer(s, { type: 'view', view: { x: 12, y: 34, k: 0.5 } });
    const back = parseSaved(serialize(s), SIZE);
    expect(back.tiles.map((t) => t.kind).sort()).toEqual(['agents', 'chat', 'page']);
    expect(back.view).toEqual({ x: 12, y: 34, k: 0.5 });
    const page = back.tiles.find((t) => t.kind === 'page')!;
    expect(page).toMatchObject({ route: '/finances', label: 'Finances' });
    expect(back.expandedId).toBeNull();
    expect(back.focusedId).toBeNull();
    // A card added afterwards never reuses an id.
    const next = add(back, term());
    expect(new Set(next.tiles.map((t) => t.id)).size).toBe(next.tiles.length);
  });

  test('nothing saved, or something unreadable, gives the first Space', () => {
    for (const raw of [null, '', 'not json', '{"v":1}', '{"v":99,"tiles":[]}', '[]']) {
      expect(parseSaved(raw, SIZE).tiles.map((t) => t.kind).sort()).toEqual(['agents', 'chat']);
    }
  });

  test('a damaged save keeps what is sound and drops the rest', () => {
    const raw = JSON.stringify({
      v: 1,
      view: { x: 'left', y: 0, k: 900 },
      tiles: [
        { id: 't1', kind: 'chat', x: 0, y: 0, w: 460, h: 620, z: 1 },
        { id: 't1', kind: 'agents', x: 10, y: 0, w: 900, h: 600, z: 2 }, // same id twice
        { id: 't3', kind: 'page', route: 'https://evil.example/', label: 'x', x: 0, y: 0, w: 900, h: 600, z: 3 }, // not a route of ours
        { id: 't4', kind: 'page', route: '/finances', label: 'Finances', x: 1e12, y: NaN, w: 1, h: 1, z: 4 },
        { id: 't5', kind: 'terminal', preset: 'shell', cwd: 'home', label: 'Home', x: 0, y: 0, w: 700, h: 400, z: 5 },
        { id: 't6', kind: 'chat', x: 50, y: 0, w: 460, h: 620, z: 6 }, // a second chat
        'junk',
      ],
    });
    const s = parseSaved(raw, SIZE);
    expect(s.tiles.map((t) => t.id)).toEqual(['t1']);
    expect(s.view.k).toBeLessThanOrEqual(2.5);
    expect(Number.isFinite(s.view.x)).toBe(true);
  });

  test('a save with no cards is respected: an emptied Space stays empty', () => {
    const s = parseSaved(JSON.stringify({ v: 1, view: { x: 0, y: 0, k: 1 }, tiles: [] }), SIZE);
    expect(s.tiles).toEqual([]);
  });
});

describe('card titles', () => {
  test('say what the card is', () => {
    expect(tileTitle({ id: 'a', kind: 'chat', x: 0, y: 0, w: 1, h: 1, z: 1 })).toBe('Agent chat');
    expect(tileTitle({ id: 'a', kind: 'agents', x: 0, y: 0, w: 1, h: 1, z: 1 })).toBe('Agents');
    expect(tileTitle({ id: 'a', kind: 'page', route: '/finances', label: 'Finances', x: 0, y: 0, w: 1, h: 1, z: 1 })).toBe('Finances');
    expect(tileTitle({ id: 'a', kind: 'terminal', paneId: 'pane', x: 0, y: 0, w: 1, h: 1, z: 1 })).toBe('Terminal');
  });
});

describe('live terminal cards', () => {
  const drop = { type: 'add', spec: { kind: 'terminal', paneId: 'paradev/work/pane1' }, size: SIZE, at: { x: 520, y: 320 } } as const;
  test('drop coordinates follow the current pan and zoom, and dropping again moves the same card', () => {
    const state = { ...start(), view: { x: 100, y: -80, k: 0.5 } };
    const first = spaceReducer(state, drop);
    const card = first.tiles.at(-1)!;
    expect(card.x + card.w / 2).toBe(840);
    expect(card.y + card.h / 2).toBe(800);
    const moved = spaceReducer(first, { ...drop, at: { x: 900, y: 460 } });
    expect(moved.tiles).toHaveLength(first.tiles.length);
    expect(moved.tiles.at(-1)).toMatchObject({ id: card.id, x: 1220, y: 840 });
    expect(moved.focusedId).toBe(card.id);
  });

  test('dropping at an edge leaves the title bar in reach', () => {
    const state = { ...start(), view: { x: 0, y: 0, k: 1 } };
    const card = spaceReducer(state, { ...drop, at: { x: 1, y: 2 } }).tiles.at(-1)!;
    expect(card.x).toBeGreaterThanOrEqual(0);
    expect(card.y).toBeGreaterThanOrEqual(FIT_INSET.top);
  });

  test('clicking a placed session finds it offscreen and exits another expanded task without moving the card', () => {
    const state = spaceReducer(start(), drop);
    const card = state.tiles.at(-1)!;
    const next = spaceReducer({ ...state, expandedId: 't1', view: { x: -3000, y: 900, k: 0.2 } }, { ...drop, at: undefined });
    expect(next.tiles).toHaveLength(3);
    expect(next.tiles.at(-1)).toMatchObject({ id: card.id, x: card.x, y: card.y });
    expect(next.expandedId).toBeNull();
    expect(next.focusedId).toBe(card.id);
    expect(next.view.k).toBe(1);
    expect(card.x + next.view.x).toBeGreaterThanOrEqual(0);
    expect(card.y + next.view.y).toBeGreaterThanOrEqual(FIT_INSET.top);
  });

  test('only live external identities survive restart and a removed card stays removed', () => {
    const first = spaceReducer(start(), drop);
    const second = spaceReducer(first, { ...drop, spec: { kind: 'terminal', paneId: 'founderos-session' } });
    const saved = serialize(second);
    expect(saved).not.toContain('founderos-session');
    const back = parseSaved(saved, SIZE);
    expect(back.tiles).toEqual(first.tiles);
    const removed = spaceReducer(back, { type: 'close', id: first.tiles.at(-1)!.id });
    expect(serialize(removed)).not.toContain('paradev/work/pane1');
    const duplicate = { ...first.tiles.at(-1)!, id: 't9' };
    const tampered = JSON.stringify({ ...JSON.parse(saved), tiles: [...first.tiles, duplicate, { ...duplicate, paneId: 'invalid', id: 't10' }] });
    expect(parseSaved(tampered, SIZE).tiles).toEqual(first.tiles);
  });
});

describe('stacking terminals across the canvas', () => {
  const toggle = { type: 'columns', size: SIZE } as const;
  const three = () => ['a', 'b', 'c'].reduce((s, id) => add(s, term(id)), start());
  const panes = (s: SpaceState) => s.tiles.filter(t => t.kind === 'terminal');

  test('stacked terminal edges touch in small windows and across multiple rows', () => {
    const layout = canvasLayout(spaceReducer(three(), toggle), { w: 598, h: 640 });
    const cards = panes(layout);
    for (const t of cards) expect(t.w).toBeCloseTo(320);
    expect(cards[1]!.x).toBeCloseTo(cards[0]!.w);
    const four = panes(canvasLayout(spaceReducer(add(three(), term('d')), toggle), SIZE));
    expect(four[2]!.y).toBeCloseTo(four[0]!.h);
    expect((cards[2]!.x + cards[2]!.w) * layout.view.k + layout.view.x).toBeCloseTo(598 - 12);
  });

  test('fits three sessions in a single row and returns to the original cards and zoom', () => {
    const original = three();
    const stacked = spaceReducer(original, toggle);
    const display = canvasLayout(stacked, SIZE);
    const cards = panes(display);
    expect(cards.map(t => t.paneId)).toEqual(['a', 'b', 'c']);
    expect(cards.every(t => t.y === cards[0]!.y && t.h > SIZE.h * 0.75)).toBe(true);
    expect(cards[0]!.x + cards[0]!.w).toBeCloseTo(cards[1]!.x);
    expect(cards[1]!.x + cards[1]!.w).toBeCloseTo(cards[2]!.x);
    expect(display.view.k).toBe(1);
    const zoomed = spaceReducer(stacked, { type: 'view', view: { x: 30, y: 20, k: 1.3 } });
    expect(canvasLayout(zoomed, SIZE).view.k).toBe(1.3);
    const back = spaceReducer(zoomed, toggle);
    expect(back.view).toEqual(original.view);
    expect(back.tiles).toEqual(original.tiles);
    expect(back.columns).toBeUndefined();
  });

  test('returns keyboard focus to the original visible card even after additions, pan and Fit', () => {
    const original = three();
    const stack = spaceReducer(original, toggle);
    const expanded = add(stack, term('another'));
    const zoomed = spaceReducer(expanded, { type: 'view', view: { x: 11, y: 14, k: 1.4 } });
    const fitted = spaceReducer(zoomed, { type: 'fit', size: SIZE });
    const first = panes(stack)[0]!;
    const selected = spaceReducer(fitted, { type: 'focus', id: first.id });
    const back = spaceReducer(selected, toggle);
    expect(back.focusedId).toBe(original.focusedId);
    expect(back.view).toEqual(original.view);
    const closed = spaceReducer(selected, { type: 'close', id: original.focusedId!, size: SIZE });
    expect(spaceReducer(closed, toggle).focusedId).toBeNull();
    const outside = { ...stack, view: { x: -50000, y: -50000, k: 1 } };
    expect(spaceReducer(outside, toggle).focusedId).toBeNull();
  });

  test('fits the available width, wraps more than three terminals and keeps the controls clear', () => {
    let s = spaceReducer(start(), toggle);
    for (let i = 0; i < MAX_TILES - 2; i++) {
      s = add(s, term(String(i)));
      for (const size of [SIZE, { w: 648, h: 640 }]) {
        const layout = canvasLayout(s, size);
        const cards = panes(layout);
        expect(cards).toHaveLength(i + 1);
        const { x, y, k } = layout.view;
        for (const t of cards) {
          expect(t.x * k + x).toBeGreaterThanOrEqual(0);
          expect((t.x + t.w) * k + x).toBeLessThanOrEqual(size.w + 0.1);
          expect(t.y * k + y).toBeGreaterThanOrEqual(60);
          expect((t.y + t.h) * k + y).toBeLessThanOrEqual(size.h - 78);
          expect(cards.some(o => o !== t && overlap(o, t))).toBe(false);
        }
        if (i === 3) expect(new Set(cards.map(t => t.y)).size).toBe(2);
      }
    }
  });

  test('borrows the free canvas for the side pane, then returns to the zoomed stack', () => {
    const zoom = { x: 22, y: 14, k: 0.92 };
    const stacked = spaceReducer(spaceReducer(three(), toggle), { type: 'view', view: zoom });
    const side = spaceReducer(stacked, { type: 'stack', ids: ['a', 'b', 'c'], size: SIZE });
    expect(canvasLayout(side, SIZE).columns).toBeUndefined();
    const back = spaceReducer(side, { type: 'stack', ids: null, size: SIZE });
    expect(canvasLayout(back, SIZE).view).toEqual(zoom);
    expect(spaceReducer(back, toggle).view).toEqual(stacked.view);
  });

  test('keeps the side pane open if moving all its terminals would exceed the card limit', () => {
    let full = start();
    while (full.tiles.length < MAX_TILES) full = add(full, term());
    const side = spaceReducer(full, { type: 'stack', ids: ['side-only'], size: SIZE });
    expect(spaceReducer(side, toggle)).toBe(side);
  });

  test('can start empty, stack side-only panes once, refit on removal, and show another card on request', () => {
    const before = add(start(), term('a'));
    const side = spaceReducer(before, { type: 'stack', ids: ['b', 'a', 'c'], size: SIZE });
    const stack = spaceReducer(side, toggle);
    expect(stack.stack).toBeUndefined();
    expect(panes(stack).map(t => t.paneId)).toEqual(['a','b','c']);
    expect(stack.view).toEqual(before.view);
    const again = add(stack, term('b'));
    expect(panes(again)).toHaveLength(3);
    const two = spaceReducer(again, { type: 'close', id: again.focusedId!, size: SIZE });
    expect(panes(canvasLayout(two, SIZE))[0]!.w).toBeGreaterThan(SIZE.w * 0.45);
    expect(add(two, { type: 'add', spec: { kind: 'chat' }, size: SIZE }).columns).toBeUndefined();
  });

  test('restores the stack only for recoverable Paradev terminals and remembers freeform positions', () => {
    const before = add(three(), term('paradev/p/q'));
    const stacked = spaceReducer(before, toggle);
    const restored = parseSaved(serialize(stacked), SIZE);
    expect(restored.columns).toBeDefined();
    expect(panes(restored)).toEqual([panes(before).at(-1)]);
    expect(parseSaved(serialize(spaceReducer(three(), toggle)), SIZE).columns).toBeUndefined();
  });
});

describe('side pane camera', () => {
  test('lends the view to the remaining cards and restores the original camera and focus', () => {
    const before = add(add(start(), term('a')), term('b'));
    const stack = spaceReducer(before, { type: 'stack', ids: ['a', 'b'], size: SIZE });
    expect(stack.view).toEqual(start().view);
    expect(stack.focusedId).toBeNull();
    const narrow = { w: 600, h: 860 };
    const resized = spaceReducer(stack, { type: 'canvas', previous: SIZE, size: narrow });
    expect(resized.view).toEqual(defaultSpace(narrow).view);
    const moved = spaceReducer(resized, { type: 'view', view: { x: -80, y: -200, k: 2 } });
    expect(JSON.parse(serialize(moved)).view).toEqual(before.view);
    const back = spaceReducer(moved, { type: 'stack', ids: null, size: SIZE });
    expect(back.view).toEqual(before.view);
    expect(back.focusedId).toEqual(before.focusedId);
    expect(back.tiles).toEqual(before.tiles);
  });

  test('a panned camera never reopens or stays behind on an empty part of the canvas after the last visible card goes', () => {
    const one = add(start(), term('local'));
    const state = { ...one, view: { x: 3000, y: 4000, k: 1 } };
    expect(parseSaved(serialize(state), SIZE).view).toEqual(start().view);
    expect(spaceReducer(state, { type: 'close', id: state.focusedId!, size: SIZE }).view).toEqual(start().view);
  });
});

test('machine cards stay distinct, re-place without duplicates and restore only a valid opaque reference', () => {
  const place = (key: string) => ({ type: 'add', spec: { kind: 'machine', machineKey: key }, size: SIZE } as const);
  const first = place('a'.repeat(64));
  const second = place('b'.repeat(64));
  const s = add(add(start(), first), second);
  const [one, two] = s.tiles.slice(-2);
  expect(tileTitle(one!)).toBe('Machine');
  expect(s.tiles.slice(0, -1).some(t => overlap(t, two!))).toBe(false);
  const dropped = add(s, { ...first, at: { x: 160, y: 240 } });
  expect(dropped.tiles).toHaveLength(4);
  expect(dropped.focusedId).toBe(one!.id);
  expect(dropped.tiles.find(t => t.id === one!.id)?.x).not.toBe(one!.x);
  const raw = JSON.parse(serialize(dropped));
  raw.tiles.push({ ...one, id: 't98' }, { ...two, id: 't99', machineKey: '--foo' });
  raw.tiles[2].screenshot = 'not-for-storage';
  raw.tiles[2].state = 'running';
  const restored = parseSaved(JSON.stringify(raw), SIZE);
  expect(restored.tiles).toEqual(dropped.tiles);
  const closed = spaceReducer(restored, { type: 'close', id: one!.id });
  expect(closed.tiles).toHaveLength(3);
  expect(add(closed, first).tiles.at(-1)).toMatchObject(first.spec);
});

test('automatic machine placement uses a wide canvas and keeps existing card coordinates', () => {
  const empty = { ...start(), tiles: [], view: { x: 0, y: 0, k: 1 } };
  const machine = (id: string) => ({ type: 'add', spec: { kind: 'machine', machineKey: id.repeat(64) }, size: SIZE }) as const;
  const two = add(add(empty, machine('1')), machine('2'));
  expect(two.tiles[0]!.y).toBe(two.tiles[1]!.y);
  expect(two.view.k).toBe(1);
  const three = add(two, machine('3'));
  expect(three.tiles.slice(0, 2)).toEqual(two.tiles);
  expect(three.view.k).toBeGreaterThan(0.8);
  expect(three.tiles.slice(0, 2).some(t => overlap(t, three.tiles[2]!))).toBe(false);
});
