import type { ShellNavItem } from '@/components/app-shell';
import { isModuleOn } from '@/lib/modules';
import { iconFor } from '@/modules/apps/icons';
import type { AppPins } from '@/modules/apps/pins';
import { RAIL, activeRailItem, navItem } from '../nav';

/**
 * The rail's model (C §3.11, C-64, CR80), kept apart from the frame so it is
 * tested without a DOM (nav.test.ts).
 */
export const PIN = 'pin:';

/** /work and /work/<space> are Work. */
export function isWorkPath(pathname: string): boolean {
  return pathname === '/work' || pathname.startsWith('/work/');
}

type RailNav = {
  nav: { label?: string; items: ShellNavItem[] }[];
  footer: ShellNavItem[];
  /** What Cmd or Alt 1 to 6 open, top to bottom (the pins take no key). */
  keys: ShellNavItem[];
};

/**
 * The rail as the kit AppShell's nav (C §3.11, CR80): the five items, the
 * pins under Apps as their own group, Settings in the footer. Brain and
 * Agents leave it when Settings switches them off, as 2.1's sidebar did.
 * Until the library's icon-rail mode (L-C-3) it is the kit sidebar, which
 * collapses to icons.
 */
export function railNav(states: Parameters<typeof isModuleOn>[0], pins: Pick<AppPins, 'pins'>, hidden: readonly string[] = []): RailNav {
  // T's /terminals is in since P2, so every item is a link but Apps (C-64's "disabled before T" is over).
  const items: ShellNavItem[] = RAIL.filter((i) => i.id !== 'settings' && (!i.module || isModuleOn(states, navItem(i.module))))
    .filter((i) => i.id === 'work' || i.id === 'apps' || !hidden.includes(i.id))
    .map((i) => ({ id: i.id, label: i.label, icon: i.icon, href: i.href }));
  const settings = RAIL.find((i) => i.id === 'settings')!;
  const footer: ShellNavItem[] = [{ id: settings.id, label: settings.label, icon: settings.icon, href: settings.href }];
  const pinned: ShellNavItem[] = pins.pins.map((p) => ({ id: `${PIN}${p.id}`, label: p.name, icon: iconFor(p.icon), href: p.href ?? undefined }));
  return {
    nav: pinned.length ? [{ items }, { label: 'Pinned', items: pinned }] : [{ items }],
    footer,
    keys: [...items, ...footer],
  };
}

/** The lit rail item: the page's own item, else a pin whose page this is, else Apps while its drawer is open. */
export function railActiveId(pathname: string, pins: Pick<AppPins, 'pins'>, appsOpen: boolean): string {
  const own = activeRailItem(pathname);
  if (own) return own.id;
  const p = pathname.replace(/\/+$/, '') || '/';
  const pin = pins.pins.find((r) => r.href && r.href !== '/' && (p === r.href || p.startsWith(`${r.href}/`)));
  if (pin) return `${PIN}${pin.id}`;
  return appsOpen ? 'apps' : '';
}

