import type { Query, QueryClient, QueryKey } from '@tanstack/react-query';
import { persistQueryClientRestore, persistQueryClientSubscribe, type PersistedClient, type Persister } from '@tanstack/react-query-persist-client';
import { getWorkspaceId } from '@/api/workspace';
import { isPhoneNow } from '@/app/frame/phone/use-phone';
import { kvStore, type KvStore } from './idb';

/**
 * Offline reads (W14-20, spec/v2/workstreams/W14-mobile.md §4.4).
 *
 * - What persists: only queries marked `meta: {persist: true}`, plus the
 *   phone's reads that other modules own, listed in PERSISTED (their keys are
 *   theirs; marking them here keeps their files unchanged). The session and
 *   the workspace list persist so an offline reload knows who and where.
 * - Keyed by user and workspace (`<user>:<workspace>`), so another
 *   workspace's data is never shown: a restore only reads its own key.
 * - Max age 24 hours; the buster is the build id.
 * - Cleared on sign-out (every key) and on a workspace switch (the old key).
 * - No secret or key is in query data: the session carries the user and the
 *   session's id and expiry, never its token.
 */

export const PERSIST_DB = 'fos-query-cache';
export const PERSIST_MAX_AGE = 24 * 60 * 60 * 1000;
export const BUILD_ID: string = import.meta.env.VITE_FOS_BUILD_ID || 'dev';
/** localStorage: the key the last signed-in page persisted under, so a cold start can restore before the session answers. */
export const LAST_KEY = 'fos-persist-key';

export type PersistRule = {
  /** The query key's leading parts. */
  prefix: readonly unknown[];
  /** A further test on the whole key (e.g. a thread's messages: ['threads', <id>, 'messages']). */
  match?: (key: QueryKey) => boolean;
  /** Keep only the N most recently updated queries under this prefix. */
  limit?: number;
  /** Shrink the stored data (e.g. the last 50 messages). */
  trim?: (data: unknown) => unknown;
};

/** The phone's reads that other modules own (W14 §4.4, "What persists"). */
export const PERSISTED: PersistRule[] = [
  { prefix: ['session'] },
  { prefix: ['workspaces'] },
  { prefix: ['notifications'] },
  // Chats (W05): the list, and the last 50 messages of the 10 most recent threads.
  { prefix: ['threads', 'list'] },
  { prefix: ['threads'], match: (k) => k[2] === 'messages', limit: 10, trim: (d) => (Array.isArray(d) ? d.slice(-50) : d) },
  // Studio (W09): the To review list (the queue's review[]) and the calendar's months (two weeks show).
  { prefix: ['studio', 'queue'] },
  { prefix: ['studio', 'calendar'], limit: 2 },
  // Compute (M06): the summary and the machine list.
  { prefix: ['compute', 'summary'] },
  { prefix: ['compute', 'computers'], match: (k) => typeof k[2] === 'object' },
];

/** Add rules (each phone screen registers the module reads it shows). */
export function persistRules(...rules: PersistRule[]): void {
  for (const r of rules) if (!PERSISTED.some((p) => sameKey(p.prefix, r.prefix) && p.match === r.match)) PERSISTED.push(r);
}

function sameKey(a: readonly unknown[], b: readonly unknown[]) {
  return a.length === b.length && a.every((v, i) => JSON.stringify(v) === JSON.stringify(b[i]));
}

function startsWith(key: QueryKey, prefix: readonly unknown[]) {
  return prefix.every((v, i) => JSON.stringify(key[i]) === JSON.stringify(v));
}

export function ruleFor(key: QueryKey): PersistRule | null {
  let best: PersistRule | null = null;
  for (const r of PERSISTED) if (startsWith(key, r.prefix) && (!r.match || r.match(key)) && (!best || r.prefix.length > best.prefix.length)) best = r;
  return best;
}

/** Whether a query is stored: marked, or under a listed prefix, and successful. */
export function shouldPersist(q: Pick<Query, 'queryKey' | 'meta' | 'state'>): boolean {
  if (q.state.status !== 'success') return false;
  return q.meta?.persist === true || ruleFor(q.queryKey) !== null;
}

export function persistKey(userId: string, workspaceId: string): string {
  return `${userId}:${workspaceId}`;
}

/** Apply each rule's limit and trim to a dehydrated client before it's stored. */
export function shape(client: PersistedClient): PersistedClient {
  const groups = new Map<PersistRule, PersistedClient['clientState']['queries']>();
  const keep: PersistedClient['clientState']['queries'] = [];
  for (const q of client.clientState.queries) {
    const rule = ruleFor(q.queryKey);
    if (rule?.limit) {
      const g = groups.get(rule) ?? [];
      g.push(q);
      groups.set(rule, g);
    } else keep.push(rule?.trim ? { ...q, state: { ...q.state, data: rule.trim(q.state.data) } } : q);
  }
  for (const [rule, qs] of groups) {
    const newest = [...qs].sort((a, b) => b.state.dataUpdatedAt - a.state.dataUpdatedAt).slice(0, rule.limit);
    for (const q of newest) keep.push(rule.trim ? { ...q, state: { ...q.state, data: rule.trim(q.state.data) } } : q);
  }
  return { ...client, clientState: { mutations: [], queries: keep } };
}

/** A persister for one key of the store, writing at most once a second. */
export function storePersister(store: KvStore<PersistedClient>, key: string, throttleMs = 1000): Persister & { flush(): Promise<void>; cancel(): void } {
  let pending: PersistedClient | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const write = async () => {
    timer = null;
    const c = pending;
    pending = null;
    if (c) await store.set(key, shape(c));
  };
  return {
    persistClient(c) {
      pending = c;
      if (throttleMs <= 0) return write();
      timer ??= setTimeout(() => void write(), throttleMs);
    },
    restoreClient: () => store.get(key),
    removeClient: () => store.delete(key),
    async flush() {
      if (timer) clearTimeout(timer);
      await write();
    },
    cancel() {
      if (timer) clearTimeout(timer);
      timer = null;
      pending = null;
    },
  };
}

let store: KvStore<PersistedClient> | null = null;
function defaultStore() {
  store ??= kvStore<PersistedClient>(PERSIST_DB);
  return store;
}

function readLastKey(): string | null {
  try {
    return localStorage.getItem(LAST_KEY);
  } catch {
    return null;
  }
}
function writeLastKey(k: string | null) {
  try {
    if (k) localStorage.setItem(LAST_KEY, k);
    else localStorage.removeItem(LAST_KEY);
  } catch {
    /* storage unavailable */
  }
}

/**
 * Offline reads are the phone's: they run only while the phone shell applies
 * (under 600 px, never in Electron), so a desktop's first paint never waits
 * on IndexedDB.
 */
export function persistenceAllowed(): boolean {
  return isPhoneNow();
}

/**
 * Cold start: restore the last key's cache before the first route runs, so an
 * offline reload has the session and the screens' last data. Online, the
 * session check runs as usual and the frame re-keys (or clears) from there.
 */
export async function restoreAtBoot(qc: QueryClient, s: KvStore<PersistedClient> = defaultStore()): Promise<string | null> {
  if (!persistenceAllowed()) return null;
  const key = readLastKey();
  // Only the workspace this page will open: another workspace's data is never shown.
  const ws = getWorkspaceId();
  if (!key || !ws || !key.endsWith(`:${ws}`)) return null;
  try {
    await persistQueryClientRestore({ queryClient: qc, persister: storePersister(s, key, 0), maxAge: PERSIST_MAX_AGE, buster: BUILD_ID });
  } catch {
    return null;
  }
  return key;
}

/** Keep `key`'s store in step with the cache while the signed-in frame shows that user and workspace. */
export function startPersistence(qc: QueryClient, key: string, s: KvStore<PersistedClient> = defaultStore()): () => void {
  if (!persistenceAllowed()) return () => undefined;
  const prev = readLastKey();
  // A switch to another workspace or user: the old key's data goes.
  if (prev && prev !== key) void s.delete(prev).catch(() => undefined);
  writeLastKey(key);
  const persister = storePersister(s, key);
  const stop = persistQueryClientSubscribe({
    queryClient: qc,
    persister,
    buster: BUILD_ID,
    dehydrateOptions: { shouldDehydrateQuery: shouldPersist, shouldDehydrateMutation: () => false },
  });
  // Stopping drops an unwritten change rather than writing after a sign-out cleared the store.
  return () => {
    stop();
    persister.cancel();
  };
}

/** Sign-out (or the session ending): every user's and workspace's cache goes. */
export async function clearPersisted(s: KvStore<PersistedClient> = defaultStore()): Promise<void> {
  writeLastKey(null);
  try {
    await s.clear();
  } catch {
    /* nothing stored */
  }
}
