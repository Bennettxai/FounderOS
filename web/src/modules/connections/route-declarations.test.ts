import { describe, expect, it } from 'vitest';
import { CONNECTION_SLUGS } from '@/api/catalog.gen';
import { createQueryClient } from '@/app/query-client';
import { createAppRouter } from '@/app/router';

/**
 * Every route declares staticData.connections (M10 §5.6; [] allowed), and the
 * honesty test reads it. UNDECLARED lists the routes that were built before
 * the contract landed (P1 placeholders and M12's screens); each owner removes
 * its entries when it declares. A new route missing from both fails here.
 */
const UNDECLARED = new Set([
  '/', '/agents/', '/blueprint/', '/brain/', '/brain/ask', '/brain/files', '/brain/tree', '/compute/', '/funnel/', '/lab/',
  '/skills/', '/studio/', '/usage/', '/login', '/register', '/welcome', '/join/', '/join/$token',
  '/settings', '/settings/', '/settings/appearance', '/settings/danger', '/settings/models', '/settings/notifications', '/settings/people',
  '/settings/security', '/settings/setup',
]);

describe('route declarations', () => {
  const router = createAppRouter(createQueryClient());
  const routes = Object.values(router.routesById).filter((r) => r.id !== '__root__');

  it('every route declares the connections it reads', () => {
    const missing = routes.filter((r) => !Array.isArray(r.options.staticData?.connections) && !UNDECLARED.has(r.id)).map((r) => r.id);
    expect(missing, 'routes without staticData.connections').toEqual([]);
  });

  it('declared slugs are catalogue slugs', () => {
    for (const r of routes) {
      for (const s of r.options.staticData?.connections ?? []) expect(CONNECTION_SLUGS as readonly string[]).toContain(s);
    }
  });

  it('the Connections route declares its own', () => {
    // An entry left in UNDECLARED after its route declares is harmless; the owner tidies it.
    expect(routes.find((r) => r.id === '/connections/')?.options.staticData?.connections).toEqual([]);
  });
});
