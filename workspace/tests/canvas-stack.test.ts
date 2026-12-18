import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test, vi } from 'vitest';
import type { BuildSession } from '../src/renderer/space/sessions';
import { CanvasStack, runCanvasCommand } from '../src/renderer/terminal/CanvasStack';

vi.mock('../src/renderer/api', () => ({ founderos: {}, isMac: true }));

const local: BuildSession = {
  paneId: 'local', title: 'Review', preset: 'codex', agent: 'codex', cwd: 'repo',
  project: 'Shop', workspace: 'Cart', workspaceId: 'cart', state: 'working',
};
const remote: BuildSession = {
  ...local, paneId: 'paradev/mini/cart/a', title: 'Deploy', device: 'Mini', preset: 'shell', agent: 'claude',
  attach: { hostId: 'mini', workspaceId: 'cart', terminalId: 'a' },
};
const sessions = [local, remote, { ...local, paneId: 'last', title: 'Tests' }];
const props = {
  sessions, current: remote.paneId, active: true, vertical: false, disableAgents: true, command: null,
  onNew() {}, onFocus() {}, onRemove() {}, onSettings() {},
};
const render = (extra: Partial<Parameters<typeof CanvasStack>[0]> = {}) =>
  renderToStaticMarkup(createElement(CanvasStack, { ...props, ...extra }));

test('ADE keeps every shared terminal host in Build order, including while hidden', () => {
  for (const active of [true, false]) {
    const html = render({ active });
    expect(html.includes('inert=""')).toBe(!active);
    expect([...html.matchAll(/data-space-terminal="([^"]+)"/g)].map(m => m[1])).toEqual(['local', 'paradev/mini/cart/a', 'last']);
    expect([...html.matchAll(/data-canvas-pane-close="([^"]+)"/g)].map(m => m[1])).toEqual(['local', 'paradev/mini/cart/a', 'last']);
    expect(html).toContain('Deploy · Mini · Shop / Cart');
    expect(html.match(/<button [^>]*aria-pressed="true"[^>]*>/g)).toEqual([expect.stringContaining('Deploy')]);
  }
});

test('three terminals fit across, four form two equal rows, side panes stay vertical', () => {
  const widths = (html: string) => [...html.matchAll(/grid-column:span (\d+)/g)].map(m => m[1]);
  const four = [...sessions, { ...local, paneId: 'more' }];
  expect(widths(render())).toEqual(['2', '2', '2']);
  expect(widths(render({ sessions: four }))).toEqual(['3', '3', '3', '3']);
  expect(widths(render({ sessions: [...four, { ...local, paneId: 'five' }] }))).toEqual(['2', '2', '2', '3', '3']);
  expect(widths(render({ vertical: true }))).toEqual(['6', '6', '6']);
});

test('keyboard navigation visits each tab in the order visible after dragging it', () => {
  const tabs = [{ ids: ['last', 'local', remote.paneId], active: 'local' }];
  const onFocus = vi.fn();
  for (const type of ['previous-pane', 'next-pane'] as const) {
    runCanvasCommand({ ...props, tabs, current: 'local', onFocus, command: { type, seq: 1 } }, { current: 0 });
  }
  expect(onFocus.mock.calls).toEqual([['last'], [remote.paneId]]);
  tabs[0]!.ids = [remote.paneId, 'local', 'last'];
  runCanvasCommand({ ...props, tabs, current: 'local', onFocus, command: { type: 'previous-pane', seq: 2 } }, { current: 1 });
  expect(onFocus).toHaveBeenLastCalledWith(remote.paneId);
});

test('smoke mode allows shell launches and disables both agent presets', () => {
  const presets = render().match(/<button [^>]*data-preset="[^"]+"[^>]*>/g) ?? [];
  expect(presets.filter(p => !p.includes('disabled=""'))).toEqual([expect.stringContaining('data-preset="shell"')]);
  expect(presets).toHaveLength(3);
});

test('each visible ADE pane always has a labeled draggable tab and a top drop area, even before grouping', () => {
  const html = render();
  expect(html.match(/role="tablist"/g)).toHaveLength(3);
  expect([...html.matchAll(/data-chat-tab="([^"]+)"/g)].map(m => m[1])).toEqual(sessions.map(s => s.paneId));
  expect(html.match(/data-tab-slot/g)).toHaveLength(3);
  expect(html).not.toContain('data-pop-tab');
});

test('the mirror offers a media picker only on the two local terminals', () => {
  const html = render();
  expect([...html.matchAll(/data-attach-media="([^"]+)"/g)].map(m => m[1])).toEqual(['local', 'last']);
  expect(html.match(/data-terminal-media=/g)).toHaveLength(2);
});

test('ADE shares canvas tabs and keeps inactive sessions out of the grid without discarding them', () => {
  const html = render({ tabs: [{ ids: [local.paneId, remote.paneId], active: remote.paneId }], onDetach() {} });
  expect(html).toContain('role="tablist"');
  expect(html.match(/role="tablist"/g)).toHaveLength(2);
  expect(html.match(/role="tab"/g)).toHaveLength(3);
  expect(html).toContain('data-pop-tab');
  expect(html).toContain('aria-selected="true"');
  expect(html).toContain('data-space-terminal="local"');
  expect(html).toContain('data-space-terminal="paradev/mini/cart/a"');
  expect(html.match(/grid-column:span 3/g)).toHaveLength(2);
  expect(html).toContain('data-canvas-pane-close="last"');
});

test('commands affect only the focused reference once and never replay when ADE becomes active', () => {
  const handled = { current: 0 };
  const actions = { onNew: vi.fn(), onFocus: vi.fn(), onRemove: vi.fn() };
  const close = { ...props, ...actions, command: { type: 'close', seq: 1 } as const };
  runCanvasCommand({ ...close, active: false }, handled);
  runCanvasCommand(close, handled);
  expect(actions.onRemove).not.toHaveBeenCalled();
  const next = { ...close, command: { type: 'close', seq: 2 } as const };
  runCanvasCommand(next, handled);
  runCanvasCommand({ ...next, current: 'last' }, handled);
  expect(actions.onRemove.mock.calls).toEqual([['paradev/mini/cart/a']]);
  runCanvasCommand({ ...close, current: 'last', command: { type: 'next-pane', seq: 3 } }, handled);
  runCanvasCommand({ ...close, current: 'local', command: { type: 'previous-pane', seq: 4 } }, handled);
  expect(actions.onFocus.mock.calls).toEqual([['local'], ['last']]);
  runCanvasCommand({ ...close, command: { type: 'new', seq: 5 } }, handled);
  runCanvasCommand({ ...close, command: { type: 'split-down', seq: 6 } }, handled);
  runCanvasCommand({ ...close, current: 'local', command: { type: 'split-right', seq: 7 } }, handled);
  expect(actions.onNew.mock.calls).toEqual([['shell'], ['shell', 'paradev/mini/cart/a'], ['shell', 'local']]);
});

test('ADE selection and shortcuts always target a visible pane, even when Build focuses a different chat', () => {
  const onRemove = vi.fn();
  const tabs = [{ ids: [local.paneId, remote.paneId], active: remote.paneId }];
  for (const current of [null, 'elsewhere', local.paneId]) {
    const layout = { current, tabs, onRemove };
    expect(render(layout).match(/<button [^>]*aria-pressed="true"[^>]*>/g)).toEqual([expect.stringContaining('Deploy')]);
    runCanvasCommand({ ...props, ...layout, command: { type: 'close', seq: 1 } }, { current: 0 });
    expect(onRemove).toHaveBeenLastCalledWith(remote.paneId);
  }
  runCanvasCommand({ ...props, current: 'elsewhere', sessions: [local], vertical: true, onRemove,
    command: { type: 'close', seq: 2 } }, { current: 1 });
  expect(onRemove).toHaveBeenLastCalledWith(local.paneId);
});

test('an empty stack has no target for focus, split or close commands', () => {
  const handled = { current: 0 };
  const empty = { ...props, sessions: [], current: null, onNew: vi.fn(), onFocus: vi.fn(), onRemove: vi.fn() };
  for (const type of ['close', 'split-down', 'split-right', 'next-pane', 'previous-pane'] as const) {
    runCanvasCommand({ ...empty, command: { type, seq: handled.current + 1 } }, handled);
  }
  expect(empty.onRemove).not.toHaveBeenCalled();
  expect(empty.onFocus).not.toHaveBeenCalled();
  expect(empty.onNew).not.toHaveBeenCalled();
});
