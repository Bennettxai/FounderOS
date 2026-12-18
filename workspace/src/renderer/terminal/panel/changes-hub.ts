/**
 * The list of git changes of each workspace, and the rules for refreshing it:
 *
 *   - one request at a time per workspace. An ask that arrives while one is in
 *     flight joins it; an ask for something else (another scope, or the
 *     refresh button) waits and runs once, after it;
 *   - an answer that arrives for a workspace that is no longer the one on show
 *     is dropped, and whatever was accepted before stays;
 *   - a request that throws leaves the last list in place and records why.
 *
 * The right panel and the diff panes both read it (`useSyncExternalStore`),
 * so a diff pane can tell when the list says its file changed. No React and
 * no `window` in here: the api and the clock are passed in.
 */
import type { GitChangesResult, GitScope, GitSummaryResult } from '../../../shared/workspace-data';

export type ChangesApi = {
  summary(root: string): Promise<GitSummaryResult>;
  changes(request: { root: string; scope: GitScope }): Promise<GitChangesResult>;
};

export type ChangesEntry = {
  root: string;
  summary: GitSummaryResult | null;
  /** The last accepted list; it carries the scope it was made with. */
  changes: GitChangesResult | null;
  /** Why the last refresh threw; null once one succeeds. */
  error: string | null;
  loading: boolean;
  /** When the last answer was accepted (the hub's clock); null before the first. */
  loadedAt: number | null;
  /** How many refreshes asked for by hand have been accepted. */
  manual: number;
};

export type RefreshOptions = { manual?: boolean };

export type ChangesHub = {
  /** The same object until the entry changes. */
  get(root: string): ChangesEntry | null;
  subscribe(listener: () => void): () => void;
  /** The workspace on show (null: none). Answers for any other are dropped. */
  select(root: string | null): void;
  refresh(root: string, scope: GitScope, options?: RefreshOptions): Promise<void>;
};

type Flight = {
  scope: GitScope;
  manual: boolean;
  done: Promise<void>;
  /** The one ask waiting for this flight to land. */
  next: { scope: GitScope; manual: boolean; done: Promise<void>; start(): void } | null;
};

const message = (err: unknown): string => (err instanceof Error ? err.message : String(err));

export function createChangesHub(api: ChangesApi, opts: { now?: () => number } = {}): ChangesHub {
  const now = opts.now ?? Date.now;
  const entries = new Map<string, ChangesEntry>();
  const flights = new Map<string, Flight>();
  const listeners = new Set<() => void>();
  let selected: string | null = null;

  const emit = () => {
    for (const listener of [...listeners]) listener();
  };

  const patch = (root: string, change: Partial<ChangesEntry>) => {
    const before = entries.get(root) ?? { root, summary: null, changes: null, error: null, loading: false, loadedAt: null, manual: 0 };
    entries.set(root, { ...before, ...change });
    emit();
  };

  const run = async (root: string, scope: GitScope, manual: boolean): Promise<void> => {
    patch(root, { loading: true });
    try {
      const [summary, changes] = await Promise.all([api.summary(root), api.changes({ root, scope })]);
      if (selected !== root) {
        patch(root, { loading: false });
        return;
      }
      const before = entries.get(root);
      patch(root, { summary, changes, error: null, loading: false, loadedAt: now(), manual: (before?.manual ?? 0) + (manual ? 1 : 0) });
    } catch (err) {
      if (selected !== root) {
        patch(root, { loading: false });
        return;
      }
      patch(root, { error: message(err), loading: false });
    }
  };

  const fly = (root: string, scope: GitScope, manual: boolean): Promise<void> => {
    const flight: Flight = { scope, manual, next: null, done: Promise.resolve() };
    flight.done = run(root, scope, manual).finally(() => {
      const next = flight.next;
      if (flights.get(root) === flight) flights.delete(root);
      next?.start();
    });
    flights.set(root, flight);
    return flight.done;
  };

  return {
    get: (root) => entries.get(root) ?? null,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    select(root) {
      selected = root;
    },
    refresh(root, scope, options = {}) {
      const manual = options.manual === true;
      const flight = flights.get(root);
      if (!flight) return fly(root, scope, manual);
      if (flight.scope === scope && !manual) return flight.done;

      // Something else is wanted: one follow-up, holding the latest ask.
      if (flight.next) {
        flight.next.scope = scope;
        flight.next.manual ||= manual;
        return flight.next.done;
      }
      let start!: () => void;
      const done = new Promise<void>((resolve) => {
        start = () => {
          const next = flight.next;
          if (!next) return resolve();
          void fly(root, next.scope, next.manual).then(resolve);
        };
      });
      flight.next = { scope, manual, done, start };
      return done;
    },
  };
}

export type RefreshTimer = { start(): void; stop(): void; running(): boolean };

/** Calls `run` every `everyMs`, skipping every tick on which `canRun()` is false. */
export function createRefreshTimer(opts: { everyMs: number; canRun(): boolean; run(): void }): RefreshTimer {
  let id: ReturnType<typeof setInterval> | null = null;
  return {
    start() {
      if (id !== null) return;
      id = setInterval(() => {
        if (opts.canRun()) opts.run();
      }, opts.everyMs);
    },
    stop() {
      if (id === null) return;
      clearInterval(id);
      id = null;
    },
    running: () => id !== null,
  };
}
