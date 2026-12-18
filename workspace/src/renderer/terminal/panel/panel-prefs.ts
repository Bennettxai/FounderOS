/**
 * What the right panel remembers between runs: the tab last shown, its width,
 * the scope and layout of the Changes tab, and how diffs are drawn. Kept in
 * localStorage when it works; every read and write is guarded, so a blocked or
 * missing storage only means the choices last for this run.
 */
import { GIT_SCOPES, type GitScope } from '../../../shared/workspace-data';

export const PANEL_TABS = ['changes', 'files'] as const;
export type PanelTab = (typeof PANEL_TABS)[number];

/** `list`: every file with its folder dimmed. `folders`: files under a row per folder. */
export const CHANGES_LAYOUTS = ['list', 'folders'] as const;
export type ChangesLayout = (typeof CHANGES_LAYOUTS)[number];

export const DIFF_STYLES = ['unified', 'split'] as const;
export type DiffStyle = (typeof DIFF_STYLES)[number];

export type PanelPrefs = {
  tab: PanelTab;
  /** Per cent of TERMINAL's width; null until the panel has been resized. */
  width: number | null;
  scope: GitScope;
  layout: ChangesLayout;
  diffStyle: DiffStyle;
};

export const DEFAULT_PANEL_PREFS: PanelPrefs = { tab: 'changes', width: null, scope: 'all', layout: 'list', diffStyle: 'unified' };

/** The panel's limits in TerminalTab's panel group, per cent. */
export const PANEL_MIN_WIDTH = 16;
export const PANEL_MAX_WIDTH = 45;
/** The width it opens at the first time. */
export const PANEL_DEFAULT_WIDTH = 24;

export const PANEL_PREFS_KEY = 'founderos:terminal:right-panel';

export type PrefsStorage = Pick<Storage, 'getItem' | 'setItem'>;

export function clampPanelWidth(width: unknown): number | null {
  if (typeof width !== 'number' || !Number.isFinite(width)) return null;
  return Math.min(PANEL_MAX_WIDTH, Math.max(PANEL_MIN_WIDTH, width));
}

const oneOf = <T extends string>(allowed: readonly T[], value: unknown, fallback: T): T =>
  typeof value === 'string' && (allowed as readonly string[]).includes(value) ? (value as T) : fallback;

export function parsePanelPrefs(raw: string | null): PanelPrefs {
  if (!raw) return DEFAULT_PANEL_PREFS;
  let saved: unknown;
  try {
    saved = JSON.parse(raw);
  } catch {
    return DEFAULT_PANEL_PREFS;
  }
  if (typeof saved !== 'object' || saved === null) return DEFAULT_PANEL_PREFS;
  const s = saved as Record<string, unknown>;
  return {
    tab: oneOf(PANEL_TABS, s.tab, DEFAULT_PANEL_PREFS.tab),
    width: clampPanelWidth(s.width),
    scope: oneOf(GIT_SCOPES, s.scope, DEFAULT_PANEL_PREFS.scope),
    layout: oneOf(CHANGES_LAYOUTS, s.layout, DEFAULT_PANEL_PREFS.layout),
    diffStyle: oneOf(DIFF_STYLES, s.diffStyle, DEFAULT_PANEL_PREFS.diffStyle),
  };
}

export type PanelPrefsStore = {
  /** The same object until a change. */
  get(): PanelPrefs;
  set(change: Partial<PanelPrefs>): void;
  subscribe(listener: () => void): () => void;
};

export function createPanelPrefs(storage: PrefsStorage | null): PanelPrefsStore {
  let prefs = DEFAULT_PANEL_PREFS;
  try {
    prefs = parsePanelPrefs(storage?.getItem(PANEL_PREFS_KEY) ?? null);
  } catch {
    // Storage is there but refuses: the defaults, for this run.
  }
  const listeners = new Set<() => void>();

  return {
    get: () => prefs,
    set(change) {
      const next = { ...prefs, ...change };
      if ((Object.keys(next) as Array<keyof PanelPrefs>).every((key) => next[key] === prefs[key])) return;
      prefs = next;
      try {
        storage?.setItem(PANEL_PREFS_KEY, JSON.stringify(prefs));
      } catch {
        // Not saved; still true for this run.
      }
      for (const listener of [...listeners]) listener();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/** The window's localStorage, or null where there is none or it may not be touched. */
export function browserStorage(): PrefsStorage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}
