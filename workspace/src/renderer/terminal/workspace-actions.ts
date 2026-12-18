/**
 * What a workspace's menus do (the sidebar row's right-click menu and the
 * toolbar's Open button): Reveal in Finder, Open in Paradev, Copy path. Each
 * action ends in an outcome with a sentence, and a failure is never
 * swallowed: it goes to the notice store below, which WorkspaceNotices.tsx
 * draws for a few seconds.
 *
 * The preload calls and the clipboard are handed in, so all of it is tested
 * without a window. Main decides what is allowed: a folder is revealed only
 * if it is one main listed, and "Open in Paradev" sends an id, never a link.
 */
import type { FounderosApi } from '../../shared/channels';
import type { Workspace } from './workspaces';

/** How an action ended. `text` is what to tell the person; null when there is nothing to say. */
export type ActionOutcome = { ok: boolean; text: string | null };

type WorkspacesApi = Pick<FounderosApi['workspaces'], 'reveal' | 'openInParadev'>;

const reason = (err: unknown): string => (err instanceof Error ? err.message : String(err));

async function ask(call: () => Promise<{ ok: true } | { ok: false; error: string }>, failed: string): Promise<ActionOutcome> {
  try {
    const result = await call();
    return result.ok ? { ok: true, text: null } : { ok: false, text: `${failed}: ${result.error}` };
  } catch (err) {
    return { ok: false, text: `${failed}: ${reason(err)}` };
  }
}

/** Show the workspace's folder in Finder. */
export function revealWorkspace(api: WorkspacesApi, workspace: Workspace): Promise<ActionOutcome> {
  return ask(() => api.reveal(workspace.path), `Could not reveal ${workspace.name} in Finder`);
}

/** Only a workspace Paradev listed, and still lists, can be opened there. */
export function canOpenInParadev(workspace: Workspace): boolean {
  return workspace.listedBy === 'paradev' && !workspace.unlisted;
}

/** Open the workspace in Paradev itself. */
export function openWorkspaceInParadev(api: WorkspacesApi, workspace: Workspace): Promise<ActionOutcome> {
  if (!canOpenInParadev(workspace)) return Promise.resolve({ ok: false, text: `${workspace.name} is not a Paradev workspace.` });
  return ask(() => api.openInParadev(workspace.id), `Could not open ${workspace.name} in Paradev`);
}

/** Put the workspace's folder on the clipboard. */
export async function copyWorkspacePath(
  clipboard: Pick<Clipboard, 'writeText'> | null | undefined,
  workspace: Workspace,
): Promise<ActionOutcome> {
  const failed = 'Could not copy the path';
  if (!clipboard) return { ok: false, text: `${failed}: this window has no clipboard.` };
  try {
    await clipboard.writeText(workspace.path);
    return { ok: true, text: 'Path copied' };
  } catch (err) {
    return { ok: false, text: `${failed}: ${reason(err)}` };
  }
}

// ---------------------------------------------------------------- notices

export type Notice = { id: number; tone: 'info' | 'error'; text: string };

/** How long a notice stays before it goes away on its own. */
export const NOTICE_MS = 6000;
const MAX_NOTICES = 3;

export type NoticeStore = {
  get(): Notice[];
  subscribe(listener: () => void): () => void;
  /** Show how an action ended; an outcome with nothing to say shows nothing. */
  show(outcome: ActionOutcome): void;
  dismiss(id: number): void;
};

export function createNoticeStore(deps: { schedule?: (run: () => void, ms: number) => () => void } = {}): NoticeStore {
  const schedule =
    deps.schedule ??
    ((run, ms) => {
      const timer = setTimeout(run, ms);
      return () => clearTimeout(timer);
    });
  const listeners = new Set<() => void>();
  const timers = new Map<number, () => void>();
  let notices: Notice[] = [];
  let nextId = 1;

  const set = (next: Notice[]) => {
    for (const old of notices) {
      if (next.includes(old)) continue;
      timers.get(old.id)?.();
      timers.delete(old.id);
    }
    notices = next;
    for (const listener of [...listeners]) listener();
  };

  const dismiss = (id: number) => {
    if (notices.some((n) => n.id === id)) set(notices.filter((n) => n.id !== id));
  };

  return {
    get: () => notices,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    show(outcome) {
      if (!outcome.text) return;
      const notice: Notice = { id: nextId++, tone: outcome.ok ? 'info' : 'error', text: outcome.text };
      timers.set(
        notice.id,
        schedule(() => dismiss(notice.id), NOTICE_MS),
      );
      set([...notices, notice].slice(-MAX_NOTICES));
    },
    dismiss,
  };
}

let shared: NoticeStore | null = null;

/** TERMINAL's one notice store. */
export function sharedNotices(): NoticeStore {
  shared ??= createNoticeStore();
  return shared;
}
