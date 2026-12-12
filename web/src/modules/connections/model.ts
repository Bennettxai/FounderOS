import {
  CATALOGUE,
  CONNECTION_ALIASES,
  CONNECTION_CATEGORIES,
  CONNECTION_SLUGS,
  type CatalogueEntry,
  type ConnectionAlias,
  type ConnectionCategory,
  type ConnectionSlug,
} from '@/api/catalog.gen';

/**
 * M10 Connections, pure parts (spec/modules/M10-connections.md §5.1, §5.6):
 * the one wording function, slug and alias resolution, the Set up href, the
 * return-path rule, and the board's sections. No React, no fetching.
 */

export type { ConnectionAlias, ConnectionCategory, ConnectionSlug };
export type ConnectionState = 'live' | 'key_saved' | 'error' | 'not_set_up';
export type ConnectionTone = 'ok' | 'warn' | 'err' | 'off';

export const CONNECTION_STATES: readonly ConnectionState[] = ['live', 'key_saved', 'error', 'not_set_up'];
export const CATEGORIES = CONNECTION_CATEGORIES;

const WORDS: Record<ConnectionState, { label: string; tone: ConnectionTone }> = {
  live: { label: 'Live', tone: 'ok' },
  key_saved: { label: 'Key saved', tone: 'warn' },
  error: { label: 'Error', tone: 'err' },
  not_set_up: { label: 'Not set up', tone: 'off' },
};

/** The only wording for a connection state (SPEC §6.7). "Connected" is never a label. */
export function connectionStatus(state: ConnectionState): { label: string; tone: ConnectionTone } {
  return WORDS[state] ?? WORDS.not_set_up;
}

/** The library badge tone for a state tone (off is the outline neutral badge). */
export function badgeTone(tone: ConnectionTone): 'ok' | 'warn' | 'err' | 'neutral' {
  return tone === 'off' ? 'neutral' : tone;
}

export function isState(v: unknown): v is ConnectionState {
  return typeof v === 'string' && (CONNECTION_STATES as readonly string[]).includes(v);
}

const SLUGS = new Set<string>(CONNECTION_SLUGS);

/** A slug or alias to its catalogue slug; null when unknown (aliases resolve first, §3.3). */
export function resolveSlug(s: string | null | undefined): ConnectionSlug | null {
  if (!s) return null;
  const k = s.trim().toLowerCase();
  if (k in CONNECTION_ALIASES) return CONNECTION_ALIASES[k as ConnectionAlias];
  return SLUGS.has(k) ? (k as ConnectionSlug) : null;
}

export function catalogueEntry(slug: ConnectionSlug): CatalogueEntry {
  return CATALOGUE.find((e) => e.slug === slug)!;
}

/** A return path is kept only when it starts with "/" and not "//" (§3.3). */
export function safeReturn(p: unknown): string | undefined {
  if (typeof p !== 'string' || !p.startsWith('/') || p.startsWith('//') || /[\\\r\n#]/.test(p) || p.length > 512) return undefined;
  return p;
}

export const CONNECTIONS_PATH = '/connections' as const;

/**
 * The Set up href every module uses (§5.6): /connections?return=<path>#<slug>
 * after alias resolution. An unknown slug gives /connections (and warns in dev).
 */
export function setupHrefFor(slug: string, opts: { returnTo?: string } = {}): string {
  const s = resolveSlug(slug);
  if (!s) {
    if (import.meta.env?.DEV) console.warn(`setupHrefFor: unknown connection slug "${slug}"`);
    return CONNECTIONS_PATH;
  }
  const back = safeReturn(opts.returnTo);
  return `${CONNECTIONS_PATH}${back ? `?return=${encodeURIComponent(back)}` : ''}#${s}`;
}

// ---- the board ----

export type BoardEntry = {
  slug: string;
  name: string;
  tagline: string;
  category: string;
  kind: 'oauth' | 'service' | 'catalogue';
  popular: boolean;
  state: ConnectionState;
  fake: boolean;
  detail: string;
};

export type BoardSections<E extends BoardEntry> = {
  core: E[];
  yours: E[];
  popular: E[];
  byCategory: { category: string; items: E[] }[];
};

/**
 * The board's sections (§3.1). Each entry appears once, so its card's
 * anchor (id=<slug>) is unique: Core first; then every other entry with a
 * credential; then popular ones not set up; the rest by category, skipping
 * empty categories.
 */
export function boardSections<E extends BoardEntry>(items: E[]): BoardSections<E> {
  const out: BoardSections<E> = { core: [], yours: [], popular: [], byCategory: [] };
  const rest: E[] = [];
  for (const e of items) {
    if (e.category === 'Core') out.core.push(e);
    else if (e.state !== 'not_set_up') out.yours.push(e);
    else if (e.popular && e.kind !== 'catalogue') out.popular.push(e);
    else rest.push(e);
  }
  for (const c of CONNECTION_CATEGORIES) {
    const its = rest.filter((e) => e.category === c);
    if (its.length) out.byCategory.push({ category: c, items: its });
  }
  return out;
}

/** The card's one action by kind and state; null for catalogue-only entries. */
export function cardAction(e: Pick<BoardEntry, 'kind' | 'state'>): 'Set up' | 'Test' | 'Connect' | 'Reconnect' | null {
  if (e.kind === 'catalogue') return null;
  if (e.kind === 'oauth') return e.state === 'not_set_up' ? 'Connect' : 'Reconnect';
  return e.state === 'not_set_up' ? 'Set up' : 'Test';
}

/**
 * "12 live · 3 key saved · 1 error · 53 not set up" from the summary. A state
 * no service is in is left out ("12 live · 53 not set up"); live always shows.
 */
export function summaryLine(s: { live: number; key_saved: number; error: number; not_set_up: number }): string {
  const parts = [`${s.live} live`];
  if (s.key_saved) parts.push(`${s.key_saved} key saved`);
  if (s.error) parts.push(`${s.error} error`);
  if (s.not_set_up) parts.push(`${s.not_set_up} not set up`);
  return parts.join(' · ');
}

/** The two-letter lettermark (no logo pack, §10). */
export function lettermark(name: string): string {
  const words = name.replace(/[^A-Za-z0-9 ]/g, ' ').trim().split(/\s+/).filter(Boolean);
  if (words.length >= 2) return (words[0]![0]! + words[1]![0]!).toUpperCase();
  return (words[0] ?? '?').slice(0, 2).toUpperCase();
}

/** "Saved, ends a1b2", "Saved" or "Not saved" (§3.2). */
export function fieldPlaceholder(f: { set: boolean; last4: string | null }): string {
  if (!f.set) return 'Not saved';
  return f.last4 ? `Saved, ends ${f.last4}` : 'Saved';
}

/** The source line of the sheet header. */
export function sourceLine(source: string | null | undefined, accountHint?: string | null): string | null {
  switch (source) {
    case 'workspace':
      return 'Workspace key';
    case 'install':
      return 'Set by the install';
    case 'user':
      return accountHint ? `Signed in as ${accountHint}` : 'Signed in';
    default:
      return null;
  }
}

/** "Checked 2 min ago in 184 ms" from a last check. */
export function lastCheckLine(at: string, latencyMs: number | null, now = Date.now()): string {
  const mins = Math.floor((now - new Date(at).getTime()) / 60_000);
  const when = mins < 1 ? 'just now' : mins === 1 ? '1 min ago' : mins < 60 ? `${mins} min ago` : `at ${new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
  return `Checked ${when}${latencyMs !== null ? ` in ${latencyMs} ms` : ''}`;
}
