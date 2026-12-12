// @vitest-environment node
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { FRAME_REPRESENTATIVES, VIS_ROUTES, frameRepresentative, probesFrameHere } from './routes';

// W03-09: the harness's route list equals the route tree minus test-only
// routes, so a new route can't be skipped. The tree is the router plugin's
// generated FileRoutesByFullPath.

const web = join(dirname(fileURLToPath(import.meta.url)), '../..');
/** Routes that exist only for tests (none today; research 05 named /__kg-spike, since deleted). */
const TEST_ONLY = new Set(['/__kg-spike']);

function routeTree(): string[] {
  const gen = readFileSync(join(web, 'src/app/routeTree.gen.ts'), 'utf8');
  const body = gen.match(/export interface FileRoutesByFullPath \{([\s\S]*?)\n\}/)?.[1] ?? '';
  const paths = [...body.matchAll(/^\s*'([^']+)':/gm)].map((m) => m[1]!);
  const norm = paths.map((p) => (p.length > 1 ? p.replace(/\/$/, '') : p));
  return [...new Set(norm)].filter((p) => !TEST_ONLY.has(p)).sort();
}

describe('the harness route list (W03-09)', () => {
  it('reads the route tree', () => {
    expect(routeTree().length).toBeGreaterThan(40);
    expect(routeTree()).toContain('/connections');
  });

  it('equals the route tree minus test-only routes', () => {
    expect(VIS_ROUTES.map((r) => r.pattern).sort()).toEqual(routeTree());
  });

  it('lists each route once, and every URL fills its pattern', () => {
    const patterns = VIS_ROUTES.map((r) => r.pattern);
    expect(new Set(patterns).size).toBe(patterns.length);
    for (const r of VIS_ROUTES) {
      const re = new RegExp(`^${r.pattern.replace(/\$[a-zA-Z]+/g, '[^/]+')}$`);
      expect(r.path.split('?')[0], r.pattern).toMatch(re);
    }
  });

  it('a redirect names a route on the list', () => {
    for (const r of VIS_ROUTES.filter((x) => x.redirectsTo)) expect(VIS_ROUTES.some((x) => x.pattern === r.redirectsTo)).toBe(true);
  });
});

// CR30: the shared frame's triggers run once per module, on one representative route.
describe('shared-frame representatives (CR30)', () => {
  const probed = VIS_ROUTES.filter((r) => !r.redirectsTo);
  const modules = new Set(probed.map((r) => r.pattern.split('/')[1] ?? ''));

  it('every module has one representative, a probed route of that module, its root where it has one', () => {
    expect(new Set(Object.keys(FRAME_REPRESENTATIVES))).toEqual(modules);
    for (const [m, rep] of Object.entries(FRAME_REPRESENTATIVES)) {
      expect(probed.some((r) => r.pattern === rep), rep).toBe(true);
      expect(rep.split('/')[1] ?? '', rep).toBe(m);
      const root = m ? `/${m}` : '/';
      if (probed.some((r) => r.pattern === root)) expect(rep).toBe(root);
    }
  });

  it('the frame is probed only on the representative; main everywhere', () => {
    for (const r of probed) {
      expect(probesFrameHere(r.pattern, 'main')).toBe(true);
      for (const l of ['topbar', 'sidebar', 'dock']) expect(probesFrameHere(r.pattern, l)).toBe(frameRepresentative(r.pattern) === r.pattern);
    }
  });
});
