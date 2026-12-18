import { createWorkspaceStore, type ContextMenuActionConfig, type PaneRegistry, type RendererContext } from '@superset/panes';
import type { MenuItemConstructorOptions } from 'electron';
import { describe, expect, test, vi } from 'vitest';
import { menuTemplate } from '../src/main/menu';
import type { PtyCwd } from '../src/shared/ipc-schemas';
import type { PaneStore } from '../src/renderer/terminal/commands';
import { shortcutLabels } from '../src/renderer/terminal/keys';
import { paneContextMenuActions, paneHeaderActions } from '../src/renderer/terminal/pane-actions';
import { paneTitle, terminalPane, type PaneData } from '../src/renderer/terminal/pane-data';

type Context = RendererContext<PaneData>;

/** The registry's titles without its terminal (pane-registry.tsx needs a window to load xterm). */
const REGISTRY: PaneRegistry<PaneData> = { terminal: { renderPane: () => null, getTitle: (pane) => paneTitle(pane) } };

/** What a pane's header or menu is handed: the pane, its tab, the store, and the engine's actions (spied on here). */
function contextFor(store: PaneStore, paneId: string, parentDirection: 'horizontal' | 'vertical' | null = null) {
  const found = store.getState().getPane(paneId);
  if (!found) throw new Error(`no pane ${paneId}`);
  const tab = store.getState().tabs.find((t) => t.id === found.tabId)!;
  const actions = { close: vi.fn(), focus: vi.fn(), setTitle: vi.fn(), pin: vi.fn(), updateData: vi.fn(), split: vi.fn() };
  const ctx = {
    pane: { ...found.pane, parentDirection },
    tab: { ...tab, position: 0 },
    isActive: true,
    store,
    actions,
  } as unknown as Context;
  return { ctx, actions };
}

function oneShell(cwd: PtyCwd = 'home') {
  const store: PaneStore = createWorkspaceStore<PaneData>();
  store.getState().addTab({ panes: [terminalPane('shell', cwd)] });
  const paneId = store.getState().getActivePane()!.pane.id;
  return { store, paneId };
}

const keysOf = (actions: Array<{ key: string }>) => actions.map((a) => a.key);
const pick = <T extends { key: string }>(actions: T[], key: string): T => {
  const found = actions.find((a) => a.key === key);
  if (!found) throw new Error(`no action ${key}`);
  return found;
};

describe('shortcutLabels: the menu shortcuts, as shown beside the items that do the same', () => {
  const flatten = (items: MenuItemConstructorOptions[]): MenuItemConstructorOptions[] =>
    items.flatMap((i) => [i, ...(Array.isArray(i.submenu) ? flatten(i.submenu) : [])]);
  const accelerators = (isMac: boolean) => {
    const sent: unknown[] = [];
    const items = flatten(menuTemplate({ isMac, isDev: false, appName: 'FounderOS', send: (c) => sent.push(c) }));
    const of = (label: string) => String(items.find((i) => i.label === label)?.accelerator);
    return { newTab: of('New Terminal Tab'), splitRight: of('Split Right'), splitDown: of('Split Down'), closePane: of('Close Pane') };
  };
  /** An Electron accelerator the way macOS draws it. */
  const asMac = (accel: string) => {
    const parts = accel.split('+');
    const key = parts.pop()!;
    return `${parts.includes('Shift') ? '⇧' : ''}${parts.includes('CmdOrCtrl') ? '⌘' : ''}${key}`;
  };

  test('on a Mac they are the menu accelerators in Mac glyphs', () => {
    const menu = accelerators(true);
    expect(shortcutLabels(true)).toEqual({
      newTab: asMac(menu.newTab),
      splitRight: asMac(menu.splitRight),
      splitDown: asMac(menu.splitDown),
      closePane: asMac(menu.closePane),
    });
    expect(shortcutLabels(true)).toEqual({ newTab: '⌘T', splitRight: '⌘D', splitDown: '⇧⌘D', closePane: '⌘W' });
  });

  test('elsewhere they are the menu accelerators spelled out, with Ctrl for CmdOrCtrl', () => {
    const menu = accelerators(false);
    const spelled = (accel: string) => accel.replace('CmdOrCtrl', 'Ctrl');
    expect(shortcutLabels(false)).toEqual({
      newTab: spelled(menu.newTab),
      splitRight: spelled(menu.splitRight),
      splitDown: spelled(menu.splitDown),
      closePane: spelled(menu.closePane),
    });
  });
});

describe('paneHeaderActions: the buttons in a pane header', () => {
  test('split, then close, as in Paradev', () => {
    expect(keysOf(paneHeaderActions('home'))).toEqual(['split', 'close']);
  });

  test('split goes to the right of a pane that stands alone or in a column', () => {
    for (const direction of [null, 'vertical'] as const) {
      const { store, paneId } = oneShell();
      const { ctx, actions } = contextFor(store, paneId, direction);
      pick(paneHeaderActions('home'), 'split').onClick(ctx);
      expect(actions.split).toHaveBeenCalledWith('right', terminalPane('shell', 'home'));
    }
  });

  test('split goes below a pane that already has a neighbour beside it', () => {
    const { store, paneId } = oneShell();
    const { ctx, actions } = contextFor(store, paneId, 'horizontal');
    pick(paneHeaderActions('home'), 'split').onClick(ctx);
    expect(actions.split).toHaveBeenCalledWith('down', terminalPane('shell', 'home'));
  });

  test('the new shell opens in the folder of the pane it splits, not the workspace default', () => {
    const { store, paneId } = oneShell('repo');
    const { ctx, actions } = contextFor(store, paneId);
    pick(paneHeaderActions('home'), 'split').onClick(ctx);
    expect(actions.split).toHaveBeenCalledWith('right', terminalPane('shell', 'repo'));
  });

  test("a pane of a listed workspace splits into that workspace's folder", () => {
    const root = { root: '/work/alpha/feature' };
    const { store, paneId } = oneShell(root);
    const { ctx, actions } = contextFor(store, paneId);
    pick(paneHeaderActions('home'), 'split').onClick(ctx);
    expect(actions.split).toHaveBeenCalledWith('right', terminalPane('shell', root));
    pick(paneContextMenuActions('home', REGISTRY), 'split-horizontal').onSelect?.(ctx);
    expect(actions.split).toHaveBeenLastCalledWith('down', terminalPane('shell', root));
  });

  test('a split never adds an agent: always a plain shell', () => {
    const store: PaneStore = createWorkspaceStore<PaneData>();
    store.getState().addTab({ panes: [terminalPane('claude', 'home')] });
    const { ctx, actions } = contextFor(store, store.getState().getActivePane()!.pane.id);
    pick(paneHeaderActions('home'), 'split').onClick(ctx);
    expect(actions.split).toHaveBeenCalledWith('right', terminalPane('shell', 'home'));
  });

  test('close closes the pane through the engine', () => {
    const { store, paneId } = oneShell();
    const { ctx, actions } = contextFor(store, paneId);
    pick(paneHeaderActions('home'), 'close').onClick(ctx);
    expect(actions.close).toHaveBeenCalledTimes(1);
  });
});

describe("paneContextMenuActions: a pane's right-click menu", () => {
  const menu = () => paneContextMenuActions('home', REGISTRY, shortcutLabels(true));

  test("Paradev's entries, in its order", () => {
    expect(keysOf(menu())).toEqual(['split-horizontal', 'split-vertical', 'equalize-splits', 'sep-move', 'move-to-tab', 'sep-close', 'close-pane']);
    expect(menu().filter((a) => a.type !== 'separator').map((a) => a.label)).toEqual([
      'Split Horizontally',
      'Split Vertically',
      'Equalize Pane Splits',
      'Move to Tab',
      'Close Pane',
    ]);
    expect(pick(menu(), 'close-pane').variant).toBe('destructive');
  });

  test('"horizontally" puts the new shell below and "vertically" beside, each with the menu shortcut that does the same', () => {
    const { store, paneId } = oneShell('repo');
    const { ctx, actions } = contextFor(store, paneId);
    pick(menu(), 'split-horizontal').onSelect!(ctx);
    expect(actions.split).toHaveBeenLastCalledWith('down', terminalPane('shell', 'repo'));
    pick(menu(), 'split-vertical').onSelect!(ctx);
    expect(actions.split).toHaveBeenLastCalledWith('right', terminalPane('shell', 'repo'));
    // Split Down is the menu's name for the first, Split Right for the second.
    expect(pick(menu(), 'split-horizontal').shortcut).toBe('⇧⌘D');
    expect(pick(menu(), 'split-vertical').shortcut).toBe('⌘D');
    expect(pick(menu(), 'close-pane').shortcut).toBe('⌘W');
    const elsewhere = paneContextMenuActions('home', REGISTRY, shortcutLabels(false));
    expect(pick(elsewhere, 'split-horizontal').shortcut).toBe('Ctrl+Shift+Alt+D');
  });

  test('equalize evens out every split of the tab', () => {
    const { store, paneId } = oneShell();
    const tabId = store.getState().getActiveTab()!.id;
    store.getState().splitPane({ tabId, paneId, position: 'right', newPane: terminalPane('shell', 'home') });
    store.getState().resizeSplit({ tabId, path: [], splitPercentage: 80 });
    const { ctx } = contextFor(store, paneId);
    pick(menu(), 'equalize-splits').onSelect!(ctx);
    const layout = store.getState().getActiveTab()!.layout;
    expect(layout?.type === 'split' ? (layout.splitPercentage ?? 50) : null).toBe(50);
  });

  const children = (ctx: Context): ContextMenuActionConfig<PaneData>[] => {
    const move = pick(menu(), 'move-to-tab').children;
    return typeof move === 'function' ? move(ctx) : (move ?? []);
  };

  test('Move to Tab offers only a new tab when there is no other tab', () => {
    const { store, paneId } = oneShell();
    expect(keysOf(children(contextFor(store, paneId).ctx))).toEqual(['move-to-new-tab']);
  });

  test('Move to Tab lists the other tabs by their titles, then a new tab', () => {
    const { store, paneId } = oneShell();
    store.getState().addTab({ panes: [terminalPane('codex', 'home')] });
    const other = store.getState().getActiveTab()!;
    const items = children(contextFor(store, paneId).ctx);
    expect(keysOf(items)).toEqual([`move-to-${other.id}`, 'sep-new-tab', 'move-to-new-tab']);
    expect(items[0]?.label).toBe('codex');
  });

  test('picking a tab moves the pane there; picking New Tab gives it a tab of its own', () => {
    const { store, paneId } = oneShell();
    const first = store.getState().getActiveTab()!.id;
    store.getState().splitPane({ tabId: first, paneId, position: 'right', newPane: terminalPane('shell', 'home') });
    const moved = store.getState().getActivePane()!.pane.id;
    store.getState().addTab({ panes: [terminalPane('shell', 'home')] });
    const second = store.getState().getActiveTab()!.id;

    const { ctx } = contextFor(store, moved);
    pick(children(ctx), `move-to-${second}`).onSelect!(ctx);
    expect(store.getState().getPane(moved)?.tabId).toBe(second);
    expect(store.getState().tabs).toHaveLength(2);

    const again = contextFor(store, moved).ctx;
    pick(children(again), 'move-to-new-tab').onSelect!(again);
    expect(store.getState().tabs).toHaveLength(3);
    expect(store.getState().getPane(moved)?.tabId).not.toBe(second);
    // The same pane throughout: a move never makes a new one (its terminal keeps running).
    expect(store.getState().getPane(moved)?.pane.id).toBe(moved);
  });

  test('Close Pane closes through the engine', () => {
    const { store, paneId } = oneShell();
    const { ctx, actions } = contextFor(store, paneId);
    pick(menu(), 'close-pane').onSelect!(ctx);
    expect(actions.close).toHaveBeenCalledTimes(1);
  });
});
