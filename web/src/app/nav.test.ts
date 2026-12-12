import { describe, expect, it } from 'vitest';
import { PIN, isWorkPath, railActiveId, railNav } from './frame/rail';
import { NAV_ITEMS, NAV_LAUNCHERS, RAIL, activeRailItem, railDigit } from './nav';

/**
 * C-64 (C §3.11, CR80): the rail replaces 2.1's grouped sidebar on every
 * page. Work, Terminals, Brain, Agents, Apps, the pins under Apps, Settings
 * at the bottom; `Cmd` 1 to 6 in the app and `Alt` 1 to 6 in a browser go to
 * the items top to bottom. 2.1's modules and launchers are Apps rows (D49).
 */

const pin = (id: string, name: string, href: string | null, launch: string | null = null) => ({ id, name, icon: id, group: null, state: 'yes' as const, href, launch, windows: [], titles: [], setupSlug: null });
const key = (code: string, init: KeyboardEventInit = {}) => new KeyboardEvent('keydown', { code, key: code.replace('Digit', ''), bubbles: true, cancelable: true, ...init });

describe('rail', () => {
  it('has the five items, then Settings at the bottom', () => {
    expect(RAIL.map((i) => `${i.label} ${i.href ?? '(drawer)'}`)).toEqual(['Work /work', 'Terminals /terminals', 'Brain /brain', 'Agents /agents', 'Apps (drawer)', 'Settings /settings']);
    const r = railNav(undefined, { pins: [] });
    expect(r.nav).toHaveLength(1);
    expect(r.nav[0]!.items.map((i) => i.id)).toEqual(['work', 'terminals', 'brain', 'agents', 'apps']);
    expect(r.footer.map((i) => i.id)).toEqual(['settings']);
    // Apps opens the drawer: no href.
    expect(r.nav[0]!.items.find((i) => i.id === 'apps')!.href).toBeUndefined();
    // T's /terminals is in this build, so Terminals is a link.
    expect(r.nav[0]!.items.find((i) => i.id === 'terminals')).toMatchObject({ href: '/terminals' });
    expect(r.nav[0]!.items.find((i) => i.id === 'terminals')!.hint).toBeUndefined();
  });

  it('lists the pins under Apps in pin order, and they take no key', () => {
    const r = railNav(undefined, { pins: [pin('studio', 'Studio', '/studio'), pin('funnel', 'Funnel', '/funnel'), pin('canopy', 'Canopy', null, 'canopy')] });
    expect(r.nav[1]!.items.map((i) => [i.id, i.label, i.href])).toEqual([
      [`${PIN}studio`, 'Studio', '/studio'],
      [`${PIN}funnel`, 'Funnel', '/funnel'],
      [`${PIN}canopy`, 'Canopy', undefined],
    ]);
    expect(r.keys.map((i) => i.id)).toEqual(['work', 'terminals', 'brain', 'agents', 'apps', 'settings']);
  });

  it('drops Brain and Agents when Settings switches them off; the keys close up', () => {
    const r = railNav({ brain: false, agents: false }, { pins: [] });
    expect(r.nav[0]!.items.map((i) => i.id)).toEqual(['work', 'terminals', 'apps']);
    expect(r.keys.map((i) => i.id)).toEqual(['work', 'terminals', 'apps', 'settings']);
  });

  it('lights the page own item, else its pin, else Apps while the drawer is open', () => {
    const pins = { pins: [pin('studio', 'Studio', '/studio')] };
    expect(activeRailItem('/brain/files')?.id).toBe('brain');
    expect(railActiveId('/work', pins, false)).toBe('work');
    expect(railActiveId('/work/abc', pins, true)).toBe('work');
    expect(railActiveId('/settings/people', pins, false)).toBe('settings');
    expect(railActiveId('/studio/calendar', pins, false)).toBe(`${PIN}studio`);
    expect(railActiveId('/funnel', pins, false)).toBe('');
    expect(railActiveId('/funnel', pins, true)).toBe('apps');
    expect(isWorkPath('/work')).toBe(true);
    expect(isWorkPath('/workx')).toBe(false);
  });

  it('keys: Cmd digit in the app, Alt digit in a browser, 1 to 6 only', () => {
    expect(railDigit(key('Digit3', { metaKey: true }), true)).toBe(3);
    expect(railDigit(key('Digit3', { altKey: true }), true)).toBeNull();
    expect(railDigit(key('Digit3', { altKey: true }), false)).toBe(3);
    expect(railDigit(key('Digit3', { metaKey: true }), false)).toBeNull();
    expect(railDigit(key('Digit7', { altKey: true }), false)).toBeNull();
    expect(railDigit(key('Digit1'), false)).toBeNull();
    expect(railDigit(key('Digit1', { altKey: true, shiftKey: true }), false)).toBeNull();
    expect(railDigit(key('Digit1', { altKey: true, ctrlKey: true }), false)).toBeNull();
  });

  it("keeps 2.1's modules and launchers for the Apps drawer, none of them a rail item but Brain, Agents and Settings", () => {
    const rail = new Set(RAIL.map((i) => i.href));
    expect(NAV_ITEMS.filter((i) => rail.has(i.href)).map((i) => i.id)).toEqual(['agents', 'brain', 'settings']);
    expect(NAV_LAUNCHERS.map((l) => l.id)).toEqual(['desktop', 'canopy']);
  });
});
