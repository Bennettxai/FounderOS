import { projectKey, type Workspace } from '../terminal/workspaces';
import type { CanvasChoice } from './CanvasPicker';
import { MAX_PINNED, type BuildSession } from './sessions';
import { parseSaved, serialize, spaceReducer, type Size, type SpaceAction, type SpaceState } from './space-model';

type Page = { id: string; name: string; host: string; projectId?: string; space: SpaceState };
type Book = { pages: Map<string, Page>; selected: Map<string, string> };
const empty = (): SpaceState => ({ tiles: [], view: { x: 0, y: 0, k: 1 }, focusedId: null, expandedId: null, nextId: 1, nextZ: 1 });
const running = (s: BuildSession) => s.state !== 'ended' && s.state !== 'disconnected';

export function canvasId(host: string, w: Workspace) {
  return 'project:' + JSON.stringify([host, w.type === 'builtin' ? 'builtin' : 'project', w.type === 'builtin' ? w.id : projectKey(w)]);
}

export function activeCanvas(book: Book, host: string) {
  return book.pages.get(book.selected.get(host) ?? '') ?? book.pages.get('overview')!;
}

/** Agent search spans projects and hosts. A foreign session belongs on its own page or the shared overview. */
export function destinationFor(page: Page, host: string, folders: Workspace[], source: string, workspaceId: string) {
  if (!page.projectId) return page.id;
  const folder = source === host && folders.find(w => w.id === workspaceId);
  if (!folder) return 'overview';
  const id = canvasId(host, folder);
  return page.projectId === id ? page.id : id;
}

/** Project pages cost nothing until opened. The original mixed canvas remains available on every host. */
export function canvasList(book: Book, host: string, folders: Workspace[], sessions: BuildSession[]): CanvasChoice[] {
  const projects = new Map<string, CanvasChoice>();
  const counts = new Map<string, number>();
  const live = sessions.filter(running);
  for (const session of live) counts.set(session.workspaceId, (counts.get(session.workspaceId) ?? 0) + 1);
  const labels = new Map<string, string>();
  for (const w of folders) {
    const id = canvasId(host, w);
    if (!projects.has(id)) {
      const name = w.type === 'builtin' ? w.name : w.projectName;
      const twin = labels.get(name);
      if (twin) projects.get(twin)!.project ??= folders.find(f => canvasId(host, f) === twin)?.name;
      labels.set(name, id);
      projects.set(id, { kind: 'project', id, name, count: 0, projectId: id, project: twin ? w.name : undefined });
    }
    projects.get(id)!.count += counts.get(w.id) ?? 0;
  }
  const custom: CanvasChoice[] = [];
  const activeIds = new Set(live.map(s => s.paneId));
  for (const page of book.pages.values()) {
    if (page.host !== host || page.id === 'overview') continue;
    const { id, name, projectId, space } = page;
    if (id === projectId) {
      if (!projects.has(id)) projects.set(id, { kind: 'project', id, name, projectId, count: 0, unavailable: true });
    } else {
      const ids = new Set([...space.tiles.flatMap(t => t.kind === 'terminal' ? [t.paneId] : []), ...space.stack?.ids ?? []]);
      custom.push({ kind: 'custom', id, name, projectId, count: [...ids].filter(id => activeIds.has(id)).length,
        project: projectId ? projects.get(projectId)?.name ?? book.pages.get(projectId)?.name : undefined });
    }
  }
  return [{ id: 'overview', kind: 'overview', name: 'All projects', count: live.length }, ...projects.values(), ...custom];
}

export function stackPlan(placed: string[], pinned: string[], sessions: BuildSession[]) {
  const live = new Set(sessions.filter(running).map(s => s.paneId));
  const ids = [...new Set([...placed, ...pinned, ...live])].filter(id => live.has(id)).slice(0, MAX_PINNED);
  return { ids, missing: MAX_PINNED - ids.length };
}

export function chooseCanvas(book: Book, host: string, item: CanvasChoice, sessions: BuildSession[], folders: Workspace[], size: Size): Book {
  const selected = new Map(book.selected).set(host, item.id);
  const existing = book.pages.get(item.id);
  if (existing) return existing.id === 'overview' || existing.host === host ? { ...book, selected } : book;
  if (item.kind !== 'project') return book;
  const members = new Set(folders.filter(w => canvasId(host, w) === item.id).map(w => w.id));
  if (!members.size) return book;
  const { ids } = stackPlan([], [], sessions.filter(s => members.has(s.workspaceId)));
  let space = empty();
  for (const paneId of ids) space = spaceReducer(space, { type: 'add', spec: { kind: 'terminal', paneId }, size });
  if (ids.length) space = spaceReducer(space, { type: 'columns', size });
  const page = { id: item.id, name: item.name, host, projectId: item.id, space };
  return { selected, pages: new Map(book.pages).set(item.id, page) };
}

function named(book: Book, page: Page, raw: string): Book {
  const name = raw.trim();
  if (!name || name.length > 64 || !page.id.startsWith('custom:')) return book;
  for (const p of book.pages.values()) {
    if (p.id !== page.id && p.host === page.host && p.projectId === page.projectId && p.name.toLowerCase() === name.toLowerCase()) return book;
  }
  return { ...book, pages: new Map(book.pages).set(page.id, { ...page, name }) };
}

export function createCanvas(book: Book, host: string, id: string, name: string): Book {
  if (book.pages.has(id)) return book;
  const next = named(book, { id, name, host, projectId: activeCanvas(book, host).projectId, space: empty() }, name);
  return next === book ? book : { ...next, selected: new Map(book.selected).set(host, id) };
}

export function renameCanvas(book: Book, id: string, name: string): Book {
  const page = book.pages.get(id);
  return page ? named(book, page, name) : book;
}

export function removeCanvas(book: Book, id: string): Book {
  const page = book.pages.get(id);
  if (!page || !id.startsWith('custom:')) return book;
  const pages = new Map(book.pages);
  pages.delete(id);
  const selected = new Map(book.selected);
  if (selected.get(page.host) === id) selected.set(page.host, page.projectId ?? 'overview');
  return { pages, selected };
}

/** Bind delayed actions to the originating page, even if its UI has since gone away. */
export function editCanvas(book: Book, id: string, action: SpaceAction): Book {
  const page = book.pages.get(id);
  if (!page) return book;
  const space = spaceReducer(page.space, action);
  return space === page.space ? book : { ...book, pages: new Map(book.pages).set(id, { ...page, space }) };
}

export function writeCanvases(book: Book) {
  return JSON.stringify({ v: 1, selected: [...book.selected], pages: [...book.pages.values()].map(p => ({ ...p, space: serialize(p.space) })) });
}

export function readCanvases(raw: string | null, legacy: string | null, size: Size): Book {
  const overview: Page = { id: 'overview', host: '', name: 'All projects', space: parseSaved(legacy, size) };
  const pages = new Map([[overview.id, overview]]);
  const selected = new Map<string, string>();
  try {
    const data = JSON.parse(raw ?? 'null');
    if (data?.v !== 1 || !Array.isArray(data.pages)) return { pages, selected };
    for (const p of data.pages) {
      if (typeof p?.id !== 'string' || typeof p.host !== 'string' || typeof p.name !== 'string' ||
          !p.name.trim() || p.name.length > 512 || typeof p.space !== 'string') continue;
      if (p.id !== 'overview' && !(p.id.startsWith('project:') && p.projectId === p.id) && !p.id.startsWith('custom:')) continue;
      if (p.projectId !== undefined && (typeof p.projectId !== 'string' || !p.projectId.startsWith('project:'))) continue;
      const space = parseSaved(p.space, size);
      pages.set(p.id, p.id === 'overview' ? { ...overview, space } : { id: p.id, host: p.host, projectId: p.projectId, name: p.name, space });
    }
    if (Array.isArray(data.selected)) for (const pair of data.selected) {
      if (Array.isArray(pair) && pages.get(pair[1])?.host === pair[0] && typeof pair[0] === 'string') selected.set(pair[0], pair[1]);
    }
  } catch { /* Keep the previous single canvas if storage was interrupted. */ }
  return { pages, selected };
}
