import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { ALL_APPS, APP_SECTIONS, DEFAULT_APP_ROUTE, OPERATOR_SECTIONS, matchAppRoute, routeOfUrl } from '../src/shared/apps';

describe('the APPS rail', () => {
  test('OPERATE lists the FounderOS operate pages, in order', () => {
    const operate = APP_SECTIONS.find((s) => s.id === 'operate');
    expect(operate?.apps).toEqual([
      { label: 'Home', route: '/' },
      { label: 'Comms', route: '/comms' },
      { label: 'Funnel', route: '/funnel' },
      { label: 'Workflows', route: '/workflows' },
      { label: 'Social', route: '/social' },
      { label: 'Content', route: '/content' },
      { label: 'Brand Deals', route: '/brand-deals' },
      { label: 'Finances', route: '/finances' },
      { label: 'Trading', route: '/trading' },
      { label: 'Clients', route: '/clients' },
      { label: 'CRM', route: '/crm' },
      { label: 'AdPilot', route: '/adpilot' },
    ]);
  });

  test('the page registry carries every FounderOS nav group in order', () => {
    expect(APP_SECTIONS.map((s) => [s.id, s.label])).toEqual([
      ['operate', 'Operate'],
      ['agents', 'Agents'],
      ['intelligence', 'Intelligence'],
      ['system', 'System'],
      ['variants', 'Variants'],
    ]);
    const routes = (id: string) => APP_SECTIONS.find((s) => s.id === id)?.apps.map((a) => a.route);
    expect(routes('agents')).toEqual(['/agents', '/skills', '/org']);
    expect(routes('intelligence')).toEqual(['/brain', '/doctor', '/blueprint']);
    expect(routes('system')).toEqual(['/integrations', '/usage', '/analytics']);
    expect(routes('variants')).toEqual(['/personas']);
    expect(ALL_APPS.find((a) => a.route === '/brain')?.label).toBe('Optimal Engine');
    expect(ALL_APPS.find((a) => a.route === '/integrations')?.label).toBe('Connections');
  });

  test('the desktop Apps list offers only Operate pages', () => {
    expect(OPERATOR_SECTIONS).toEqual([APP_SECTIONS.find(s => s.id === 'operate')]);
  });

  test('every route is an absolute path and appears once', () => {
    const routes = ALL_APPS.map((a) => a.route);
    expect(new Set(routes).size).toBe(routes.length);
    for (const r of routes) expect(r).toMatch(/^\/[a-z-]*$/);
    expect(routes).toContain(DEFAULT_APP_ROUTE);
  });

  // Drift guard: the root app's nav (lib/nav.ts) is the source of truth. The
  // desktop package cannot import it, so it reads the file as text.
  const nav = join(__dirname, '..', '..', 'lib', 'nav.ts');
  const ROOT_GROUPS = {
    operate: 'NAV_OPERATE',
    agents: 'NAV_AGENTS',
    intelligence: 'NAV_INTELLIGENCE',
    system: 'NAV_SYSTEM',
    variants: 'NAV_LIBRARY',
  } as const;
  for (const [id, constName] of Object.entries(ROOT_GROUPS)) {
    test.skipIf(!existsSync(nav))(`${id} matches ${constName} in the root lib/nav.ts, labels included`, () => {
      const src = readFileSync(nav, 'utf8');
      const block = src.match(new RegExp(`export const ${constName}[^=]*=\\s*\\[([\\s\\S]*?)\\];`));
      expect(block, `${constName} not found in lib/nav.ts`).not.toBeNull();
      const rootItems = [...block![1]!.matchAll(/href:\s*'([^']+)',\s*label:\s*'([^']+)'/g)].map((m) => ({
        label: m[2],
        route: m[1],
      }));
      expect(rootItems.length).toBeGreaterThan(0);
      expect(APP_SECTIONS.find((s) => s.id === id)?.apps).toEqual(rootItems);
    });
  }
});

describe('matchAppRoute (which rail item a page belongs to)', () => {
  test('settings links and pages outside Operator still resolve', () => {
    for (const route of ['/agents', '/skills', '/org', '/integrations', '/analytics', '/usage', '/brain', '/doctor', '/blueprint', '/personas']) {
      expect(matchAppRoute(route)).toBe(route);
    }
  });

  test('exact routes match themselves', () => {
    expect(matchAppRoute('/finances')).toBe('/finances');
    expect(matchAppRoute('/')).toBe('/');
  });

  test('a sub-page belongs to its app', () => {
    expect(matchAppRoute('/crm/lead-42')).toBe('/crm');
    expect(matchAppRoute('/brand-deals/')).toBe('/brand-deals');
  });

  test('Home only matches the root itself', () => {
    expect(matchAppRoute('/settings')).toBeNull();
    expect(matchAppRoute('/financesx')).toBeNull();
  });
});

describe('routeOfUrl (which rail item the webview is showing)', () => {
  const base = 'https://mini.test:8443';

  test('a FounderOS page maps to its rail route', () => {
    expect(routeOfUrl('https://mini.test:8443/finances?tab=stripe#x', base)).toBe('/finances');
    expect(routeOfUrl('https://mini.test:8443/', base)).toBe('/');
    expect(routeOfUrl('https://mini.test:8443/crm/lead-42', base)).toBe('/crm');
  });

  test('a base with a path prefix is stripped first', () => {
    expect(routeOfUrl('https://host.test/os/finances', 'https://host.test/os')).toBe('/finances');
    expect(routeOfUrl('https://host.test/os', 'https://host.test/os')).toBe('/');
  });

  test('anything off FounderOS, or not a URL, has no rail item', () => {
    expect(routeOfUrl('https://stripe.com/finances', base)).toBeNull();
    expect(routeOfUrl('about:blank', base)).toBeNull();
    expect(routeOfUrl('', base)).toBeNull();
  });
});

describe('where FounderOS\'s pages are listed', () => {
  test('the page lists stay in Apps and its Settings editor', () => {
    const renderer = join(__dirname, '..', 'src', 'renderer');
    const listing = (readdirSync(renderer, { recursive: true }) as string[])
      .map(f => f.split('\\').join('/'))
      .filter(f => /\.tsx?$/.test(f) && !f.startsWith('apps/') && f !== 'terminal/SettingsControls.tsx')
      .filter(f => /\b(APP_SECTIONS|ALL_APPS|OPERATOR_SECTIONS|AppsOptions)\b/.test(readFileSync(join(renderer, f), 'utf8')));
    expect(listing).toEqual([]);
  });
});
