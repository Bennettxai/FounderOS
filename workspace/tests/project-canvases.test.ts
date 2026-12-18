import { expect, test } from 'vitest';
import {
  canvasId, canvasList, chooseCanvas, createCanvas, removeCanvas, renameCanvas,
  readCanvases, writeCanvases, editCanvas, activeCanvas, stackPlan, destinationFor,
} from '../src/renderer/space/project-canvases';
import { defaultSpace, serialize, spaceReducer } from '../src/renderer/space/space-model';
import type { Workspace } from '../src/renderer/terminal/workspaces';
import type { BuildSession } from '../src/renderer/space/sessions';

const size = { w: 1500, h: 920 };
const local = '';
const ws = (id: string, projectId: string, projectName = 'Marketing'): Workspace =>
  ({ id, name: id, projectId, projectName, cwd: { root: '/' + id }, path: '/' + id, listedBy: 'paradev' });
const folders = [ws('a', 'first'), ws('b', 'first'), ws('c', 'other')];
const session = (workspaceId: string, paneId: string, state = 'live'): BuildSession => ({
  workspaceId, paneId, cwd: 'home', preset: 'shell', state, title: 'Shell', workspace: workspaceId, project: 'Marketing', agent: null,
});
const sessions = [session('a', 'x'), session('b', 'y'), session('b', 'z'), session('c', 'other'), session('a', 'gone', 'ended')];
const start = () => readCanvases(null, null, size);
const first = canvasId(local, folders[0]!);
const second = canvasId(local, folders[2]!);
const open = (book = start()) => chooseCanvas(book, local, canvasList(book, local, folders, sessions).find(c => c.id === first)!, sessions, folders, size);

test('stable project IDs group all workspaces, with distinct hosts, homonyms and built-ins', () => {
  const repo = { ...folders[0]!, id: 'repo', name: 'FounderOS', projectId: 'this-mac', type: 'builtin' };
  const home = { ...repo, id: 'home', name: 'Home' };
  const items = canvasList(start(), local, [home, repo, ...folders], sessions);
  expect(items.map(c => [c.name, c.count])).toEqual([['All projects', 4], ['Home', 0], ['FounderOS', 0], ['Marketing', 3], ['Marketing', 1]]);
  expect(canvasId(local, folders[1]!)).toBe(first);
  expect(first).not.toBe(second);
  expect(canvasId('mini', folders[0]!)).not.toBe(first);
  expect(new Set(items.map(c => c.id)).size).toBe(items.length);
});

test('first opening shows the three running sessions and preserves their order without auto-adding a removed card', () => {
  const book = open();
  const page = activeCanvas(book, local);
  expect(page.space.columns).toBeDefined();
  expect(page.space.tiles.map(t => t.kind === 'terminal' && t.paneId)).toEqual(['x', 'y', 'z']);
  const changed = editCanvas(book, page.id, { type: 'close', id: page.space.tiles[1]!.id, size });
  expect(activeCanvas(open(changed), local).space.tiles).toHaveLength(2);
  expect(activeCanvas(book, 'mini').id).toBe('overview');
});

test('new custom views stay separate, and late work targets the originating canvas only', () => {
  let book = open();
  book = createCanvas(book, local, 'custom:1', ' Marketing Canvas 1 ');
  book = editCanvas(book, 'custom:1', { type: 'add', spec: { kind: 'agents' }, size });
  book = createCanvas(book, local, 'custom:2', 'Marketing Canvas 2');
  expect(activeCanvas(book, local).space.tiles).toHaveLength(0);
  expect(activeCanvas(book, local).projectId).toBe(first);
  book = editCanvas(book, 'custom:1', { type: 'add', spec: { kind: 'chat' }, size });
  expect(book.pages.get('custom:1')?.space.tiles).toHaveLength(2);
  expect(activeCanvas(book, local).space.tiles).toHaveLength(0);
  expect(createCanvas(book, local, 'custom:3', 'MARKETING CANVAS 1')).toBe(book);
  expect(renameCanvas(book, first, 'New')).toBe(book);
  expect(removeCanvas(book, first)).toBe(book);
  expect(renameCanvas(book, 'custom:2', '   ')).toBe(book);
  book = renameCanvas(book, 'custom:1', 'Organic');
  expect(book.pages.get('custom:1')?.name).toBe('Organic');
  book = removeCanvas(book, 'custom:2');
  expect(activeCanvas(book, local).id).toBe(first);
  expect(editCanvas(book, 'custom:2', { type: 'add', spec: { kind: 'chat' }, size })).toBe(book);
});

test('opening a different agent never puts that session inside the wrong project or device', () => {
  const book = createCanvas(open(), local, 'custom:team', 'Launch');
  const page = activeCanvas(book, local);
  expect(destinationFor(page, local, folders, local, 'b')).toBe(page.id);
  expect(destinationFor(page, local, folders, local, 'c')).toBe(second);
  expect(destinationFor(page, local, folders, 'mini', 'b')).toBe('overview');
  expect(destinationFor(page, local, folders, local, 'gone')).toBe('overview');
  expect(destinationFor(activeCanvas(start(), local), local, folders, local, 'b')).toBe('overview');
});

test('legacy layout is retained, cameras are independent, restart stores no shell ids or terminal output', () => {
  const legacy = spaceReducer(defaultSpace(size), { type: 'add', spec: { kind: 'terminal', paneId: 'paradev/w/t' }, size });
  const book = open(readCanvases(null, serialize(legacy), size));
  const view = { x: 12, y: 38, k: 1.6 };
  let other = createCanvas(book, local, 'custom:a', 'Other');
  other = editCanvas(other, 'custom:a', { type: 'add', spec: { kind: 'chat' }, size });
  other = editCanvas(other, 'custom:a', { type: 'view', view });
  other = editCanvas(other, first, { type: 'add', spec: { kind: 'terminal', paneId: 'private-shell' }, size });
  const raw = writeCanvases(other);
  expect(raw).not.toContain('private-shell');
  const again = readCanvases(raw, null, size);
  expect(activeCanvas(again, local).id).toBe('custom:a');
  expect(activeCanvas(again, local).space.view).toEqual(view);
  expect(again.pages.get('overview')?.space.tiles).toEqual(legacy.tiles);
  expect(again.pages.get(first)?.space.tiles).toEqual([]);
  expect(canvasList(again, local, [], []).find(item => item.id === first)?.unavailable).toBe(true);
  for (const broken of ['bad json', 'null', '{"v":1,"pages":[null,{}]}', '{"v":1,"pages":{}}']) {
    expect(activeCanvas(readCanvases(broken, serialize(legacy), size), local).space.tiles).toEqual(legacy.tiles);
  }
});

test('stack 3 prioritizes live placed sessions and pins, then fills from the chosen project only', () => {
  const s = [session('a','z'), session('b','x'), session('b','y'), session('a','stale','disconnected')];
  expect(stackPlan(['x'], ['y', 'stale'], s)).toEqual({ ids: ['x', 'y', 'z'], missing: 0 });
  expect(stackPlan([], [], s.slice(1))).toEqual({ ids: ['x', 'y'], missing: 1 });
  expect(stackPlan([], [], [])).toEqual({ ids: [], missing: 3 });
});
