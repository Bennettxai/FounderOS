import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { NAV_ITEMS } from '@/app/nav';

/**
 * P-06 (spec/v3/workstreams/P-apps.md §5): route parity. Every manifest
 * route exists in routeTree.gen.ts; every 2.1 sidebar href is a manifest
 * route (Home's / is /home since 2.2, §7); every route file belongs to
 * exactly one manifest or to the platform list.
 */

const WEB = join(__dirname, '..', '..');
const ROOT = join(WEB, '..');
const MANIFESTS = join(ROOT, 'desktop/backend-go/internal/founderos/modules/manifests');
const ROUTES_DIR = join(WEB, 'src/app/routes');

/** §5 "Not modules": platform routes. */
export const PLATFORM_ROUTES = [
  '/',
  '/work',
  // C's Work page names a space in its path (C §3.11).
  '/work/$spaceId',
  // T's Terminals page, a rail item, not a module (SPEC §3.1).
  '/terminals',
  '/terminals/$workspaceId',
  '/apps',
  '/login',
  '/register',
  '/mfa',
  '/join',
  '/join/$token',
  '/welcome',
  '/capture',
  '/connect',
  '/notifications',
  '/n/$notificationId',
  '/approvals',
  '/approvals/$approvalId',
];

type Manifest = { id: string; routes: { path: string; title: string }[] };
const manifests: Manifest[] = readdirSync(MANIFESTS)
  .filter((f) => f.endsWith('.json'))
  .map((f) => JSON.parse(readFileSync(join(MANIFESTS, f), 'utf8')) as Manifest);

const norm = (p: string) => p.replace(/\/+$/, '') || '/';

/** The full paths the generated route tree serves. */
export function treePaths(): Set<string> {
  const text = readFileSync(join(WEB, 'src/app/routeTree.gen.ts'), 'utf8');
  const block = /export interface FileRoutesByFullPath \{([\s\S]*?)\n\}/.exec(text)?.[1] ?? '';
  return new Set([...block.matchAll(/^\s+'([^']+)'/gm)].map((m) => norm(m[1])));
}

function routeFiles(dir = ROUTES_DIR): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? routeFiles(p) : /\.tsx?$/.test(n) && !n.startsWith('__') ? [p] : [];
  });
}

/** A route file's URL: index files are their folder, route.tsx is the folder's layout, dots are slashes. */
export function urlOf(file: string): { path: string; layout: boolean } {
  const rel = relative(ROUTES_DIR, file).replace(/\.tsx?$/, '');
  const parts = rel.split('/').flatMap((s) => s.split('.'));
  const last = parts[parts.length - 1];
  const layout = last === 'route';
  const segs = parts.filter((s, i) => !((s === 'index' || s === 'route') && i === parts.length - 1));
  return { path: norm(`/${segs.join('/')}`), layout };
}

const owns = (m: Manifest, path: string, layout: boolean) =>
  m.routes.some((r) => r.path === path || (layout && r.path.startsWith(`${path}/`)));

describe('P-06: route parity', () => {
  const all = manifests.flatMap((m) => m.routes.map((r) => r.path));

  it('the 15 manifests list 50 routes, none twice', () => {
    expect(manifests).toHaveLength(15);
    expect(all).toHaveLength(50);
    expect(new Set(all).size).toBe(50);
  });

  it('every manifest route exists in routeTree.gen.ts', () => {
    const tree = treePaths();
    expect(all.filter((p) => !tree.has(p))).toEqual([]);
  });

  it("every 2.1 NAV_ITEMS href is a manifest route (Home's / became /home)", () => {
    const lost = NAV_ITEMS.map((i) => (i.href === '/' ? '/home' : i.href)).filter((h) => !all.includes(h));
    expect(lost).toEqual([]);
  });

  it('every route file belongs to exactly one manifest or the platform list', () => {
    const orphans: string[] = [];
    const doubles: string[] = [];
    for (const f of routeFiles()) {
      const { path, layout } = urlOf(f);
      const n = manifests.filter((m) => owns(m, path, layout)).length + (PLATFORM_ROUTES.includes(path) ? 1 : 0);
      if (n === 0) orphans.push(`${relative(WEB, f)} (${path})`);
      if (n > 1) doubles.push(`${relative(WEB, f)} (${path})`);
    }
    expect(orphans).toEqual([]);
    expect(doubles).toEqual([]);
  });

  it('no manifest route is also a platform route', () => {
    expect(all.filter((p) => PLATFORM_ROUTES.includes(p))).toEqual([]);
  });

  it('urlOf reads the file conventions', () => {
    expect(urlOf(join(ROUTES_DIR, 'studio/library.styles.$id.tsx'))).toEqual({ path: '/studio/library/styles/$id', layout: false });
    expect(urlOf(join(ROUTES_DIR, 'usage/spend/route.tsx'))).toEqual({ path: '/usage/spend', layout: true });
    expect(urlOf(join(ROUTES_DIR, 'index.tsx'))).toEqual({ path: '/', layout: false });
    expect(urlOf(join(ROUTES_DIR, 'n.$notificationId.tsx'))).toEqual({ path: '/n/$notificationId', layout: false });
  });

  it('every 2.1 route (fos21-p9) is still served (P-17)', () => {
    const fixture = JSON.parse(readFileSync(join(WEB, 'tests/fixtures/apps/routes-2.1.json'), 'utf8')) as { routes: string[] };
    const tree = treePaths();
    expect(fixture.routes.length).toBeGreaterThan(50);
    expect(fixture.routes.filter((p) => !tree.has(p))).toEqual([]);
  });
});
