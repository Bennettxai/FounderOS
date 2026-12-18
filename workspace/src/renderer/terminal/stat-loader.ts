/**
 * The diff stats at the end of the sidebar's rows (`+530 −315`): each
 * workspace's added and removed lines against its base branch, from
 * `founderos.git.changes({ root, scope: 'all' })`.
 *
 * A person can have a few dozen workspaces, and each answer is a handful of git
 * commands in a different checkout, so this is gentle on purpose:
 *
 *   - only the rows on show are asked about (`want`), in the order they stand;
 *   - at most three requests run at a time, the rest wait their turn, and a
 *     row that left the screen before its turn is dropped from the queue;
 *   - an answer is kept for five minutes; within that time nothing is asked
 *     again unless `refresh` says so (the workspace on show, when it is
 *     picked and when the list is read again).
 *
 * `createStatLoader` takes the git call and the clock, so it is tested
 * without a window. `sharedStatLoader` binds it to `window.founderos`.
 */
import { useSyncExternalStore } from 'react';
import type { GitChangesResult } from '../../shared/workspace-data';

export type DiffStat = { additions: number; deletions: number; files: number };

export const STAT_CONCURRENCY = 3;
export const STAT_MAX_AGE_MS = 5 * 60_000;

/**
 * What a row shows of an answer. Null means nothing: the folder is not a
 * repository, git failed, or no changed line was counted.
 */
export function statFromChanges(result: GitChangesResult): DiffStat | null {
  if (!result.ok || !result.isRepo) return null;
  const { additions, deletions, files } = result.totals;
  if (additions <= 0 && deletions <= 0) return null;
  return { additions, deletions, files };
}

export type StatLoader = {
  /** The rows on show, by workspace folder: load what is not known or known too long ago. */
  want(roots: readonly string[]): void;
  /** Load this folder again now, ahead of the queue. */
  refresh(root: string): void;
  /** What to draw for a folder; null for nothing (also while its first load is under way). */
  get(root: string): DiffStat | null;
  subscribe(listener: () => void): () => void;
};

const sameStat = (a: DiffStat | null, b: DiffStat | null): boolean =>
  a === b || (!!a && !!b && a.additions === b.additions && a.deletions === b.deletions && a.files === b.files);

export function createStatLoader(deps: {
  load(root: string): Promise<GitChangesResult>;
  concurrency?: number;
  maxAgeMs?: number;
  now?: () => number;
}): StatLoader {
  const concurrency = deps.concurrency ?? STAT_CONCURRENCY;
  const maxAgeMs = deps.maxAgeMs ?? STAT_MAX_AGE_MS;
  const now = deps.now ?? Date.now;

  const known = new Map<string, { stat: DiffStat | null; at: number }>();
  const underWay = new Set<string>();
  /** Folders waiting for a slot, next first. */
  let queue: string[] = [];
  /** Queued by `refresh`: loaded whether or not the row is on show. */
  const asked = new Set<string>();
  const listeners = new Set<() => void>();

  const landed = (root: string, stat: DiffStat | null) => {
    const before = known.get(root)?.stat ?? null;
    const same = sameStat(before, stat);
    known.set(root, { stat: same ? before : stat, at: now() });
    if (!same) for (const listener of [...listeners]) listener();
  };

  const pump = () => {
    while (underWay.size < concurrency) {
      const root = queue.shift();
      if (root === undefined) return;
      asked.delete(root);
      underWay.add(root);
      let loading: Promise<GitChangesResult>;
      try {
        loading = deps.load(root);
      } catch (err) {
        loading = Promise.reject(err);
      }
      void loading
        .then(statFromChanges, () => null)
        .then((stat) => {
          underWay.delete(root);
          landed(root, stat);
          pump();
        });
    }
  };

  const fresh = (root: string): boolean => {
    const entry = known.get(root);
    return !!entry && now() - entry.at < maxAgeMs;
  };

  return {
    want(roots) {
      const wanted = new Set(roots);
      queue = queue.filter((root) => wanted.has(root) || asked.has(root));
      for (const root of roots) {
        if (underWay.has(root) || queue.includes(root) || fresh(root)) continue;
        queue.push(root);
      }
      pump();
    },
    refresh(root) {
      if (underWay.has(root)) return;
      queue = [root, ...queue.filter((r) => r !== root)];
      asked.add(root);
      pump();
    },
    get: (root) => known.get(root)?.stat ?? null,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

let shared: StatLoader | null = null;

/** The app's one loader, asking git through the preload API. Made on first ask, so loading this file needs no window. */
export function sharedStatLoader(): StatLoader {
  shared ??= createStatLoader({ load: (root) => window.founderos.git.changes({ root, scope: 'all' }) });
  return shared;
}

/** The diff stat of one workspace folder, redrawn when it changes. */
export function useDiffStat(loader: StatLoader, root: string): DiffStat | null {
  return useSyncExternalStore(loader.subscribe, () => loader.get(root));
}
