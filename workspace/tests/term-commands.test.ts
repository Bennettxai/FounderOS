import { createWorkspaceStore, type LayoutNode } from '@superset/panes';
import { describe, expect, test } from 'vitest';
import type { MenuCommand } from '../src/shared/channels';
import {
  closeActivePane,
  cyclePane,
  openPreset,
  openRemotePane,
  paneOrder,
  runTerminalCommand,
  splitActivePane,
  terminalCommandFor,
  type PaneStore,
} from '../src/renderer/terminal/commands';
import { isTerminalPane, paneTitle, presetName, terminalPane, type PaneData } from '../src/renderer/terminal/pane-data';

const newStore = (): PaneStore => createWorkspaceStore<PaneData>();
const tabs = (s: PaneStore) => s.getState().tabs;
const activeTab = (s: PaneStore) => s.getState().getActiveTab();
const activePane = (s: PaneStore) => s.getState().getActivePane()?.pane ?? null;
const data = (s: PaneStore, paneId: string) => s.getState().getPane(paneId)?.pane.data;
/** A terminal pane's preset; undefined for any other kind of pane. */
const preset = (d: PaneData | undefined) => (d?.kind === 'terminal' ? d.preset : undefined);
const cwd = (d: PaneData | undefined) => (d?.kind === 'terminal' ? d.cwd : undefined);

describe('terminalPane: what a terminal is in the pane store', () => {
  test('a terminal pane that remembers its preset and folder', () => {
    expect(terminalPane('shell', 'repo')).toEqual({ kind: 'terminal', data: { kind: 'terminal', preset: 'shell', cwd: 'repo' } });
  });

  test('an agent pane is named after its command, the way Paradev names a preset pane', () => {
    expect(terminalPane('claude', 'home').titleOverride).toBe('claude');
    expect(terminalPane('codex', 'home').titleOverride).toBe('codex');
    // A shell keeps the title its program reports.
    expect(terminalPane('shell', 'home').titleOverride).toBeUndefined();
  });

  test('paneTitle: the preset label, for a pane that reports no title of its own', () => {
    expect(paneTitle({ kind: 'terminal', data: { kind: 'terminal', preset: 'shell', cwd: 'home' } })).toBe('Shell');
    expect(paneTitle({ kind: 'terminal', data: { kind: 'terminal', preset: 'codex', cwd: 'home' } })).toBe('Codex');
  });

  test('presetName: what a preset is called on its button', () => {
    expect((['shell', 'claude', 'codex'] as const).map(presetName)).toEqual(['Shell', 'claude', 'codex']);
  });

  test('isTerminalPane tells a terminal from the pane kinds still to come', () => {
    expect(isTerminalPane({ kind: 'terminal', data: { kind: 'terminal', preset: 'shell', cwd: 'home' } })).toBe(true);
    expect(isTerminalPane({ kind: 'diff', data: { kind: 'diff' } as unknown as PaneData })).toBe(false);
  });
});

describe('terminalCommandFor: the app menu, as TERMINAL commands', () => {
  const cases: Array<[MenuCommand, ReturnType<typeof terminalCommandFor>]> = [
    [{ type: 'new-terminal' }, 'new'],
    [{ type: 'close-terminal' }, 'close'],
    [{ type: 'split-terminal', direction: 'right' }, 'split-right'],
    [{ type: 'split-terminal', direction: 'down' }, 'split-down'],
    [{ type: 'focus-pane', step: 'next' }, 'next-pane'],
    [{ type: 'focus-pane', step: 'previous' }, 'previous-pane'],
    [{ type: 'select-tab', tab: 'terminal' }, null],
    [{ type: 'reload-app' }, null],
    [{ type: 'open-app', route: '/finances' }, null],
  ];
  test.each(cases)('%j → %s', (cmd, expected) => {
    expect(terminalCommandFor(cmd)).toBe(expected);
  });
});

describe('paneOrder: panes left to right, top to bottom', () => {
  const leaf = (paneId: string): LayoutNode => ({ type: 'pane', paneId });

  test('walks the split tree first branch first', () => {
    const layout: LayoutNode = {
      type: 'split',
      direction: 'horizontal',
      first: leaf('a'),
      second: { type: 'split', direction: 'vertical', first: leaf('b'), second: leaf('c') },
    };
    expect(paneOrder(layout)).toEqual(['a', 'b', 'c']);
  });

  test('one pane, or no layout', () => {
    expect(paneOrder(leaf('a'))).toEqual(['a']);
    expect(paneOrder(null)).toEqual([]);
  });
});

describe('openPreset: a preset opens in a tab of its own', () => {
  test('a shell in the workspace folder, shown and given the keyboard', () => {
    const s = newStore();
    openPreset(s, 'shell', 'repo');
    expect(tabs(s)).toHaveLength(1);
    const pane = activePane(s);
    expect(pane).toMatchObject({ kind: 'terminal', data: { kind: 'terminal', preset: 'shell', cwd: 'repo' } });
    expect(s.getState().activeTabId).toBe(tabs(s)[0]?.id);
    expect(s.getState().focusRequest?.paneId).toBe(pane?.id);
  });

  test('each press opens another tab: a preset never reuses or replaces a running terminal', () => {
    const s = newStore();
    openPreset(s, 'shell', 'home');
    const first = activePane(s)?.id;
    openPreset(s, 'claude', 'home');
    openPreset(s, 'shell', 'home');
    expect(tabs(s)).toHaveLength(3);
    expect(tabs(s).map((t) => preset(Object.values(t.panes)[0]?.data))).toEqual(['shell', 'claude', 'shell']);
    expect(s.getState().getPane(first ?? '')).not.toBeNull();
  });

  test('"split" puts it beside the focused pane instead, and opens a tab when there is none', () => {
    const s = newStore();
    openPreset(s, 'codex', 'home', 'split');
    expect(tabs(s)).toHaveLength(1);
    openPreset(s, 'claude', 'home', 'split');
    expect(tabs(s)).toHaveLength(1);
    expect(paneOrder(activeTab(s)?.layout).map((id) => preset(data(s, id)))).toEqual(['codex', 'claude']);
    expect(preset(activePane(s)?.data)).toBe('claude');
  });
});

describe('splitActivePane: ⌘D and ⇧⌘D', () => {
  test('right: a new shell beside the focused pane, in that pane’s folder, focused', () => {
    const s = newStore();
    openPreset(s, 'claude', 'repo');
    const first = activePane(s)!.id;
    expect(splitActivePane(s, 'right', 'home')).toBe(true);

    const tab = activeTab(s)!;
    expect(tab.layout).toMatchObject({ type: 'split', direction: 'horizontal', first: { type: 'pane', paneId: first } });
    const [, second] = paneOrder(tab.layout);
    expect(data(s, second!)).toEqual({ kind: 'terminal', preset: 'shell', cwd: 'repo' });
    expect(tab.activePaneId).toBe(second);
    expect(s.getState().focusRequest?.paneId).toBe(second);
    // The pane that was there is the same pane: nothing about it changed.
    expect(s.getState().getPane(first)?.pane.data).toEqual({ kind: 'terminal', preset: 'claude', cwd: 'repo' });
  });

  test('down: the new shell goes below', () => {
    const s = newStore();
    openPreset(s, 'shell', 'home');
    const first = activePane(s)!.id;
    splitActivePane(s, 'down', 'home');
    expect(activeTab(s)!.layout).toMatchObject({ type: 'split', direction: 'vertical', first: { type: 'pane', paneId: first } });
  });

  test('splits the focused pane, not the first one', () => {
    const s = newStore();
    openPreset(s, 'shell', 'home');
    const a = activePane(s)!.id;
    splitActivePane(s, 'right', 'home');
    const b = activePane(s)!.id;
    splitActivePane(s, 'down', 'home');
    const c = activePane(s)!.id;
    expect(activeTab(s)!.layout).toEqual({
      type: 'split',
      direction: 'horizontal',
      first: { type: 'pane', paneId: a },
      second: { type: 'split', direction: 'vertical', first: { type: 'pane', paneId: b }, second: { type: 'pane', paneId: c } },
    });
  });

  test('nothing to split when no tab is open', () => {
    const s = newStore();
    expect(splitActivePane(s, 'right', 'home')).toBe(false);
    expect(tabs(s)).toEqual([]);
  });
});

describe('closeActivePane: ⌘W', () => {
  test('closes the focused pane and hands the tab to the one beside it', () => {
    const s = newStore();
    openPreset(s, 'shell', 'home');
    const a = activePane(s)!.id;
    splitActivePane(s, 'right', 'home');
    const b = activePane(s)!.id;
    expect(closeActivePane(s)).toBe(true);
    expect(s.getState().getPane(b)).toBeNull();
    expect(activeTab(s)!.layout).toEqual({ type: 'pane', paneId: a });
    expect(activeTab(s)!.activePaneId).toBe(a);
  });

  test('the last pane takes its tab with it', () => {
    const s = newStore();
    openPreset(s, 'shell', 'home');
    openPreset(s, 'shell', 'home');
    const [first] = tabs(s);
    closeActivePane(s);
    expect(tabs(s).map((t) => t.id)).toEqual([first?.id]);
    expect(s.getState().activeTabId).toBe(first?.id);
    closeActivePane(s);
    expect(tabs(s)).toEqual([]);
    expect(closeActivePane(s)).toBe(false);
  });
});

describe('cyclePane: ⌘] and ⌘[', () => {
  const three = () => {
    const s = newStore();
    openPreset(s, 'shell', 'home');
    splitActivePane(s, 'right', 'home');
    splitActivePane(s, 'down', 'home');
    return { s, order: paneOrder(activeTab(s)!.layout) };
  };

  test('next walks the panes in order and wraps', () => {
    const { s, order } = three();
    expect(activePane(s)!.id).toBe(order[2]);
    expect(cyclePane(s, 'next')).toBe(true);
    expect(activePane(s)!.id).toBe(order[0]);
    cyclePane(s, 'next');
    expect(activePane(s)!.id).toBe(order[1]);
    expect(s.getState().focusRequest?.paneId).toBe(order[1]);
  });

  test('previous walks the other way and wraps', () => {
    const { s, order } = three();
    cyclePane(s, 'previous');
    expect(activePane(s)!.id).toBe(order[1]);
    cyclePane(s, 'previous');
    cyclePane(s, 'previous');
    expect(activePane(s)!.id).toBe(order[2]);
  });

  test('a single pane, or no tab, stays as it is', () => {
    const s = newStore();
    expect(cyclePane(s, 'next')).toBe(false);
    openPreset(s, 'shell', 'home');
    const only = activePane(s)!.id;
    expect(cyclePane(s, 'next')).toBe(false);
    expect(activePane(s)!.id).toBe(only);
  });
});

describe("a listed workspace's terminals start in its folder", () => {
  const ROOT = { root: '/work/alpha/feature' };

  test('a pane remembers the folder main handed out', () => {
    expect(terminalPane('shell', ROOT)).toEqual({ kind: 'terminal', data: { kind: 'terminal', preset: 'shell', cwd: ROOT } });
  });

  test('a new tab, a preset and a menu command all open there', () => {
    const s = newStore();
    openPreset(s, 'shell', ROOT);
    openPreset(s, 'claude', ROOT);
    runTerminalCommand(s, 'new', ROOT);
    expect(tabs(s).map((t) => cwd(Object.values(t.panes)[0]?.data))).toEqual([ROOT, ROOT, ROOT]);
  });

  test('splitting a pane keeps that pane\'s folder, whatever the workspace on show is', () => {
    const s = newStore();
    openPreset(s, 'shell', ROOT);
    splitActivePane(s, 'right', 'home');
    splitActivePane(s, 'down', { root: '/work/other' });
    runTerminalCommand(s, 'split-right', 'repo');
    expect(paneOrder(activeTab(s)?.layout).map((id) => cwd(data(s, id)))).toEqual([ROOT, ROOT, ROOT, ROOT]);
  });
});

describe('runTerminalCommand: one menu command, one change to the workspace on show', () => {
  test('new opens a shell tab in the workspace folder', () => {
    const s = newStore();
    runTerminalCommand(s, 'new', 'repo');
    expect(tabs(s)).toHaveLength(1);
    expect(activePane(s)?.data).toEqual({ kind: 'terminal', preset: 'shell', cwd: 'repo' });
  });

  test('the whole set, from the menu to the store', () => {
    const s = newStore();
    const run = (cmd: MenuCommand) => {
      const type = terminalCommandFor(cmd);
      if (type) runTerminalCommand(s, type, 'home');
    };
    run({ type: 'new-terminal' });
    run({ type: 'split-terminal', direction: 'right' });
    run({ type: 'split-terminal', direction: 'down' });
    const order = paneOrder(activeTab(s)!.layout);
    expect(order).toHaveLength(3);
    expect(activePane(s)!.id).toBe(order[2]);
    run({ type: 'focus-pane', step: 'next' });
    expect(activePane(s)!.id).toBe(order[0]);
    run({ type: 'focus-pane', step: 'previous' });
    expect(activePane(s)!.id).toBe(order[2]);
    run({ type: 'close-terminal' });
    expect(paneOrder(activeTab(s)!.layout)).toEqual([order[0], order[1]]);
    run({ type: 'close-terminal' });
    run({ type: 'close-terminal' });
    expect(tabs(s)).toEqual([]);
    // Nothing left to act on: these do nothing, and do not throw.
    run({ type: 'close-terminal' });
    run({ type: 'split-terminal', direction: 'right' });
    run({ type: 'focus-pane', step: 'next' });
    expect(tabs(s)).toEqual([]);
  });
});

test('remote views reuse an open terminal across tabs and split in either direction without replacing a neighbor', () => {
  const store = createWorkspaceStore<string>();
  const active = () => store.getState().getActivePane()?.pane.id;
  const paneIds = () => paneOrder(store.getState().getActiveTab()?.layout);
  openRemotePane(store, 'alpha');
  openRemotePane(store, 'beta', 'right');
  openRemotePane(store, 'gamma', 'bottom');
  expect(paneIds()).toEqual(['alpha', 'beta', 'gamma']);
  openRemotePane(store, 'delta');
  expect(store.getState().tabs).toHaveLength(2);
  openRemotePane(store, 'gamma', 'right');
  expect(active()).toBe('gamma');
  expect(paneIds()).toEqual(['alpha', 'beta', 'gamma']);
  expect(cyclePane(store, 'next')).toBe(true);
  expect(active()).toBe('alpha');
  closeActivePane(store);
  expect(paneIds()).toEqual(['beta', 'gamma']);
  openRemotePane(store, 'alpha', 'right');
  expect(active()).toBe('alpha');
});

test('a slow remote split stays with the requested pane even when the user moves to another project', () => {
  const store = createWorkspaceStore<string>();
  const find = (id: string) => store.getState().getPane(id)?.tabId;
  openRemotePane(store, 'alpha');
  openRemotePane(store, 'beta');
  openRemotePane(store, 'newAlpha', 'right', 'alpha');
  expect(find('newAlpha')).toBe(find('alpha'));
  expect(find('newAlpha')).not.toBe(find('beta'));
  openRemotePane(store, 'late', 'bottom', 'closed-pane');
  expect(store.getState().tabs).toHaveLength(3);
});
