import { transferPaneToNewTab, type Pane } from '@superset/panes';
import { describe, expect, test } from 'vitest';
import { closeActivePane, openPreset, paneOrder, splitActivePane } from '../src/renderer/terminal/commands';
import type { PaneData } from '../src/renderer/terminal/pane-data';
import { createWorkspaceStores, removedPanes } from '../src/renderer/terminal/workspace-stores';
import type { Workspace } from '../src/renderer/terminal/workspaces';

const HOME: Workspace = { id: 'home', name: 'Home', projectName: 'This Mac', cwd: 'home', path: '/Users/b' };
const REPO: Workspace = { id: 'repo', name: 'FounderOS', projectName: 'FounderOS', cwd: 'repo', path: '/Users/b/bos' };

/** Let the stores' deferred "is it really gone?" checks run. */
const settle = () => new Promise<void>((resolve) => queueMicrotask(resolve));

const setup = () => {
  const gone: Array<Pane<PaneData>> = [];
  const stores = createWorkspaceStores({ onPaneGone: (pane) => gone.push(pane) });
  return { stores, gone, goneIds: () => gone.map((p) => p.id) };
};

describe('one pane store per workspace', () => {
  test('a workspace starts with one shell in its own folder', () => {
    const { stores } = setup();
    const repo = stores.storeFor(REPO).getState();
    expect(repo.tabs).toHaveLength(1);
    expect(repo.getActivePane()?.pane).toMatchObject({ kind: 'terminal', data: { kind: 'terminal', preset: 'shell', cwd: 'repo' } });
    expect(stores.storeFor(HOME).getState().getActivePane()?.pane.data).toMatchObject({ kind: 'terminal', cwd: 'home' });
  });

  test("a listed workspace's first shell starts in its folder, and so does what is split off it", () => {
    const { stores } = setup();
    const listed: Workspace = { id: 'ws-1', name: 'feature', projectName: 'Alpha', cwd: { root: '/work/alpha/feature' }, path: '/work/alpha/feature' };
    const store = stores.storeFor(listed);
    expect(store.getState().getActivePane()?.pane.data).toEqual({ kind: 'terminal', preset: 'shell', cwd: { root: '/work/alpha/feature' } });
    splitActivePane(store, 'right', 'home');
    expect(store.getState().getActivePane()?.pane.data).toMatchObject({ kind: 'terminal', cwd: { root: '/work/alpha/feature' } });
    // Home is untouched: its own store, its own folder.
    expect(stores.storeFor(HOME).getState().getActivePane()?.pane.data).toMatchObject({ kind: 'terminal', cwd: 'home' });
  });

  test('asking again hands back the same store, as it was left', () => {
    const { stores } = setup();
    const store = stores.storeFor(HOME);
    openPreset(store, 'shell', 'home');
    expect(stores.storeFor(HOME)).toBe(store);
    expect(stores.storeFor({ ...HOME, name: 'Renamed' })).toBe(store);
    expect(store.getState().tabs).toHaveLength(2);
  });

  test('a workspace left empty stays empty: closing the last tab is not undone', () => {
    const { stores } = setup();
    const store = stores.storeFor(HOME);
    closeActivePane(store);
    expect(stores.storeFor(HOME).getState().tabs).toEqual([]);
  });

  test("workspaces do not share tabs: what happens in one leaves the other's terminals alone", async () => {
    const { stores, goneIds } = setup();
    const home = stores.storeFor(HOME);
    const repo = stores.storeFor(REPO);
    expect(home).not.toBe(repo);
    const repoPane = repo.getState().getActivePane()!.pane.id;

    openPreset(home, 'shell', 'home');
    splitActivePane(home, 'right', 'home');
    closeActivePane(home);
    await settle();

    expect(repo.getState().tabs).toHaveLength(1);
    expect(repo.getState().getPane(repoPane)).not.toBeNull();
    expect(goneIds()).not.toContain(repoPane);
  });

  test('peek finds a store only once its workspace was opened', () => {
    const { stores } = setup();
    expect(stores.peek('home')).toBeNull();
    const store = stores.storeFor(HOME);
    expect(stores.peek('home')).toBe(store);
    expect(stores.all()).toEqual([store]);
  });
});

describe('onPaneGone: when a terminal has to end', () => {
  test('closing a pane ends that pane, and only that one', async () => {
    const { stores, goneIds } = setup();
    const store = stores.storeFor(HOME);
    const a = store.getState().getActivePane()!.pane.id;
    splitActivePane(store, 'right', 'home');
    const b = store.getState().getActivePane()!.pane.id;
    await settle();
    expect(goneIds()).toEqual([]);

    closeActivePane(store);
    await settle();
    expect(goneIds()).toEqual([b]);
    expect(store.getState().getPane(a)).not.toBeNull();
  });

  test('closing a tab ends every pane in it', async () => {
    const { stores, goneIds } = setup();
    const store = stores.storeFor(HOME);
    splitActivePane(store, 'right', 'home');
    splitActivePane(store, 'down', 'home');
    const tab = store.getState().getActiveTab()!;
    const ids = paneOrder(tab.layout);
    openPreset(store, 'shell', 'home');
    const other = store.getState().getActivePane()!.pane.id;

    store.getState().removeTab(tab.id);
    await settle();
    expect(goneIds().sort()).toEqual([...ids].sort());
    expect(goneIds()).not.toContain(other);
  });

  test('a split, a resize, a rename, a tab switch or a reorder ends nothing', async () => {
    const { stores, goneIds } = setup();
    const store = stores.storeFor(HOME);
    const first = store.getState().getActiveTab()!;
    splitActivePane(store, 'right', 'home');
    store.getState().resizeSplit({ tabId: first.id, path: [], splitPercentage: 30 });
    store.getState().equalizeTab({ tabId: first.id });
    store.getState().setTabTitleOverride({ tabId: first.id, titleOverride: 'work' });
    openPreset(store, 'shell', 'home');
    store.getState().setActiveTab(first.id);
    store.getState().reorderTab({ tabId: first.id, toIndex: 1 });
    await settle();
    expect(goneIds()).toEqual([]);
  });

  test('moving a pane to another tab, or to a tab of its own, keeps it running', async () => {
    const { stores, goneIds } = setup();
    const store = stores.storeFor(HOME);
    splitActivePane(store, 'right', 'home');
    const moved = store.getState().getActivePane()!.pane.id;
    store.getState().movePaneToNewTab({ paneId: moved });
    openPreset(store, 'shell', 'home');
    const target = store.getState().getActiveTab()!.id;
    store.getState().movePaneToTab({ paneId: moved, targetTabId: target });
    await settle();
    expect(store.getState().getPane(moved)?.tabId).toBe(target);
    expect(goneIds()).toEqual([]);
  });

  test('a pane handed from one workspace store to another keeps running', async () => {
    const { stores, goneIds } = setup();
    const home = stores.storeFor(HOME);
    const repo = stores.storeFor(REPO);
    const moved = home.getState().getActivePane()!.pane.id;
    transferPaneToNewTab({ source: home, target: repo, paneId: moved });
    await settle();
    expect(home.getState().getPane(moved)).toBeNull();
    expect(repo.getState().getPane(moved)).not.toBeNull();
    expect(goneIds()).toEqual([]);

    // Closed where it now lives, it ends.
    const at = repo.getState().getPane(moved)!;
    repo.getState().closePane({ tabId: at.tabId, paneId: moved });
    await settle();
    expect(goneIds()).toEqual([moved]);
  });

  test('a pane swapped for another ends', async () => {
    const { stores, goneIds } = setup();
    const store = stores.storeFor(HOME);
    const at = store.getState().getActivePane()!;
    store.getState().replacePane({
      tabId: at.tabId,
      paneId: at.pane.id,
      newPane: { kind: 'terminal', data: { kind: 'terminal', preset: 'shell', cwd: 'home' } },
    });
    await settle();
    expect(goneIds()).toEqual([at.pane.id]);
  });

  test('each pane is reported once, with what it was', async () => {
    const { stores, gone } = setup();
    const store = stores.storeFor(REPO);
    const pane = store.getState().getActivePane()!.pane;
    closeActivePane(store);
    await settle();
    await settle();
    expect(gone).toEqual([pane]);
  });

  test('dispose stops the watching', async () => {
    const { stores, goneIds } = setup();
    const store = stores.storeFor(HOME);
    stores.dispose();
    closeActivePane(store);
    await settle();
    expect(goneIds()).toEqual([]);
  });
});

describe('removedPanes', () => {
  const pane = (id: string): Pane<PaneData> => ({ id, kind: 'terminal', data: { kind: 'terminal', preset: 'shell', cwd: 'home' } });
  const tab = (id: string, ...ids: string[]) => ({ id, panes: Object.fromEntries(ids.map((p) => [p, pane(p)])) });

  test('the panes in the first list of tabs that the second no longer has', () => {
    const before = [tab('t1', 'a', 'b'), tab('t2', 'c')];
    const after = [tab('t1', 'a'), tab('t3', 'd')];
    expect(removedPanes(before, after).map((p) => p.id)).toEqual(['b', 'c']);
  });

  test('a pane that only changed tab was not removed', () => {
    expect(removedPanes([tab('t1', 'a', 'b')], [tab('t1', 'a'), tab('t2', 'b')])).toEqual([]);
  });

  test('the same list twice removes nothing', () => {
    const tabs = [tab('t1', 'a')];
    expect(removedPanes(tabs, tabs)).toEqual([]);
  });
});

describe('shared Build and Terminal sessions', () => {
  test('Build opens just the requested terminal and closing it by id leaves the focused split alone', async () => {
    const { stores, goneIds } = setup();
    const id = stores.openTerminal(REPO, 'codex');
    const store = stores.storeFor(REPO);
    expect(store.getState().tabs).toHaveLength(1);
    expect(stores.terminals()).toEqual([{ paneId: id, workspaceId: REPO.id, preset: 'codex', cwd: REPO.cwd, title: 'codex' }]);
    splitActivePane(store, 'right', REPO.cwd);
    const other = store.getState().getActivePane()!.pane.id;
    expect(stores.terminals().map((p) => p.paneId)).toEqual([id, other]);
    expect(stores.endTerminal(id)).toBe(true);
    expect(stores.endTerminal(id)).toBe(false);
    await settle();
    expect(goneIds()).toEqual([id]);
    expect(stores.terminals().map((p) => p.paneId)).toEqual([other]);
    expect(store.getState().getActivePane()?.pane.id).toBe(other);
  });

  test('one snapshot follows pane moves and workspace creation, skipping files', async () => {
    const { stores } = setup();
    let changes = 0;
    const off = stores.subscribe(() => changes++);
    const home = stores.storeFor(HOME);
    const repo = stores.storeFor(REPO);
    const first = stores.terminals();
    expect(stores.terminals()).toBe(first);
    expect(first).toHaveLength(2);
    const paneId = first[0]!.paneId;
    transferPaneToNewTab({ source: home, target: repo, paneId });
    repo.getState().addTab({ panes: [{ id: 'note', kind: 'file', data: { kind: 'file', root: '/repo', path: 'doc.md' } }] });
    await settle();
    expect(changes).toBeGreaterThan(0);
    off();
    expect(stores.terminals()).toHaveLength(2);
    expect(stores.terminals().find((p) => p.paneId === paneId)).toMatchObject({ workspaceId: REPO.id, cwd: 'home' });
    expect(stores.endTerminal('note')).toBe(false);
    expect(repo.getState().getPane('note')).toBeTruthy();
  });
});

test('visiting Terminal first after all Build-only sessions were ended still opens the normal first shell', () => {
  const { stores } = setup();
  const id = stores.openTerminal(REPO, 'shell');
  stores.endTerminal(id);
  const store = stores.storeFor(REPO);
  expect(store.getState().tabs).toHaveLength(1);
  expect(store.getState().getActivePane()?.pane.id).not.toBe(id);
});

test.each([false, true])('New Terminal on first visit opens one fresh shell, existing Build pane %s', (existing) => {
  const { stores } = setup();
  const id = existing ? stores.openTerminal(REPO, 'claude') : null;
  const store = stores.storeFor(REPO, { newCommand: true });
  openPreset(store, 'shell', REPO.cwd);
  expect(store.getState().tabs).toHaveLength(existing ? 2 : 1);
  expect(store.getState().getActivePane()?.pane.id).not.toBe(id);
  expect(stores.storeFor(REPO).getState().tabs).toHaveLength(existing ? 2 : 1);
});
