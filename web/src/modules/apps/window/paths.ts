import type { Manifest } from '../api';
import { windowPath } from '../drawer-model';

/**
 * Paths inside module windows (P-apps.md §6.3). Pure, matching the server's
 * modules.ValidateWindow: a path belongs to a module when its pathname is
 * one of the module's route prefixes (the first segment of each route) or
 * under one.
 */

export const MAX_PATH = 512;

export function pathnameOf(path: string): string {
  const i = path.search(/[?#]/);
  return i < 0 ? path : path.slice(0, i);
}

export function prefixesOf(m: Pick<Manifest, 'routes'>): string[] {
  const out: string[] = [];
  for (const r of m.routes) {
    const seg = r.path.replace(/^\//, '').split('/')[0];
    if (seg && !out.includes(`/${seg}`)) out.push(`/${seg}`);
  }
  return out;
}

/** True when path is an in-app path inside m's prefixes (the server's check). */
export function inModule(m: Pick<Manifest, 'routes'>, path: string): boolean {
  if (!path.startsWith('/') || path.startsWith('//') || path.length > MAX_PATH || /[\\\0\r\n\t]/.test(path)) return false;
  const p = pathnameOf(path);
  if (p.split('/').some((s) => s === '..' || s === '.')) return false;
  return prefixesOf(m).some((pre) => p === pre || p.startsWith(`${pre}/`));
}

/** The module whose prefixes hold path. */
export function moduleForPath(modules: readonly Manifest[], path: string): Manifest | null {
  return modules.find((m) => inModule(m, path)) ?? null;
}

export type Elsewhere = { kind: 'window'; module: Manifest; page: string; title: string; path: string; size: { w: number; h: number } } | { kind: 'page'; path: string };

/**
 * Where a link out of a window's module goes (§6.3): a new window of the
 * module that owns the path, if it offers a module window page (the page
 * whose own path matches, else its first), otherwise the page itself.
 */
export function elsewhere(modules: readonly Manifest[], path: string): Elsewhere {
  const m = moduleForPath(modules, path);
  if (!m || m.available === 'reserved') return { kind: 'page', path };
  const pages = m.windows.filter((w) => w.kind === 'module');
  if (!pages.length) return { kind: 'page', path };
  const p = pathnameOf(path);
  const w = pages.find((x) => windowPath(m, x) === p) ?? pages[0];
  return { kind: 'window', module: m, page: w.page, title: w.title, path, size: { w: w.default.w, h: w.default.h } };
}

/** The window page a ref id names ("<module>:<page>"). */
export function pageOf(modules: readonly Manifest[], refId: string): { module: Manifest; page: Manifest['windows'][number] } | null {
  const [mod, page] = refId.split(':');
  const m = modules.find((x) => x.id === mod);
  const w = m?.windows.find((x) => x.page === page && x.kind === 'module');
  return m && w ? { module: m, page: w } : null;
}

/** Work and its spaces: never rendered inside a module window (it would draw the canvas inside itself). */
export function isWorkPath(path: string): boolean {
  const p = pathnameOf(path);
  return p === '/work' || p.startsWith('/work/');
}

/**
 * Where a module window's router starts: props.path when it is a path inside
 * the window's own module, else the window page's own route, else the
 * module's first route. Never `/` (it redirects to the landing, /work) and
 * never /work. A ref that names no module page keeps props.path only when
 * some module owns it; otherwise null (the window has nothing to show).
 */
export function startPathFor(modules: readonly Manifest[], refId: string, path: string | undefined | null): string | null {
  const own = pageOf(modules, refId);
  if (!own) return path && !isWorkPath(path) && moduleForPath(modules, path) ? path : null;
  if (path && !isWorkPath(path) && inModule(own.module, path)) return path;
  const first = windowPath(own.module, own.page) ?? own.module.routes[0]?.path ?? null;
  return first && !isWorkPath(first) && first !== '/' ? first : null;
}
