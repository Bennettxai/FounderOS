import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as icons from 'lucide-react';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test, vi } from 'vitest';
import { AppsOptions } from '../src/renderer/apps/AppsCustomize';
import { AppsTab } from '../src/renderer/apps/AppsTab';
import { appPrefs, createAppZoom } from '../src/renderer/apps/app-prefs';
import { DEFAULT_APP_PREFS } from '../src/shared/app-prefs';
import { ALL_APPS, OPERATOR_SECTIONS } from '../src/shared/apps';

// Rendering the rail needs neither Electron's preload nor the inline image asset.
vi.mock('../src/renderer/api', () => ({ founderos: {} }));
vi.mock('../src/renderer/apps/guest-mark', () => ({ markSwap: vi.fn() }));

const routes = OPERATOR_SECTIONS.flatMap(s => s.apps.map(a => a.route));
const render = (nav = { route: '/finances', seq: 0 }) => renderToStaticMarkup(createElement(AppsTab, {
  config: {
    baseUrl: 'https://mini.test', baseUrlSource: 'default', baseUrlWarning: null,
    home: '/', repoPath: null, chatCwd: '/', platform: 'darwin', smoke: true,
    versions: { app: '', electron: '', chrome: '', node: '' },
  },
  nav, reloadSeq: 0, layer: true, onCard: () => {}, onSettings: () => {}, onSystemLink: () => {},
}));

describe('the desktop Apps navigation', () => {
  test('a legacy brain link cannot bring the agent map back into Apps', () => {
    expect(render({ route: '/brain', seq: 1 })).not.toMatch(/data-optimal-agents|\/brain/);
    expect(render()).not.toContain('data-optimal-agents');
  });
  test('an old preference cannot bring back the duplicate page navigation', () => {
    vi.stubGlobal('localStorage', { getItem: () => '1' });
    try {
      expect(render().includes('data-os-nav')).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  const nav = join(__dirname, '..', '..', 'lib', 'nav.ts');
  test('the sidebar and its card shortcuts include only Operator pages', () => {
    const html = render();
    expect([...html.matchAll(/data-app-route="([^"]+)"/g)].map(m => m[1])).toEqual(routes);
    expect([...html.matchAll(/data-app-card="([^"]+)"/g)].map(m => m[1])).toEqual(routes);
    expect(html).not.toMatch(/>System<|>Variants<|>Intelligence<|>Agents<|\/(agents|skills|org|brain)"/);
  });

  test.skipIf(!existsSync(nav))('every page button carries its FounderOS icon beside its label', () => {
    const html = render();
    const items = [...readFileSync(nav, 'utf8').matchAll(/href:\s*'([^']+)',\s*label:\s*'([^']+)',\s*icon:\s*(\w+)/g)];
    expect(items).toHaveLength(ALL_APPS.length);
    for (const [, route, label, name] of items) {
      if (!routes.includes(route!)) continue;
      const row = html.split(`data-app-route="${route}"`)[1]?.split('</button>')[0];
      const Icon = icons[name as keyof typeof icons] as icons.LucideIcon;
      const paths = renderToStaticMarkup(createElement(Icon)).split('>').slice(1).join('>');
      expect(row, route).toContain(paths);
      expect(row, route).toContain('aria-hidden="true"');
      expect(row, route).toContain(label);
    }
  });
});

describe('choosing which pages Apps shows', () => {
  const withPrefs = (prefs: typeof DEFAULT_APP_PREFS, check: () => void) => {
    appPrefs.setState(prefs, true);
    try { check(); } finally { appPrefs.setState(DEFAULT_APP_PREFS, true); }
  };

  test('the Apps header has a customize button that works inside the window\'s drag area', () => {
    const head = render().split('<div class="layer-head">')[1]?.split('</div>')[0] ?? '';
    expect(head).toContain('data-apps-customize');
    expect(head).toContain('aria-label="Apps settings"');
    expect(head).toContain('aria-haspopup="dialog"');
    expect(head).toContain('lucide-settings');
    const css = readFileSync(join(__dirname, '..', 'src', 'renderer', 'styles.css'), 'utf8');
    expect(css).toMatch(/\.rail-customize\s*\{[^}]*-webkit-app-region:\s*no-drag/);
  });

  test('a hidden page is not listed, and a renamed one shows its new name on its row and card button', () => {
    withPrefs({ hidden: ['/trading'], names: { '/finances': 'Money', '/brain': 'Knowledge' } }, () => {
      const html = render();
      expect(html).not.toContain('data-app-route="/trading"');
      expect(html).not.toMatch(/>Intelligence<|Knowledge|\/brain/);
      const row = html.split('data-app-route="/finances"')[1]?.split('</button>')[0];
      expect(row).toContain('<span>Money</span>');
      expect(html).toContain('aria-label="Open Money as a card in Build"');
    });
  });

  test('first visit selects the first visible route when Home is hidden', () => {
    withPrefs({ hidden: ['/', '/comms'], names: { '/funnel': 'Leads' } }, () => {
      const html = render({ route: '/', seq: 0 });
      expect(html).toContain('title="https://mini.test/funnel"');
      expect(html).toContain('data-app-route="/funnel" aria-current="page"');
    });
  });

  test('explicit navigation still opens hidden pages and settings destinations', () => {
    withPrefs({ hidden: ['/', '/comms'], names: {} }, () => {
      for (const route of ['/', '/comms', '/integrations', '/analytics', '/usage']) {
        const html = render({ route, seq: 1 });
        expect(html).toContain(`title="https://mini.test${route}"`);
        expect(html).not.toContain('aria-current="page"');
      }
    });
  });

  test('with every page hidden, the rail keeps its recovery button and falls back to Home', () => {
    withPrefs({ hidden: routes, names: {} }, () => {
      const html = render({ route: '/', seq: 0 });
      expect(html).not.toContain('data-app-route=');
      expect(html).toContain('data-apps-empty');
      expect(html).toContain('data-apps-customize');
      expect(html).toContain('title="https://mini.test/"');
    });
  });

  test('settings keep each eligible name and checkbox in sync with the sidebar', () => {
    withPrefs({ hidden: ['/trading'], names: { '/finances': 'Money' } }, () => {
      const html = renderToStaticMarkup(createElement(AppsOptions));
      expect([...html.matchAll(/data-app-option="([^"]+)"/g)].map(m => m[1])).toEqual(routes);
      expect(html).not.toMatch(/>System<|>Variants<|Doctor|Blueprint|Personas|Usage|\/(agents|skills|org|brain)"|Optimal Engine/);
      expect(html).toContain('Show in Operator');
      expect(html).toContain('11 of 12 shown');
      expect(html.match(/type="checkbox"/g)).toHaveLength(12);
      const trading = html.split('data-app-option="/trading"')[1]?.split('data-app-option=')[0] ?? '';
      expect(trading).toContain('aria-label="Show Trading in Operator"');
      expect(trading).not.toContain('checked=');
      const money = html.split('data-app-option="/finances"')[1]?.split('data-app-option=')[0] ?? '';
      expect(money).toContain('value="Money"');
      expect(money).toContain('placeholder="Finances"');
      expect(money).toContain('aria-label="Name for Finances"');
      expect(money).toContain('aria-label="Show Money in Operator"');
      expect(money).toMatch(/type="checkbox"[^>]*checked=""/);
      for (const section of OPERATOR_SECTIONS) expect(html).toContain(`>${section.label}<`);
    });
  });

  test('settings keep unchecked pages available after the entire rail is hidden', () => {
    withPrefs({ hidden: routes, names: {} }, () => {
      const html = renderToStaticMarkup(createElement(AppsOptions));
      expect(html).toContain('0 of 12 shown');
      expect(html.match(/type="checkbox"/g)).toHaveLength(12);
      expect(html).not.toContain('checked=');
      expect(html).toContain('>Reset<');
      expect(html).toContain('aria-label="Reset app visibility and names"');
      expect(html).not.toContain('disabled=');
    });
  });

  test('the default list is fully checked with no changes to reset', () => {
    const html = renderToStaticMarkup(createElement(AppsOptions));
    expect(html.match(/type="checkbox"[^>]*checked=""/g)).toHaveLength(12);
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Reset<\/button>/);
  });
});

test('Apps offers a smaller default page size with adjustable zoom in the toolbar', () => {
  const bar = render().split('class="apps-bar"')[1]?.split('class="apps-view"')[0] ?? '';
  expect(bar).toMatch(/<button[^>]*data-app-zoom-out[^>]*aria-label="Zoom out[^"]*"/);
  expect(bar).toMatch(/<button[^>]*data-app-zoom-reset[^>]*>90%<\/button>/);
  expect(bar).toMatch(/<button[^>]*data-app-zoom-in[^>]*aria-label="Zoom in[^"]*"/);
});

test('app zoom survives relaunch separately from the rail and ignores invalid or unavailable storage', () => {
  const saved = new Map<string, string>();
  const storage = { getItem: (key: string) => saved.get(key) ?? null, setItem: (key: string, value: string) => saved.set(key, value) };
  const zoom = createAppZoom(storage);
  zoom.setState(85);
  expect(createAppZoom(storage).getState()).toBe(85);
  for (const value of ['75.5', 'abc', '-10', '500', 'Infinity']) {
    saved.set('founderos:apps:zoom', value);
    expect(createAppZoom(storage).getState()).toBe(90);
  }
  const denied = () => { throw new Error('blocked'); };
  const session = createAppZoom({ getItem: denied, setItem: denied });
  expect(session.getState()).toBe(90);
  session.setState(100);
  expect(session.getState()).toBe(100);
});
