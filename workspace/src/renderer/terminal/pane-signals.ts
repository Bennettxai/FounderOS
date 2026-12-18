/**
 * What a running pane reports about itself, kept outside the pane store: the
 * title its program set, and whether its process has ended. The tab bar reads
 * these through Paradev's `titleSource` (a subscribe/getSnapshot pair), so a
 * title change redraws one tab and never touches the store.
 */
import type { PaneTitleSource } from '@superset/panes';

export type PaneSignal = { title: string | undefined; ended: boolean };

const NOTHING: PaneSignal = Object.freeze({ title: undefined, ended: false });

export type PaneSignals = {
  get(paneId: string): PaneSignal;
  setTitle(paneId: string, title: string): void;
  setEnded(paneId: string, ended: boolean): void;
  /** Forget a pane that is gone. */
  clear(paneId: string): void;
  subscribe(paneId: string, callback: () => void): () => void;
  /** Hear about every pane (for something that draws several, like a tab). */
  subscribeAll(callback: () => void): () => void;
  titleSource(paneId: string): PaneTitleSource;
  /** True when there is at least one pane and each has ended. */
  allEnded(paneIds: readonly string[]): boolean;
};

export function createPaneSignals(): PaneSignals {
  const values = new Map<string, PaneSignal>();
  const listeners = new Map<string, Set<() => void>>();
  const everyone = new Set<() => void>();

  const get = (paneId: string): PaneSignal => values.get(paneId) ?? NOTHING;

  const notify = (paneId: string) => {
    for (const cb of [...(listeners.get(paneId) ?? [])]) cb();
    for (const cb of [...everyone]) cb();
  };

  const put = (paneId: string, next: PaneSignal) => {
    const now = get(paneId);
    if (now.title === next.title && now.ended === next.ended) return;
    values.set(paneId, next);
    notify(paneId);
  };

  const subscribe = (paneId: string, callback: () => void) => {
    let set = listeners.get(paneId);
    if (!set) {
      set = new Set();
      listeners.set(paneId, set);
    }
    set.add(callback);
    return () => {
      const current = listeners.get(paneId);
      current?.delete(callback);
      if (current?.size === 0) listeners.delete(paneId);
    };
  };

  return {
    get,
    setTitle: (paneId, title) => put(paneId, { ...get(paneId), title: title.trim() || undefined }),
    setEnded: (paneId, ended) => put(paneId, { ...get(paneId), ended }),
    clear(paneId) {
      if (!values.delete(paneId)) return;
      notify(paneId);
    },
    subscribe,
    subscribeAll(callback) {
      everyone.add(callback);
      return () => {
        everyone.delete(callback);
      };
    },
    titleSource: (paneId) => ({
      subscribe: (callback) => subscribe(paneId, callback),
      getSnapshot: () => get(paneId).title,
    }),
    allEnded: (paneIds) => paneIds.length > 0 && paneIds.every((id) => get(id).ended),
  };
}
