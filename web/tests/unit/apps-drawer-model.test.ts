import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NAV } from '@/app/nav';
import type { Manifest } from '@/modules/apps/api';
import { setCanvasApiForTest, type CanvasWindowLike, type OpenSpec } from '@/modules/apps/canvas-bridge';
import { passedThreshold } from '@/modules/apps/drag';
import { canPin, canWindow, groupRows, openableWindows, primaryWindow, rowsOf, windowPath } from '@/modules/apps/drawer-model';
import { landingTarget } from '@/modules/apps/landing';
import { openAsWindow, openOrFocus, specFor } from '@/modules/apps/open';
import { MAX_PINS, pinnedRows, togglePin } from '@/modules/apps/pins';
import { filterRows, matchesText } from '@/modules/apps/search';
import { elsewhere, inModule, prefixesOf } from '@/modules/apps/window/paths';

/**
 * The Apps drawer's model (P-08, P-09, P-10, P-11, P-13, P-16), pure parts:
 * row order and groups, states, search, pins, the window spec and the
 * duplicate rule, the landing, and window paths.
 */
const DIR = join(__dirname, '../../../desktop/backend-go/internal/founderos/modules/manifests');
function served(): Manifest[] {
  return readdirSync(DIR)
    .map((f) => JSON.parse(readFileSync(join(DIR, f), 'utf8')) as Manifest & { x_fos?: unknown })
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
    .map(({ x_fos: _x, ...m }) => ({ ...m, available: m.id === 'contentlab' ? 'needs_setup' : 'yes' }) as Manifest);
}

describe('P-08: rows and search', () => {
  const rows = rowsOf(served());

  it("rows follow 2.1's sidebar order, launchers included, then Coming later", () => {
    const sidebar = NAV.flatMap((s) => [...s.items.map((i) => (i.id === 'lab' ? 'contentlab' : i.id)), ...(s.launchers ?? []).map((l) => l.id)]);
    // 2.1's sidebar drew Brain's group after the Workforce launchers; the registry follows platform.Modules, the same order.
    expect(rows.map((r) => r.id)).toEqual([...sidebar, 'whatsapp', 'user_module']);
    expect(groupRows(rows).map((g) => g.label)).toEqual([null, 'Make', 'Workforce', 'Knowledge', 'System', 'Coming later']);
  });

  it('typing "fun" leaves Funnel', () => {
    expect(filterRows(rows, 'fun').map((r) => r.id)).toEqual(['funnel']);
    expect(filterRows(rows, 'FUN').map((r) => r.id)).toEqual(['funnel']);
  });

  it('matches route and window titles, by substring and word prefix', () => {
    expect(filterRows(rows, 'queue').map((r) => r.id)).toEqual(['studio']);
    expect(filterRows(rows, 'lead mag').map((r) => r.id)).toEqual(['funnel']);
    expect(filterRows(rows, 'break').map((r) => r.id)).toEqual(['contentlab']);
    expect(matchesText('Content Lab ideas', 'lab id')).toBe(true);
    expect(matchesText('Content Lab', 'tent')).toBe(true);
    expect(matchesText('Content Lab', 'zzz')).toBe(false);
    expect(filterRows(rows, 'nothing like this')).toEqual([]);
    expect(filterRows(rows, '  ')).toHaveLength(rows.length);
  });
});

describe('P-09: states', () => {
  const rows = rowsOf(served());
  const row = (id: string) => rows.find((r) => r.id === id)!;

  it('needs_setup names its Set up slug; yes has none', () => {
    expect(row('contentlab')).toMatchObject({ state: 'needs_setup', setupSlug: 'contentlab' });
    expect(row('funnel')).toMatchObject({ state: 'yes', setupSlug: null });
  });

  it('reserved rows have no actions and no window', () => {
    for (const id of ['whatsapp', 'user_module']) {
      const r = row(id);
      expect(r.state).toBe('reserved');
      expect(canWindow(r)).toBe(false);
      expect(canPin(r)).toBe(false);
      expect(r.href).toBeNull();
    }
  });

  it('a module the registry serves as reserved is reserved in the drawer', () => {
    const m = { ...served()[0], available: 'reserved' } as Manifest;
    expect(rowsOf([m])[0]).toMatchObject({ state: 'reserved', href: null, windows: [] });
  });

  it('launchers open their own window; Desktop and Canopy have no route', () => {
    expect(row('desktop')).toMatchObject({ launch: 'desktop', href: null });
    expect(canWindow(row('desktop'))).toBe(false);
  });
});

describe('P-10: pins', () => {
  it('toggles, and a 7th is refused', () => {
    expect(togglePin([], 'studio')).toEqual(['studio']);
    expect(togglePin(['studio', 'funnel'], 'studio')).toEqual(['funnel']);
    const six = ['a', 'b', 'c', 'd', 'e', 'f'];
    expect(MAX_PINS).toBe(6);
    expect(togglePin(six, 'g')).toBeNull();
  });

  it('pinned rows follow position and skip modules the registry no longer lists', () => {
    const rows = rowsOf(served());
    const pins = pinnedRows({ pins: [{ module: 'usage', position: 1 }, { module: 'studio', position: 0 }, { module: 'gone', position: 2 }] }, rows);
    expect(pins.map((p) => p.id)).toEqual(['studio', 'usage']);
  });
});

describe('P-11: open as window', () => {
  const rows = rowsOf(served());
  const studio = rows.find((r) => r.id === 'studio')!;
  afterEach(() => setCanvasApiForTest(null));

  it('Studio expands to Chat, Queue and Calendar; each page opens on its own path', () => {
    expect(openableWindows(studio).map((w) => [w.page, w.path])).toEqual([
      ['chat', '/studio'],
      ['queue', '/studio/queue'],
      ['calendar', '/studio/calendar'],
    ]);
    expect(windowPath({ routes: [{ path: '/funnel', title: 'x' }, { path: '/funnel/journeys', title: 'y' }] }, { page: 'overview' })).toBe('/funnel');
  });

  it('the spec is a module window with ref studio:chat and the page default size 720x760', () => {
    const spec = specFor(studio, primaryWindow(studio)!, 'ws-1');
    expect(spec).toEqual({ kind: 'module', ref: { type: 'module_page', id: 'studio:chat' }, props: { path: '/studio' }, title: 'Studio chat', size: { w: 720, h: 760 } });
  });

  it('the Brain window is workspace-wide; Chat opens as a page (it needs a thread)', () => {
    const brain = rows.find((r) => r.id === 'brain')!;
    expect(specFor(brain, openableWindows(brain)[0], 'ws-1')).toMatchObject({ kind: 'brain', ref: { type: 'brain', id: 'ws-1' }, props: { level: 'dial' } });
    expect(canWindow(rows.find((r) => r.id === 'chat')!)).toBe(false);
  });

  it('the same ref and path focuses the existing window; another path opens a new one', async () => {
    const wins: CanvasWindowLike[] = [];
    const focused: string[] = [];
    setCanvasApiForTest({
      activeEngine: () => ({ setProps: async () => undefined }),
      openWindow: async (s: OpenSpec) => {
        const w = { id: `w${wins.length + 1}`, kind: s.kind, ref: s.ref, title: s.title, props: s.props };
        wins.push(w);
        return w;
      },
      findWindow: (ref, match) => wins.find((w) => w.ref?.id === ref.id && w.ref?.type === ref.type && (!match || match(w))) ?? null,
      focusWindow: (id) => {
        focused.push(id);
        return true;
      },
    });
    const spec = specFor(studio, primaryWindow(studio)!, 'ws-1')!;
    expect(await openOrFocus(spec)).toBe('opened');
    expect(await openOrFocus(spec)).toBe('focused');
    expect(wins).toHaveLength(1);
    expect(focused).toEqual(['w1']);
    expect(await openOrFocus({ ...spec, props: { path: '/studio/queue' } })).toBe('opened');
    expect(wins).toHaveLength(2);
  });

  it('a refusal from the canvas (space full, reserved) says why', async () => {
    const fail = vi.fn();
    setCanvasApiForTest({
      activeEngine: () => ({ setProps: async () => undefined }),
      openWindow: async () => Promise.reject(Object.assign(new Error('This space is full'), { code: 'conflict' })),
      findWindow: () => null,
      focusWindow: () => false,
    });
    expect(await openOrFocus(specFor(studio, primaryWindow(studio)!, 'ws-1')!, undefined, fail)).toBe('failed');
    expect(fail).toHaveBeenCalledWith('This space is full');
  });

  it('without a canvas it says so; off Work it goes to Work first', async () => {
    setCanvasApiForTest({});
    const spec = specFor(studio, primaryWindow(studio)!, 'ws-1')!;
    expect(await openOrFocus(spec)).toBe('no_canvas');
    const navigate = vi.fn();
    expect(await openAsWindow(spec, { pathname: '/funnel', navigate, timeoutMs: 0 })).toBe('no_canvas');
    expect(navigate).toHaveBeenCalledWith('/work');
    navigate.mockClear();
    await openAsWindow(spec, { pathname: '/work', navigate, timeoutMs: 0 });
    expect(navigate).not.toHaveBeenCalled();
  });

  it('a drag starts at 4 px', () => {
    expect(passedThreshold({ x: 0, y: 0 }, { x: 3, y: 0 })).toBe(false);
    expect(passedThreshold({ x: 0, y: 0 }, { x: 4, y: 0 })).toBe(true);
    expect(passedThreshold({ x: 10, y: 10 }, { x: 13, y: 13 })).toBe(true);
  });
});

describe('P-16 and P-17: the landing', () => {
  it('/ follows FOS_LANDING and keeps the search string', () => {
    expect(landingTarget({ search: '', phone: false, landing: 'work' })).toBe('/work');
    expect(landingTarget({ search: '', phone: false, landing: 'home' })).toBe('/home');
    expect(landingTarget({ search: '', phone: false, landing: null })).toBe('/work');
    expect(landingTarget({ search: '?view=grid', phone: false, landing: 'work' })).toBe('/work?view=grid');
  });

  it('/?sample=1 always goes to /home?sample=1; a phone goes to /home', () => {
    expect(landingTarget({ search: '?sample=1', phone: false, landing: 'work' })).toBe('/home?sample=1');
    expect(landingTarget({ search: '', phone: true, landing: 'work' })).toBe('/home');
  });
});

describe('P-13: paths inside a window', () => {
  const mods = served();
  const studio = mods.find((m) => m.id === 'studio')!;

  it("a path belongs to the module's prefixes, as modules.ValidateWindow checks", () => {
    expect(prefixesOf(studio)).toEqual(['/studio']);
    expect(inModule(studio, '/studio/queue')).toBe(true);
    expect(inModule(studio, '/studio?x=1')).toBe(true);
    expect(inModule(studio, '/settings')).toBe(false);
    expect(inModule(studio, '/studiox')).toBe(false);
    expect(inModule(studio, '//evil/studio')).toBe(false);
    expect(inModule(studio, '/studio/../settings')).toBe(false);
  });

  it('a link to another module opens its window if it offers one, else the page', () => {
    expect(elsewhere(mods, '/usage')).toMatchObject({ kind: 'window', page: 'overview', path: '/usage' });
    expect(elsewhere(mods, '/funnel/journeys')).toMatchObject({ kind: 'window', page: 'journeys' });
    expect(elsewhere(mods, '/settings/people')).toEqual({ kind: 'page', path: '/settings/people' });
    expect(elsewhere(mods, '/approvals')).toEqual({ kind: 'page', path: '/approvals' });
  });
});
