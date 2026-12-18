/**
 * What TERMINAL's sidebar remembers between launches: the workspace on show,
 * the projects folded shut and the sidebar's width. Whether the sidebar
 * shows at all is the app's to remember (shell/nav.ts): the main sidebar
 * folds it too.
 *
 * It lives in localStorage under one key. Storage is a convenience and never
 * a requirement: asking for it, reading and writing are each wrapped, and
 * what is read back is checked field by field, so a missing, blocked, full
 * or garbled store only means the defaults. Changes are always kept in
 * memory, so the tab behaves the same for as long as the app runs.
 */
import { WORKSPACE_ID_RE } from '../../shared/ids';

export type SidebarPrefs = {
  /** The workspace on show when the app was last used. */
  selected: string | null;
  /** The sections and projects folded shut, by id. */
  collapsed: string[];
  /** The sidebar's width as a share of the window, in percent; null for the default. */
  width: number | null;
};

export const SIDEBAR_PREFS_KEY = 'founderos.terminal.sidebar.v1';

/** The sidebar's width in percent of the window: what the panel allows, and where it starts. */
export const SIDEBAR_WIDTH = { min: 12, max: 32, initial: 18 } as const;

export const DEFAULT_SIDEBAR_PREFS: SidebarPrefs = Object.freeze({
  selected: null,
  collapsed: Object.freeze([]) as unknown as string[],
  width: null,
});

const MAX_COLLAPSED = 500;
const MAX_ID = 200;

function clean(input: Partial<Record<keyof SidebarPrefs, unknown>>): SidebarPrefs {
  const selected = typeof input.selected === 'string' && WORKSPACE_ID_RE.test(input.selected) ? input.selected : null;
  const collapsed = Array.isArray(input.collapsed)
    ? [...new Set(input.collapsed.filter((id): id is string => typeof id === 'string' && id.length > 0 && id.length <= MAX_ID))].slice(0, MAX_COLLAPSED)
    : [];
  const width =
    typeof input.width === 'number' && Number.isFinite(input.width)
      ? Math.min(SIDEBAR_WIDTH.max, Math.max(SIDEBAR_WIDTH.min, input.width))
      : null;
  return { selected, collapsed, width };
}

/** What a stored string says, each field checked on its own. Anything unreadable is the defaults. */
export function parseSidebarPrefs(raw: string | null | undefined): SidebarPrefs {
  if (!raw) return clean({});
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== 'object' || Array.isArray(value)) return clean({});
    return clean(value as Record<string, unknown>);
  } catch {
    return clean({});
  }
}

/** `list` with `id` added when it is not there, removed when it is. */
export function toggled(list: readonly string[], id: string): string[] {
  return list.includes(id) ? list.filter((x) => x !== id) : [...list, id];
}

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

const same = (a: SidebarPrefs, b: SidebarPrefs): boolean =>
  a.selected === b.selected &&
  a.width === b.width &&
  a.collapsed.length === b.collapsed.length &&
  a.collapsed.every((id, i) => id === b.collapsed[i]);

export type SidebarPrefsStore = {
  get(): SidebarPrefs;
  /** Merge a change in, save it, and hand back the record as it now is. Never throws. */
  set(change: Partial<SidebarPrefs>): SidebarPrefs;
};

/**
 * `storage` is asked for each time it is needed, inside a try: reading
 * `window.localStorage` can itself throw.
 */
export function createSidebarPrefs(storage: () => StorageLike | null | undefined): SidebarPrefsStore {
  const open = (): StorageLike | null => {
    try {
      return storage() ?? null;
    } catch {
      return null;
    }
  };

  let current: SidebarPrefs | null = null;
  const get = (): SidebarPrefs => {
    if (current) return current;
    let raw: string | null = null;
    try {
      raw = open()?.getItem(SIDEBAR_PREFS_KEY) ?? null;
    } catch {
      raw = null;
    }
    current = parseSidebarPrefs(raw);
    return current;
  };

  return {
    get,
    set(change) {
      const before = get();
      const next = clean({ ...before, ...change });
      if (same(before, next)) return before;
      current = next;
      try {
        open()?.setItem(SIDEBAR_PREFS_KEY, JSON.stringify(next));
      } catch {
        // Only the remembering is lost; the change holds for this run.
      }
      return next;
    },
  };
}

let shared: SidebarPrefsStore | null = null;

/** The app's one record, in this window's localStorage. Made on first ask, so loading this file needs no window. */
export function sharedSidebarPrefs(): SidebarPrefsStore {
  shared ??= createSidebarPrefs(() => window.localStorage);
  return shared;
}
