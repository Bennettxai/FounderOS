/**
 * FounderOS pages rendered in-app from the mini.
 *
 * The sections mirror the root app's sidebar groups in lib/nav.ts, in its
 * order and with its labels (desktop/ cannot import root code; tests/
 * apps.test.ts reads that file and fails on drift). Keep the full registry
 * for links and cards even when a page is outside the Apps sidebar.
 */

import { CONTENT_URL } from './urls';

export type AppEntry = { label: string; route: string };
export type AppSectionId = 'operate' | 'agents' | 'intelligence' | 'system' | 'variants';
export type AppSection = { id: AppSectionId; label: string; apps: AppEntry[] };

export const APP_SECTIONS: AppSection[] = [
  {
    id: 'operate',
    label: 'Operate',
    apps: [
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
    ],
  },
  {
    id: 'agents',
    label: 'Agents',
    apps: [
      { label: 'Agents', route: '/agents' },
      { label: 'Skills', route: '/skills' },
      { label: 'Org Chart', route: '/org' },
    ],
  },
  {
    id: 'intelligence',
    label: 'Intelligence',
    apps: [
      { label: 'Optimal Engine', route: '/brain' },
      { label: 'Doctor', route: '/doctor' },
      { label: 'Blueprint', route: '/blueprint' },
    ],
  },
  {
    id: 'system',
    label: 'System',
    apps: [
      { label: 'Connections', route: '/integrations' },
      { label: 'Usage', route: '/usage' },
      { label: 'Analytics', route: '/analytics' },
    ],
  },
  {
    id: 'variants',
    label: 'Variants',
    apps: [{ label: 'Personas', route: '/personas' }],
  },
];

export const ALL_APPS: AppEntry[] = APP_SECTIONS.flatMap((s) => s.apps);

/** The Apps sidebar and its settings share the same choices. */
export const OPERATOR_SECTIONS = APP_SECTIONS.filter(s => s.id === 'operate');

export const DEFAULT_APP_ROUTE = '/';

/**
 * The <webview> session for FounderOS pages: persistent, so sign-ins and
 * page state survive restarts, and separate from the app's own session.
 */
export const APPS_PARTITION = 'persist:founderos';

/** The registered route a page belongs to (its app, or a sub-page of it), or null. */
export function matchAppRoute(pathname: string): string | null {
  const p = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
  if (p === '/' || p === '') return '/';
  for (const { route } of ALL_APPS) {
    if (route === '/') continue;
    if (p === route || p.startsWith(`${route}/`)) return route;
  }
  return null;
}

/** The registered route of a full URL inside FounderOS (base may carry a path prefix), or null. */
export function routeOfUrl(url: string, base: string): string | null {
  if (url === CONTENT_URL) return '/content';
  let u: URL;
  let b: URL;
  try {
    u = new URL(url);
    b = new URL(base);
  } catch {
    return null;
  }
  if (u.origin !== b.origin) return null;
  const prefix = b.pathname.replace(/\/+$/, '');
  if (prefix && u.pathname !== prefix && !u.pathname.startsWith(`${prefix}/`)) return null;
  return matchAppRoute(u.pathname.slice(prefix.length) || '/');
}
