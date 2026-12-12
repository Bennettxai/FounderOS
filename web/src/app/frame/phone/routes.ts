import { NAV_ITEMS, activeNavItem, type NavItem } from '../../nav';

/**
 * Which screens the phone is for (W14 §4.1). Phone-first routes get layouts
 * made for one hand and full use; every other route is view-only below
 * 600 px: it reads cleanly, its write controls (`data-fos-write`) aren't
 * drawn, one line says editing is on a larger screen, and the write guard
 * refuses any write that slips through (W14-03).
 */

const norm = (p: string) => p.replace(/\/+$/, '') || '/';

/** Exact paths and prefixes (a prefix ends in "/"). */
const PHONE_FIRST: string[] = [
  '/',
  '/approvals',
  '/approvals/',
  '/chat',
  '/notifications',
  '/capture',
  '/n/',
  '/studio',
  '/studio/videos/',
  '/studio/t/',
  '/studio/calendar',
  '/compute',
  '/compute/',
  '/settings/notifications',
  '/settings/security',
];

/** Inside phone-first prefixes, the parts that are still view-only (W13's This Mac tools). */
const VIEW_ONLY_INSIDE: string[] = ['/compute/this-mac'];

export function isPhoneFirst(pathname: string): boolean {
  const p = norm(pathname);
  if (VIEW_ONLY_INSIDE.some((v) => p === v || p.startsWith(`${v}/`))) return false;
  return PHONE_FIRST.some((r) => (r.endsWith('/') && r !== '/' ? p.startsWith(r) : p === r));
}

export function isViewOnlyPath(pathname: string): boolean {
  return !isPhoneFirst(pathname);
}

/** Detail screens hide the bottom bar and show the back chevron (a thread, Watch, an approval, a machine, a notification hop). */
export function detailOf(pathname: string, search: Record<string, unknown> = {}): { back: string } | null {
  const p = norm(pathname);
  if (p.startsWith('/approvals/')) return { back: '/approvals' };
  if (p.startsWith('/studio/videos/')) return { back: '/studio' };
  if (p.startsWith('/studio/t/')) return { back: '/studio' };
  if (p.startsWith('/compute/') && p !== '/compute') return { back: '/compute' };
  if (p.startsWith('/n/')) return { back: '/notifications' };
  if (p === '/chat' && typeof search.thread === 'string' && search.thread) return { back: '/chat' };
  if (p === '/settings/notifications' || p === '/settings/security') return null;
  return null;
}

const TITLES: [RegExp, string][] = [
  [/^\/approvals(\/|$)/, 'Approvals'],
  [/^\/notifications$/, 'Notifications'],
  [/^\/capture$/, 'New idea'],
  [/^\/n\//, 'Notifications'],
  [/^\/studio\/calendar$/, 'Calendar'],
  [/^\/studio\/videos\//, 'Watch'],
  [/^\/chat$/, 'Chats'],
];

/** The top bar's title. */
export function phoneTitle(pathname: string): string {
  const p = norm(pathname);
  for (const [re, t] of TITLES) if (re.test(p)) return t;
  return activeNavItem(p)?.label ?? 'FounderOS';
}

export type MoreLink = { id: string; label: string; href: string; icon?: NavItem['icon'] };

/** More's first group: the phone-first screens without a bar item. */
export const MORE_FIRST: { id: string; label: string; href: string }[] = [
  { id: 'notifications', label: 'Notifications', href: '/notifications' },
  { id: 'studio', label: 'Studio', href: '/studio' },
  { id: 'calendar', label: 'Calendar', href: '/studio/calendar' },
  { id: 'compute', label: 'Compute', href: '/compute' },
];

/** More's View only group: every other sidebar item. */
export function moreViewOnly(): NavItem[] {
  const shown = new Set(['home', 'chat', 'studio', 'compute']);
  return NAV_ITEMS.filter((i) => !shown.has(i.id));
}
