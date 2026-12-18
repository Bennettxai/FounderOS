import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { attachTerminal, detachTerminal, disposeTerminal, type TerminalSpec } from '../src/renderer/terminal/terminal-runtime';

const pty = vi.hoisted(() => ({
  create: vi.fn(async (_request: {rows: number}) => ({ ok: true, session: { id: 'pty-1' } })),
  resize: vi.fn(), kill: vi.fn(),
}));
vi.mock('../src/renderer/api', () => ({ founderos: { pty }, isMac: true, ptyBus: () => ({ attach: () => () => {} }) }));
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class {
  proposeDimensions() { return { cols: 43, rows: 14 }; }
  fit() {}
} }));
vi.mock('@xterm/xterm', () => ({ Terminal: class {
  cols = 43;
  rows = 14;
  buffer = { active: { viewportY: 0, baseY: 0 } };
  loadAddon() {}
  open() {}
  refresh() {}
  dispose() {}
  scrollToBottom() {}
  attachCustomKeyEventHandler() {}
  onData() { return { dispose() {} }; }
  onTitleChange() { return { dispose() {} }; }
  onResize() { return { dispose() {} }; }
} }));

const element = () => ({
  style: {}, dataset: {}, clientWidth: 358, clientHeight: 232, setAttribute() {}, remove() {},
  appendChild(child: HTMLElement) { Object.assign(child, { parentElement: this }); },
}) as unknown as HTMLElement;
const local = { preset: 'shell', cwd: { root: '/local' }, attach: { workspaceId: 'ws', terminalId: 'one' } } as const;
let focused = true;
let refit: () => void;
beforeEach(() => {
  focused = true;
  vi.clearAllMocks();
  vi.stubGlobal('window', Object.assign(new EventTarget(), { screen: { availWidth: 1473, availHeight: 955 } }));
  vi.stubGlobal('document', Object.assign(new EventTarget(), {
    hasFocus: () => focused, hidden: false, createElement: element, getElementById: element,
  }));
  vi.stubGlobal('ResizeObserver', class {
    constructor(cb: () => void) { refit = cb; }
    observe() {}
    disconnect() {}
  });
  vi.stubGlobal('cancelAnimationFrame', () => {});
  vi.stubGlobal('requestAnimationFrame', (f: () => void) => f());
});
afterEach(() => { disposeTerminal('pane'); vi.unstubAllGlobals(); });

function focus(value: boolean) {
  focused = value;
  window.dispatchEvent(new Event(value ? 'focus' : 'blur'));
}

test('a hidden local mirror releases its small grid and refits on return, even if xterm never changed size', async () => {
  const host = element();
  attachTerminal('pane', local, host);
  await Promise.resolve();
  expect(pty.create).toHaveBeenCalledWith({ ...local, cols: 43, rows: 14 });
  const unblocked = () => {
    const [, cols, rows] = pty.resize.mock.calls.at(-1) ?? [];
    expect(cols).toBeGreaterThanOrEqual(120);
    expect(rows).toBeGreaterThanOrEqual(44);
  };
  focus(false);
  unblocked();
  focus(true);
  expect(pty.resize).toHaveBeenLastCalledWith('pty-1', 43, 14);
  Object.assign(host, { clientHeight: 0 });
  refit();
  unblocked();
  Object.assign(host, { clientHeight: 232 });
  refit();
  expect(pty.resize).toHaveBeenLastCalledWith('pty-1', 43, 14);
  detachTerminal('pane', host);
  unblocked();
  focus(false);
  focus(true);
  expect(pty.resize).toHaveBeenCalledTimes(5);
  attachTerminal('pane', local, element());
  expect(pty.resize).toHaveBeenLastCalledWith('pty-1', 43, 14);
  expect(pty.create).toHaveBeenCalledTimes(1);
  expect(pty.kill).not.toHaveBeenCalled();
  disposeTerminal('pane');
  focus(false);
  expect(pty.resize).toHaveBeenCalledTimes(6);
});

test('a background attachment starts without shrinking Paradev and handles focus before create resolves', async () => {
  focus(false);
  attachTerminal('pane', local, element());
  expect(pty.create.mock.calls[0]![0].rows).toBeGreaterThanOrEqual(44);
  focus(true);
  await Promise.resolve();
  expect(pty.resize).toHaveBeenCalledWith('pty-1', 43, 14);
});

test('owned shells, consoles and remote devices keep their grid when parked', async () => {
  for (const spec of [
    { preset: 'codex', cwd: 'home' }, { preset: 'shell', cwd: 'home', machineKey: 'vm' },
    { preset: 'shell', cwd: { hostId: 'mini', workspaceId: 'ws' }, attach: { ...local.attach, hostId: 'mini' } },
  ] satisfies TerminalSpec[]) {
    const host = element();
    attachTerminal('pane', spec, host);
    await Promise.resolve();
    focus(false);
    detachTerminal('pane', host);
    focus(true);
    disposeTerminal('pane');
  }
  expect(pty.resize).not.toHaveBeenCalled();
});
