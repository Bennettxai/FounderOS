/**
 * The main sidebar's two facts: which screen is open, and whether its second
 * layer (that screen's own list: cards, workspaces, FounderOS pages) shows.
 */
import { matchAppRoute } from '../../shared/apps';
import type { TabId } from '../../shared/channels';

export type Nav = { tab: TabId; layer: boolean };

export const initialTab = (hash: string): TabId =>
  hash === '#live-machines' ? 'computers' : hash === '#agent-memory' ? 'memory' : 'build';

export const agentSections = [
  { route: '/agents', label: 'Overview' },
  { route: '/skills', label: 'Skills' },
  { route: '/org', label: 'Org Chart' },
] as const;
export type AgentPage = typeof agentSections[number]['route'];

export function appDestination(route: string) {
  if (matchAppRoute(route) !== route) return null;
  if (route === '/brain') return { tab: 'memory' } as const;
  const section = agentSections.find(s => s.route === route);
  return section ? { tab: 'agents', page: section.route } as const : { tab: 'apps' } as const;
}

export const hasLayer = (tab: TabId) => tab === 'build' || tab === 'terminal' || tab === 'apps';

/** A full-page view leaves the saved sidebar preference alone. */
export const pressTab = (nav: Nav, pressed: TabId): Nav =>
  !hasLayer(pressed) ? { ...nav, tab: pressed } : { tab: pressed, layer: pressed !== nav.tab || !nav.layer };

export const LAYER_KEY = 'founderos.nav.layer';

/** What was remembered about the layer: it shows unless it was folded. */
export const parseLayer = (raw: string | null): boolean => raw !== '0';

// A per-viewer convenience; storage can be missing or throw, and the app must work the same either way.
export function loadLayer(): boolean {
  try {
    return parseLayer(localStorage.getItem(LAYER_KEY));
  } catch {
    return true;
  }
}
export function saveLayer(layer: boolean): void {
  try {
    localStorage.setItem(LAYER_KEY, layer ? '1' : '0');
  } catch {
    // only the remembered shape is lost
  }
}
