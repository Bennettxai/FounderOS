import { describe, expect, test } from 'vitest';
import {
  APP_NAME_MAX, DEFAULT_APP_PREFS, appName, parseAppPrefs, renameApp, shownSections, toggleApp, type AppPrefs,
} from '../src/shared/app-prefs';
import { ALL_APPS, type AppSection } from '../src/shared/apps';
import { appPrefs, createAppPrefs, followAppShortcuts } from '../src/renderer/apps/app-prefs';

const finances = { label: 'Finances', route: '/finances' };
const sections: AppSection[] = [
  { id: 'operate', label: 'Operate', apps: [{ label: 'Home', route: '/' }, finances] },
  { id: 'variants', label: 'Variants', apps: [{ label: 'Personas', route: '/personas' }] },
];
const prefs = (p: Partial<AppPrefs>): AppPrefs => ({ ...DEFAULT_APP_PREFS, ...p });

test('each embedded document gets only the visible shortcuts, never a typed label', async () => {
  const styles: string[] = [];
  const removed: string[] = [];
  const guest = Object.assign(new EventTarget(), {
    insertCSS: async (css: string) => String(styles.push(css)),
    removeInsertedCSS: async (key: string) => { removed.push(key); },
  });
  const stop = followAppShortcuts(guest as unknown as Electron.WebviewTag);
  try {
    appPrefs.setState({ hidden: ['/'], names: { '/comms': 'Private name' } });
    expect(styles).toEqual([]);
    guest.dispatchEvent(new Event('dom-ready'));
    expect(styles[0]).toContain('--os-operator-shortcuts: /comms /funnel /workflows /social /content /brand-deals /finances /trading /clients;');
    expect(styles[0]).not.toContain('Private');
    appPrefs.setState({ names: {} });
    expect(styles).toHaveLength(1);
    appPrefs.setState({ hidden: ALL_APPS.map(a => a.route).filter(route => !['/agents', '/skills', '/org', '/brain'].includes(route)) });
    await Promise.resolve();
    expect(removed).toEqual(['1']);
    expect(styles[1]).toContain('--os-operator-shortcuts: none;');
    guest.dispatchEvent(new Event('dom-ready'));
    expect(styles[2]).toBe(styles[1]);
  } finally {
    stop();
    appPrefs.setState(DEFAULT_APP_PREFS, true);
  }
  expect(styles).toHaveLength(3);
});

describe('reading saved Apps preferences', () => {
  test('nothing saved, or something unreadable, shows every page under its own name', () => {
    expect(parseAppPrefs(null)).toEqual(DEFAULT_APP_PREFS);
    expect(parseAppPrefs('not json')).toEqual(DEFAULT_APP_PREFS);
    expect(parseAppPrefs('[]')).toEqual(DEFAULT_APP_PREFS);
  });

  test('keeps hidden pages and names for pages that exist, and drops the rest', () => {
    const raw = JSON.stringify({
      hidden: ['/trading', '/gone', '/trading', 7],
      names: { '/finances': '  Money  ', '/gone': 'Old', '/crm': 42, '/usage': '   ' },
    });
    expect(parseAppPrefs(raw)).toEqual({ hidden: ['/trading'], names: { '/finances': 'Money' } });
  });

  test('a saved name equal to the page\'s own label is not kept as a rename', () => {
    expect(parseAppPrefs(JSON.stringify({ names: { '/finances': 'Finances' } })).names).toEqual({});
  });

  test('old preferences for System and retired sidebar pages cannot affect the Operator count or names', () => {
    const retired = ['/agents', '/skills', '/org', '/integrations', '/analytics', '/usage', '/personas', '/brain', '/doctor', '/blueprint'];
    const saved = JSON.stringify({
      hidden: [...retired, '/trading'],
      names: { ...Object.fromEntries(retired.map(route => [route, 'Old name'])), '/finances': 'Money' },
    });
    expect(parseAppPrefs(saved)).toEqual({ hidden: ['/trading'], names: { '/finances': 'Money' } });
  });

  test('hiding every page on a previous version still hides all eligible pages', () => {
    const every = JSON.stringify({ hidden: ALL_APPS.map((a) => a.route) });
    expect(parseAppPrefs(every).hidden).toHaveLength(12);
  });

  test('a supplied page list limits which saved preferences can load', () => {
    const saved = JSON.stringify({ hidden: ['/trading', '/finances'], names: { '/comms': 'Inbox' } });
    expect(parseAppPrefs(saved, [finances])).toEqual({ hidden: ['/finances'], names: {} });
  });
});

describe('hiding and showing a page', () => {
  test('toggling hides a shown page and shows a hidden one', () => {
    const hidden = toggleApp(DEFAULT_APP_PREFS, '/finances');
    expect(hidden.hidden).toEqual(['/finances']);
    expect(toggleApp(hidden, '/finances').hidden).toEqual([]);
  });

  test('a hidden page leaves the list, and a group with nothing left goes too', () => {
    const shown = shownSections(sections, prefs({ hidden: ['/finances', '/personas'] }));
    expect(shown).toEqual([{ id: 'operate', label: 'Operate', apps: [{ label: 'Home', route: '/' }] }]);
  });

  test('with nothing hidden, the list is the full list in its order', () => {
    expect(shownSections(sections, DEFAULT_APP_PREFS)).toEqual(sections);
  });
});

describe('renaming a page', () => {
  test('a new name shows in the list in place of the label; the route stays', () => {
    const renamed = renameApp(DEFAULT_APP_PREFS, finances, 'Money');
    expect(appName(finances, renamed)).toBe('Money');
    expect(shownSections(sections, renamed)[0]?.apps[1]).toEqual({ label: 'Money', route: '/finances' });
  });

  test('spaces are tidied, and a name is cut to its maximum length', () => {
    expect(renameApp(DEFAULT_APP_PREFS, finances, '  My   money ').names['/finances']).toBe('My money');
    expect(renameApp(DEFAULT_APP_PREFS, finances, 'x'.repeat(80)).names['/finances']).toHaveLength(APP_NAME_MAX);
  });

  test('an empty name, or the page\'s own label, goes back to the label', () => {
    const renamed = renameApp(DEFAULT_APP_PREFS, finances, 'Money');
    expect(renameApp(renamed, finances, '   ').names).toEqual({});
    expect(renameApp(renamed, finances, 'Finances').names).toEqual({});
    expect(appName(finances, DEFAULT_APP_PREFS)).toBe('Finances');
  });
});

describe('the saved Apps preferences', () => {
  const memory = (initial: string | null = null) => {
    let value = initial;
    return {
      getItem: () => value,
      setItem: (_key: string, next: string) => { value = next; },
      get value() { return value; },
    };
  };

  test('a change is saved and read back by the next launch', () => {
    const storage = memory();
    const store = createAppPrefs(storage);
    store.setState(toggleApp(store.getState(), '/trading'));
    store.setState(renameApp(store.getState(), finances, 'Money'));
    expect(createAppPrefs(storage).getState()).toEqual({ hidden: ['/trading'], names: { '/finances': 'Money' } });
  });

  test('a stale saved list is cleaned on launch, even when the person makes no edits', () => {
    const storage = memory(JSON.stringify({ hidden: ['/usage', '/trading'], names: { '/doctor': 'Check', '/finances': 'Budget' } }));
    createAppPrefs(storage);
    expect(JSON.parse(storage.value!)).toEqual({ hidden: ['/trading'], names: { '/finances': 'Budget' } });
  });

  test('unreadable storage is left untouched until the person makes an edit', () => {
    const storage = memory('broken');
    expect(createAppPrefs(storage).getState()).toEqual(DEFAULT_APP_PREFS);
    expect(storage.value).toBe('broken');
  });

  test('a read-only saved list keeps its valid choices if cleanup cannot be written', () => {
    const store = createAppPrefs({
      getItem: () => JSON.stringify({ hidden: ['/usage', '/trading'] }),
      setItem: () => { throw new Error('read-only'); },
    });
    expect(store.getState()).toEqual({ hidden: ['/trading'], names: {} });
  });

  test('works without storage, and a storage that throws changes nothing on screen', () => {
    expect(createAppPrefs(null).getState()).toEqual(DEFAULT_APP_PREFS);
    const broken = { getItem: () => { throw new Error('no'); }, setItem: () => { throw new Error('no'); } };
    const store = createAppPrefs(broken);
    store.setState(toggleApp(store.getState(), '/trading'));
    expect(store.getState().hidden).toEqual(['/trading']);
  });
});
