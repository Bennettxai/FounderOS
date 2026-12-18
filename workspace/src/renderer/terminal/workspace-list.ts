/**
 * The list of workspaces behind TERMINAL's sidebar, kept fresh.
 *
 * It starts as the two built-ins from the app config and is replaced by what
 * `founderos.workspaces.list()` answers (Paradev's workspaces, or the git
 * worktree fallback, with the reason the first did not answer). It is read
 * again when the refresh button is pressed, when the app window gets the
 * focus back, and on its own no more often than every 30 seconds, and only
 * while TERMINAL is on show in the window the person is working in. A read that
 * fails keeps the list it had.
 *
 * `createWorkspaceList` is the store, with the list call and the clock handed
 * in, so it is tested without a window. The hooks at the bottom bind it to
 * `window.founderos` and to React.
 */
import { useEffect, useSyncExternalStore } from 'react';
import type { AppConfig } from '../../shared/channels';
import type { WorkspaceSource, WorkspacesResult } from '../../shared/workspace-data';
import { listWorkspaces, mergeWorkspaces, workspacesFromList, type Workspace } from './workspaces';

export type WorkspaceListState = {
  /** `loading` until the first answer; then `ready`, or `failed` when no list has ever arrived. */
  status: 'loading' | 'ready' | 'failed';
  /** A read is under way. */
  reading: boolean;
  workspaces: Workspace[];
  /** Who answered the last list that arrived; null before any has. */
  source: WorkspaceSource | null;
  /** Why the Paradev CLI did not answer; null when it did. */
  paradevError: string | null;
  /** Why the git fallback did not answer either. */
  worktreeError: string | null;
  /** Why the last read gave no list at all; null when it gave one. */
  error: string | null;
  /** When the last list arrived, epoch milliseconds. */
  readAt: number | null;
};

/** Why a read is asked for: the refresh button, the window getting the focus back, or the clock. */
export type ReadReason = 'manual' | 'focus' | 'timer';

/** On its own, the list is read no more often than this. */
export const AUTO_REREAD_MS = 30_000;
/** A flurry of focus changes reads once. */
export const FOCUS_REREAD_MS = 2_000;

/** Whether a read should start now. Never while one is under way: the caller waits for that one. */
export function shouldRead(reason: ReadReason, at: { reading: boolean; lastStartedAt: number | null; now: number }): boolean {
  if (at.reading) return false;
  if (reason === 'manual' || at.lastStartedAt === null) return true;
  return at.now - at.lastStartedAt >= (reason === 'focus' ? FOCUS_REREAD_MS : AUTO_REREAD_MS);
}

export type WorkspaceList = {
  getState(): WorkspaceListState;
  subscribe(listener: () => void): () => void;
  /** Read the list if the reason allows it now. Resolves once the read under way, if any, has landed. Never rejects. */
  read(reason: ReadReason): Promise<void>;
  /** Says which workspaces have terminals open here: those stay when the list drops them. */
  setKeep(keep: (workspaceId: string) => boolean): void;
};

const message = (err: unknown): string => (err instanceof Error ? err.message : String(err));

export function createWorkspaceList(deps: {
  list(): Promise<WorkspacesResult>;
  /** What is on show until the first answer. */
  initial: Workspace[];
  now?: () => number;
}): WorkspaceList {
  const now = deps.now ?? Date.now;
  const listeners = new Set<() => void>();
  let keep: (workspaceId: string) => boolean = () => false;
  let lastStartedAt: number | null = null;
  let underWay: Promise<void> | null = null;
  let state: WorkspaceListState = {
    status: 'loading',
    reading: false,
    workspaces: deps.initial,
    source: null,
    paradevError: null,
    worktreeError: null,
    error: null,
    readAt: null,
  };

  const set = (next: Partial<WorkspaceListState>) => {
    state = { ...state, ...next };
    for (const listener of [...listeners]) listener();
  };

  async function readNow(): Promise<void> {
    set({ reading: true });
    let result: WorkspacesResult;
    try {
      result = await deps.list();
    } catch (err) {
      result = { ok: false, error: message(err) };
    }
    if (!result.ok) {
      // The list it had, if any, stays; only the failure is new.
      set({ reading: false, error: result.error, status: state.status === 'ready' ? 'ready' : 'failed' });
      return;
    }
    set({
      status: 'ready',
      reading: false,
      workspaces: mergeWorkspaces(state.workspaces, workspacesFromList(result), keep),
      source: result.source,
      paradevError: result.paradevError,
      worktreeError: result.worktreeError,
      error: null,
      readAt: now(),
    });
  }

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    read(reason) {
      if (underWay) return underWay;
      if (!shouldRead(reason, { reading: false, lastStartedAt, now: now() })) return Promise.resolve();
      lastStartedAt = now();
      underWay = readNow().finally(() => {
        underWay = null;
      });
      return underWay;
    },
    setKeep(next) {
      keep = next;
    },
  };
}

let shared: WorkspaceList | null = null;

/** The app's one list, read through the preload API. Made on first ask, so loading this file needs no window. */
export function sharedWorkspaceList(config: Pick<AppConfig, 'home' | 'repoPath'>): WorkspaceList {
  shared ??= createWorkspaceList({ list: () => window.founderos.workspaces.list(), initial: listWorkspaces(config) });
  return shared;
}

/** The workspaces TERMINAL can work in, as they are known right now. */
export function useWorkspaces(config: Pick<AppConfig, 'home' | 'repoPath'>): Workspace[] {
  const list = sharedWorkspaceList(config);
  return useSyncExternalStore(list.subscribe, () => list.getState().workspaces);
}

/** How the list is doing: loading, who answered, what went wrong. */
export function useWorkspaceListState(list: WorkspaceList): WorkspaceListState {
  return useSyncExternalStore(list.subscribe, list.getState);
}

/** How often the clock looks whether a read is due. `shouldRead` decides; this only has to be finer than its limit. */
const TICK_MS = 10_000;

/**
 * Keep the list fresh: read it once at the start; then, while TERMINAL is on
 * show, whenever the app window gets the focus back, and no more often than
 * every 30 seconds for as long as the window has it. Each read runs the
 * Paradev CLI, so nothing is read for a tab or a window nobody is looking at.
 */
export function useWorkspaceRereads(list: Pick<WorkspaceList, 'read'>, onShow: boolean): void {
  useEffect(() => {
    void list.read('manual');
  }, [list]);

  useEffect(() => {
    if (!onShow) return;
    const onFocus = () => void list.read('focus');
    const tick = () => {
      if (document.visibilityState === 'visible' && document.hasFocus()) void list.read('timer');
    };
    window.addEventListener('focus', onFocus);
    tick(); // back on TERMINAL after a while away
    const timer = window.setInterval(tick, TICK_MS);
    return () => {
      window.removeEventListener('focus', onFocus);
      window.clearInterval(timer);
    };
  }, [list, onShow]);
}
