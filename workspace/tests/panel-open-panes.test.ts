import { createWorkspaceStore } from '@superset/panes';
import { describe, expect, test } from 'vitest';
import type { PaneStore } from '../src/renderer/terminal/commands';
import { diffPane, filePane, isDiffPane, isFilePane, paneTitle, terminalPane, type PaneData } from '../src/renderer/terminal/pane-data';
import { isPreviewTab, openDiffPane, openFilePane, pinTab } from '../src/renderer/terminal/panel/open-panes';

const ROOT = '/work/project';

/** A workspace as TERMINAL starts it: one tab with one shell. */
function newStore(): PaneStore {
  const store = createWorkspaceStore<PaneData>();
  store.getState().addTab({ panes: [terminalPane('shell', 'repo')], focus: false, reuse: false });
  return store;
}

const allPanes = (s: PaneStore) => s.getState().tabs.flatMap((t) => Object.values(t.panes));
const kinds = (s: PaneStore) => allPanes(s).map((p) => p.kind);
const pane = (s: PaneStore, id: string) => s.getState().getPane(id)!.pane;
const activePaneId = (s: PaneStore) => s.getState().getActivePane()?.pane.id ?? null;

const diff = (path: string, over: Partial<{ oldPath: string | null; scope: 'all' | 'uncommitted' }> = {}) => ({
  root: ROOT,
  path,
  oldPath: over.oldPath ?? null,
  scope: over.scope ?? ('all' as const),
});

describe('pane data for the two view kinds', () => {
  test('a diff pane remembers its root, file and scope and starts as a preview', () => {
    expect(diffPane(diff('src/a.ts'))).toEqual({ kind: 'diff', pinned: false, data: { kind: 'diff', root: ROOT, path: 'src/a.ts', oldPath: null, scope: 'all' } });
    expect(diffPane(diff('src/a.ts'), true).pinned).toBe(true);
  });

  test('a file pane remembers its root and file', () => {
    expect(filePane({ root: ROOT, path: 'docs/guide.md' })).toEqual({ kind: 'file', pinned: false, data: { kind: 'file', root: ROOT, path: 'docs/guide.md' } });
  });

  test('titles: the file name', () => {
    expect(paneTitle({ kind: 'diff', data: diffPane(diff('src/a.ts')).data })).toBe('a.ts');
    expect(paneTitle({ kind: 'file', data: filePane({ root: ROOT, path: 'docs/guide.md' }).data })).toBe('guide.md');
  });

  test('the kind guards', () => {
    const d = diffPane(diff('a.ts'));
    const f = filePane({ root: ROOT, path: 'a.ts' });
    expect(isDiffPane(d)).toBe(true);
    expect(isDiffPane(f)).toBe(false);
    expect(isFilePane(f)).toBe(true);
    expect(isFilePane(terminalPane('shell', 'home'))).toBe(false);
  });
});

describe('openDiffPane: a changed file opens beside the terminal, as a preview that the next file reuses', () => {
  test('the first diff splits the tab on show and leaves the terminal alone', () => {
    const store = newStore();
    const id = openDiffPane(store, diff('src/a.ts'));
    expect(store.getState().tabs).toHaveLength(1);
    expect(kinds(store)).toEqual(['terminal', 'diff']);
    expect(pane(store, id).data).toEqual({ kind: 'diff', root: ROOT, path: 'src/a.ts', oldPath: null, scope: 'all' });
    expect(pane(store, id).pinned).toBeFalsy();
  });

  test('the next file takes over the same preview pane', () => {
    const store = newStore();
    const first = openDiffPane(store, diff('src/a.ts'));
    const second = openDiffPane(store, diff('src/b.ts'));
    expect(second).toBe(first);
    expect(kinds(store)).toEqual(['terminal', 'diff']);
    expect(pane(store, first).data).toMatchObject({ path: 'src/b.ts' });
    expect(activePaneId(store)).toBe(first);
  });

  test('a pinned diff is kept: the next file opens another pane', () => {
    const store = newStore();
    const first = openDiffPane(store, diff('src/a.ts'), { pin: true });
    expect(pane(store, first).pinned).toBe(true);
    const second = openDiffPane(store, diff('src/b.ts'));
    expect(second).not.toBe(first);
    expect(kinds(store)).toEqual(['terminal', 'diff', 'diff']);
    expect(pane(store, first).data).toMatchObject({ path: 'src/a.ts' });
  });

  test('a file that is already open is shown again, not opened twice', () => {
    const store = newStore();
    const first = openDiffPane(store, diff('src/a.ts'), { pin: true });
    openDiffPane(store, diff('src/b.ts'));
    const again = openDiffPane(store, diff('src/a.ts'));
    expect(again).toBe(first);
    expect(kinds(store)).toEqual(['terminal', 'diff', 'diff']);
    expect(activePaneId(store)).toBe(first);
  });

  test('the same file in the other scope is a different diff', () => {
    const store = newStore();
    const first = openDiffPane(store, diff('src/a.ts'), { pin: true });
    const other = openDiffPane(store, diff('src/a.ts', { scope: 'uncommitted' }));
    expect(other).not.toBe(first);
  });

  test('opening with pin pins the preview it reuses', () => {
    const store = newStore();
    const first = openDiffPane(store, diff('src/a.ts'));
    const same = openDiffPane(store, diff('src/a.ts'), { pin: true });
    expect(same).toBe(first);
    expect(pane(store, first).pinned).toBe(true);
  });

  test('a preview in a tab that is not on show is reused and its tab comes forward', () => {
    const store = newStore();
    const first = openDiffPane(store, diff('src/a.ts'));
    const diffTab = store.getState().getPane(first)!.tabId;
    store.getState().addTab({ panes: [terminalPane('shell', 'repo')], focus: false, reuse: false });
    expect(store.getState().activeTabId).not.toBe(diffTab);

    const second = openDiffPane(store, diff('src/b.ts'));
    expect(second).toBe(first);
    expect(store.getState().activeTabId).toBe(diffTab);
  });

  test('with no tab at all, the diff gets a tab of its own', () => {
    const store = createWorkspaceStore<PaneData>();
    const id = openDiffPane(store, diff('src/a.ts'));
    expect(store.getState().tabs).toHaveLength(1);
    expect(pane(store, id).kind).toBe('diff');
  });
});

describe('openFilePane: a file from the tree opens in a preview tab', () => {
  test('the first file opens in a new tab, which comes forward', () => {
    const store = newStore();
    const id = openFilePane(store, { root: ROOT, path: 'docs/guide.md' });
    expect(store.getState().tabs).toHaveLength(2);
    const { tabId } = store.getState().getPane(id)!;
    expect(store.getState().activeTabId).toBe(tabId);
    expect(pane(store, id)).toMatchObject({ kind: 'file', data: { kind: 'file', root: ROOT, path: 'docs/guide.md' } });
    expect(isPreviewTab(store.getState().getTab(tabId)!)).toBe(true);
  });

  test('the next file reuses the preview', () => {
    const store = newStore();
    const first = openFilePane(store, { root: ROOT, path: 'docs/guide.md' });
    const second = openFilePane(store, { root: ROOT, path: 'docs/other.md' });
    expect(second).toBe(first);
    expect(store.getState().tabs).toHaveLength(2);
    expect(pane(store, first).data).toMatchObject({ path: 'docs/other.md' });
  });

  test('a pinned file keeps its tab; the next file gets a new one', () => {
    const store = newStore();
    const first = openFilePane(store, { root: ROOT, path: 'docs/guide.md' }, { pin: true });
    const second = openFilePane(store, { root: ROOT, path: 'docs/other.md' });
    expect(second).not.toBe(first);
    expect(store.getState().tabs).toHaveLength(3);
  });

  test('a file that is already open comes forward', () => {
    const store = newStore();
    const first = openFilePane(store, { root: ROOT, path: 'docs/guide.md' }, { pin: true });
    openFilePane(store, { root: ROOT, path: 'docs/other.md' });
    const again = openFilePane(store, { root: ROOT, path: 'docs/guide.md' });
    expect(again).toBe(first);
    expect(store.getState().tabs).toHaveLength(3);
    expect(activePaneId(store)).toBe(first);
  });

  test('a diff preview is not a file preview: each kind reuses its own', () => {
    const store = newStore();
    const d = openDiffPane(store, diff('src/a.ts'));
    const f = openFilePane(store, { root: ROOT, path: 'src/a.ts' });
    expect(f).not.toBe(d);
    expect(pane(store, d).kind).toBe('diff');
    expect(pane(store, f).kind).toBe('file');
  });
});

describe('preview tabs', () => {
  test('a tab is a preview while its only pane is an unpinned file', () => {
    const store = newStore();
    const terminalTab = store.getState().tabs[0]!;
    expect(isPreviewTab(terminalTab)).toBe(false);

    const id = openFilePane(store, { root: ROOT, path: 'docs/guide.md' });
    const tabId = store.getState().getPane(id)!.tabId;
    expect(isPreviewTab(store.getState().getTab(tabId)!)).toBe(true);

    pinTab(store, store.getState().getTab(tabId)!);
    expect(pane(store, id).pinned).toBe(true);
    expect(isPreviewTab(store.getState().getTab(tabId)!)).toBe(false);
  });

  test('pinning a tab leaves its terminals as they are', () => {
    const store = newStore();
    const tab = store.getState().tabs[0]!;
    pinTab(store, tab);
    expect(Object.values(store.getState().tabs[0]!.panes)[0]!.pinned).toBeFalsy();
  });
});
