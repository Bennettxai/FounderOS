/**
 * The person's own choice of what the APPS rail shows: pages they hid, and
 * names they gave pages. Saved on their device only (renderer/apps/app-prefs.ts);
 * FounderOS and its other users never see it. A page is still the same page
 * under any name: its route never changes, so links and cards keep working.
 */
import { OPERATOR_SECTIONS, type AppEntry, type AppSection } from './apps';

export type AppPrefs = {
  /** Routes of the pages the rail leaves out. */
  hidden: readonly string[];
  /** Route to the person's name for that page, only where it differs from the label. */
  names: Readonly<Record<string, string>>;
};

export const DEFAULT_APP_PREFS: AppPrefs = { hidden: [], names: {} };

/** Longest name a page can be given; the rail is 220px wide. */
export const APP_NAME_MAX = 32;

/** A typed name tidied for the rail, or null when it means "use the page's own label". */
function cleanName(name: unknown, label: string): string | null {
  if (typeof name !== 'string') return null;
  const tidy = name.replace(/\s+/g, ' ').trim().slice(0, APP_NAME_MAX).trim();
  return tidy && tidy !== label ? tidy : null;
}

const operatorApps = OPERATOR_SECTIONS.flatMap(s => s.apps);

/** Keep preferences only for pages still offered in Operator. */
export function parseAppPrefs(raw: string | null, apps: readonly AppEntry[] = operatorApps): AppPrefs {
  if (!raw) return DEFAULT_APP_PREFS;
  let saved: unknown;
  try {
    saved = JSON.parse(raw);
  } catch {
    return DEFAULT_APP_PREFS;
  }
  if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return DEFAULT_APP_PREFS;
  const { hidden, names } = saved as { hidden?: unknown; names?: unknown };
  const label = new Map(apps.map((a) => [a.route, a.label]));
  const kept: Record<string, string> = {};
  if (names && typeof names === 'object') {
    for (const [route, name] of Object.entries(names)) {
      const own = label.get(route);
      const clean = own === undefined ? null : cleanName(name, own);
      if (clean) kept[route] = clean;
    }
  }
  return {
    hidden: Array.isArray(hidden) ? [...new Set(hidden.filter((r): r is string => typeof r === 'string' && label.has(r)))] : [],
    names: kept,
  };
}

export function toggleApp(prefs: AppPrefs, route: string): AppPrefs {
  const hidden = prefs.hidden.includes(route) ? prefs.hidden.filter((r) => r !== route) : [...prefs.hidden, route];
  return { ...prefs, hidden };
}

/** Give a page a name; an empty name, or its own label, puts the label back. */
export function renameApp(prefs: AppPrefs, app: AppEntry, name: string): AppPrefs {
  const { [app.route]: _old, ...names } = prefs.names;
  const clean = cleanName(name, app.label);
  return { ...prefs, names: clean ? { ...names, [app.route]: clean } : names };
}

export function appName(app: AppEntry, prefs: AppPrefs): string {
  return prefs.names[app.route] ?? app.label;
}

/** The rail as this person set it up: hidden pages out, their names in, empty groups gone. */
export function shownSections(sections: readonly AppSection[], prefs: AppPrefs): AppSection[] {
  return sections
    .map((section) => ({
      ...section,
      apps: section.apps
        .filter((a) => !prefs.hidden.includes(a.route))
        .map((a) => {
          const name = prefs.names[a.route];
          return name ? { ...a, label: name } : a;
        }),
    }))
    .filter((section) => section.apps.length > 0);
}
