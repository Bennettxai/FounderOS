import { useSyncExternalStore } from 'react';

/**
 * Global search's module actions and recent items (M07 §3.6, SPEC R8).
 *
 * Modules register their actions once at import:
 *   registerCommand({ id: 'agents.add', label: 'Add agent', keywords: ['new agent'], run: (go) => go('/agents?add=1') })
 * The palette (Cmd K) lists them in its Actions group. `run` gets the
 * router's navigate, so an action can route or do anything else.
 *
 * Recent is the last 8 opened items per user, kept in localStorage under
 * `fos-recent:<user id>` (a per-viewer convenience; a missing or blocked
 * storage just means no Recent group).
 */
export type Command = {
  id: string;
  label: string;
  keywords?: string[];
  /** A heading for grouping inside Actions (default the module's name, else none). */
  group?: string;
  run: (navigate: (href: string) => void) => void;
};

const commands = new Map<string, Command>();
let snapshot: Command[] = [];
const listeners = new Set<() => void>();

function emit() {
  snapshot = [...commands.values()];
  listeners.forEach((l) => l());
}

/** Add (or replace, by id) a module action. Returns the unregister function. */
export function registerCommand(c: Command): () => void {
  commands.set(c.id, c);
  emit();
  return () => {
    if (commands.get(c.id) === c) {
      commands.delete(c.id);
      emit();
    }
  };
}

export function listCommands(): Command[] {
  return snapshot;
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

/** The registered actions, live. */
export function useCommands(): Command[] {
  return useSyncExternalStore(subscribe, listCommands, listCommands);
}

// ---- recent ----

export const RECENT_MAX = 8;

/** One opened item: a route (href) or a brain item (uri, opened in the preview sheet). */
export type RecentItem = { id: string; label: string; kind: 'route' | 'action' | 'brain'; href?: string; uri?: string };

/** The recent list with `item` opened now: newest first, no duplicates, at most 8. */
export function pushRecent(list: readonly RecentItem[], item: RecentItem, max = RECENT_MAX): RecentItem[] {
  return [item, ...list.filter((x) => x.id !== item.id)].slice(0, max);
}

export function recentKey(userId: string): string {
  return `fos-recent:${userId}`;
}

function isRecent(x: unknown): x is RecentItem {
  if (!x || typeof x !== 'object') return false;
  const r = x as Record<string, unknown>;
  return typeof r.id === 'string' && typeof r.label === 'string' && (r.kind === 'route' || r.kind === 'action' || r.kind === 'brain');
}

export function readRecent(userId: string | null | undefined, storage: Pick<Storage, 'getItem'> | null = safeStorage()): RecentItem[] {
  if (!userId || !storage) return [];
  try {
    const raw = storage.getItem(recentKey(userId));
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter(isRecent).slice(0, RECENT_MAX) : [];
  } catch {
    return [];
  }
}

export function writeRecent(userId: string | null | undefined, list: readonly RecentItem[], storage: Pick<Storage, 'setItem'> | null = safeStorage()): void {
  if (!userId || !storage) return;
  try {
    storage.setItem(recentKey(userId), JSON.stringify(list.slice(0, RECENT_MAX)));
  } catch {
    /* storage full or blocked: Recent is a convenience */
  }
}

/** Record that the user opened `item`. */
export function rememberRecent(userId: string | null | undefined, item: RecentItem): RecentItem[] {
  const next = pushRecent(readRecent(userId), item);
  writeRecent(userId, next);
  return next;
}

function safeStorage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}
