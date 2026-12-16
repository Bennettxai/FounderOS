import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type ReactNode } from 'react';
import { beginExternalDrag, CanvasEngine, MemoryTransport } from '@/canvas';
import { setActiveEngine } from '@/canvas/active';
import { computerRenderer } from '@/canvas/kinds/renderers/browsers';
import { KINDS } from '@/canvas/testing/kinds';
import { setWorkspaceId } from '@/api/workspace';
import { MODULES_KEY } from '@/lib/modules';
import * as launch from '@/lib/launch';
import { SESSION_KEY } from '@/lib/session';
import { membersQuery } from '@/modules/agents/api';
import * as compute from '@/modules/compute/api';
import { TooltipProvider } from '@/components/ui/tooltip';
import * as session from './session';
import { canvasKeys } from './api';
import { WorkPage } from './work-page';
import { connectionsQuery } from '@/modules/connections/api';
import { goSessionsQuery, terminalsKeys } from '@/modules/terminals/api';
import { TERM_COPY } from '@/modules/terminals/bridge';
import { RECONNECT_DELAYS } from '@/modules/terminals/cloud-pane';
import * as http from './http';
import { terminalCloudRenderer, terminalLocalRenderer } from '@/modules/terminals/window/terminal-window';
import { mockComputer } from '../../../tests/e2e/mocks/compute';

vi.mock('./conductor-frame', () => ({ ConductorFrame: () => null, focusConductorComposer: () => false }));
// xterm needs a layout engine. Keep the actual stream and its session logic.
vi.mock('@/components/ui/terminal-session', () => ({ TerminalSession: () => null }));

const vm = mockComputer({ id: 'vm', name: 'Build VM', status: 'running' });
const sandbox = mockComputer({ id: 'sandbox', name: 'Build sandbox', kind: 'miosa_sandbox', status: 'running' });
const cloud = { id: 'session', created_by: 'user', transport: 'cloud', daemon_session_id: null, computer_id: vm.id, title: 'Build shell', status: 'idle' };
const local = { id: 'local', created_by: 'user', transport: 'local', daemon_session_id: 'pty', title: 'Tasks', status: 'working' };

function localBridge() {
  const kill = vi.fn();
  const term = {
    open: vi.fn(async () => ({ sessionId: 'pty' })),
    kill,
    list: async () => [
      { id: 'pty', title: 'Tasks', exited: false, status: 'working' },
      { id: 'elsewhere', title: 'Other team', exited: false, status: 'idle' },
      { id: 'old', title: 'Old', exited: true, status: 'exited' },
    ],
    attach: vi.fn(async () => ({ snapshot: '', seq: 0 })),
    detach: vi.fn(async () => {}),
    resize: async () => {},
    ports: { visible: vi.fn(async () => {}), list: vi.fn(async () => []) },
    onOutput: () => () => {},
    onPorts: () => () => {},
    onStatus: () => () => {},
    onExit: () => () => {},
  };
  vi.stubGlobal('fos', { local: { pty: {}, fs: {} }, term });
  return { term, kill };
}

function monitorStream() {
  const close = vi.fn();
  const sockets: { onmessage?: (e: { data: string }) => void }[] = [];
  vi.stubGlobal(
    'WebSocket',
    class {
      close = close;
      onmessage?: (e: { data: string }) => void;
      constructor() {
        sockets.push(this);
      }
    },
  );
  return { sockets, close };
}

const noSnapshot = () => () => {};

function mount(operator = true) {
  setWorkspaceId('team');
  const engine = new CanvasEngine({ spaceId: 'space', operator, kinds: KINDS, transport: new MemoryTransport({ kinds: KINDS }) });
  const stage = document.createElement('div');
  stage.innerHTML = '<div data-canvas-overlay></div>';
  document.body.append(stage);
  engine.attachDom({ stage, world: document.createElement('div'), liveRegion: null });
  engine.camera.setViewport(1280, 800);
  setActiveEngine(engine);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  qc.setQueryData(MODULES_KEY, { compute: true });
  qc.setQueryData(SESSION_KEY, { user: { id: 'user' } });
  qc.setQueryData(membersQuery.queryKey, [{ user_id: 'user', role: 'manager', name: 'Manager', status: 'active', joined_at: null }]);
  qc.setQueryData(launch.OPERATOR_KEY, { operator });
  qc.setQueryData(canvasKeys.spaces, { spaces: [{ id: 'space', workspace_id: 'team', name: 'Work', default: true }] });
  qc.setQueryData(canvasKeys.layouts('space'), { layouts: [] });
  vi.spyOn(session, 'useSpaceSession').mockReturnValue({
    engine,
    view: 'space',
    viewport: { space_id: 'space', user_id: 'user', x: 0, y: 0, zoom: 1, view: 'space', focus_window_id: null },
  });
  qc.setQueryData(compute.computeKeys.list(), { items: [vm, sandbox], source: { state: 'live', read_at: null, setup: null }, next_cursor: null });
  qc.setQueryData(compute.computeKeys.computer(sandbox.id), { ...sandbox, worker: null });
  qc.setQueryData(compute.computeKeys.computer(vm.id), { ...vm, worker: null });
  qc.setQueryData(connectionsQuery.queryKey, {
    items: [],
    summary: { live: 0, key_saved: 0, error: 0, not_set_up: 0, connectable: 0, fakes: [] },
  });
  qc.setQueryData(terminalsKeys.sessions, { rows: [cloud], available: true });
  function show(ui: ReactNode, reactStrictMode = false) {
    const router = createRouter({ routeTree: createRootRoute({ component: () => ui }), history: createMemoryHistory({ initialEntries: ['/'] }) });
    return render(
      <QueryClientProvider client={qc}>
        <TooltipProvider>
          <RouterProvider router={router} />
        </TooltipProvider>
      </QueryClientProvider>,
      { reactStrictMode },
    );
  }
  return { engine, qc, show };
}

async function connectedCloudWindow() {
  const { show, engine, qc } = mount();
  const { sockets } = monitorStream();
  const keepAlive = vi.fn();
  qc.setQueryData(terminalsKeys.sessions, { rows: [cloud, local], available: true });
  const win = await engine.openWindow({ kind: 'terminal_cloud', ref: { type: 'exec_session', id: cloud.id }, title: 'Cloud terminal' });
  show(<terminalCloudRenderer.Live win={win} level="hot" active provideSnapshot={noSnapshot} setKeepAlive={keepAlive} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Connect' }));
  await waitFor(() => expect(sockets).toHaveLength(1));
  const receive = (frame: object) => sockets.at(-1)!.onmessage?.({ data: JSON.stringify(frame) });
  return { qc, keepAlive, receive, sockets };
}

afterEach(() => {
  cleanup();
  onlineManager.setOnline(true);
  setActiveEngine(null);
  setWorkspaceId(null);
  document.body.replaceChildren();
});

describe('Work sessions and computers', () => {
  it('resolves local operator access even when the workspace loads before its operator check', () => {
    const qc = new QueryClient();
    qc.setQueryData(canvasKeys.kinds, { kinds: KINDS });
    qc.setQueryData(canvasKeys.config, {});
    qc.setQueryData(canvasKeys.state('space'), { seq: 0, windows: [], groups: [] });
    qc.setQueryData(canvasKeys.viewport('space'), { view: 'space', x: 0, y: 0, zoom: 1 });
    const check = vi.spyOn(launch, 'useLocalOperator').mockReturnValue({ operator: false, pending: true, reason: null });
    const { result, rerender } = renderHook(() => session.useSpaceSession('space'), {
      wrapper: ({ children }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>,
    });
    check.mockReturnValue({ operator: true, pending: false, reason: null });
    rerender();
    expect(result.current).toMatchObject({ engine: { operator: true } });
  });

  it.each([
    ['terminal_local', 'pty_session'],
    ['terminal_cloud', 'exec_session'],
    ['computer', 'miosa_computer'],
  ] as const)('a second drop of %s restores the original window, preserving its layout', async (kind, type) => {
    const { engine } = mount();
    const spec = { kind, ref: { type, id: 'one' }, title: 'Window' };
    const first = await engine.openWindow(spec, { x: 80, y: 120 });
    await engine.setWindowState([first.id], 'docked', 'Close');
    const drag = beginExternalDrag({ spec }, new MouseEvent('pointerdown'));
    document.dispatchEvent(new MouseEvent('pointerup'));
    expect((await drag.done)?.id).toBe(first.id);
    expect(engine.windows()).toEqual([expect.objectContaining({ id: first.id, state: 'normal', rect: first.rect })]);
    expect(engine.getUi().focusedId).toBe(first.id);
  });

  it('a sandbox shows its actual status and a Compute link without requesting a desktop', async () => {
    const { show, engine } = mount();
    const win = await engine.openWindow({ kind: 'computer', ref: { type: 'miosa_computer', id: sandbox.id }, title: sandbox.name });
    const requests = vi.spyOn(compute, 'fetchViewer').mockRejectedValue(new Error('unexpected request'));
    show(<computerRenderer.Live win={win} level="hot" active provideSnapshot={noSnapshot} />);
    const link = await screen.findByRole('link', { name: /Open in Compute/ });
    expect(link.getAttribute('href')).toBe('/compute/sandbox');
    expect(screen.getByText(/Running/)).toBeTruthy();
    expect(requests).not.toHaveBeenCalled();
  });

  it('a restored cloud window requires a deliberate connection to the existing workspace session', async () => {
    const { show, engine } = mount();
    const win = await engine.openWindow({ kind: 'terminal_cloud', ref: { type: 'exec_session', id: cloud.id }, title: 'Cloud terminal' });
    const urls: string[] = [];
    vi.stubGlobal(
      'WebSocket',
      class {
        constructor(url: string) {
          urls.push(url);
        }
        close() {}
      },
    );
    show(<terminalCloudRenderer.Live win={win} level="hot" active provideSnapshot={noSnapshot} />);
    const connect = await screen.findByRole('button', { name: 'Connect' });
    expect(urls).toHaveLength(0);
    fireEvent.click(connect);
    await waitFor(() => expect(urls).toHaveLength(1));
    expect(urls[0]).toMatch(/\/computers\/vm\/exec\/stream\?workspace_id=team&session=session$/);
  });

  it('opens one stream under the StrictMode root, even when effects replay', async () => {
    const { show, engine } = mount();
    const { sockets, close } = monitorStream();
    const win = await engine.openWindow({ kind: 'terminal_cloud', ref: { type: 'exec_session', id: cloud.id }, title: 'Cloud terminal' });
    show(<terminalCloudRenderer.Live win={win} level="hot" active provideSnapshot={noSnapshot} />, true);
    fireEvent.click(await screen.findByRole('button', { name: 'Connect' }));
    await waitFor(() => expect(sockets).toHaveLength(1));
    expect(close).not.toHaveBeenCalled();
  });

  it.each(['offline', 'stale'])('does not offer a new connection from %s cloud data', async (reason) => {
    const { show, engine, qc } = mount();
    const win = await engine.openWindow({ kind: 'terminal_cloud', ref: { type: 'exec_session', id: cloud.id }, title: 'Cloud terminal' });
    if (reason === 'offline') onlineManager.setOnline(false);
    else qc.setQueryData(compute.computeKeys.list(), { items: [vm], source: { state: 'error', read_at: null, setup: null }, next_cursor: null });
    show(<terminalCloudRenderer.Live win={win} level="hot" active provideSnapshot={noSnapshot} />);
    await waitFor(() => expect(document.querySelector('[data-window-availability]')).toBeTruthy());
    expect(screen.queryByRole('button', { name: 'Connect' })).toBeNull();
  });

  it('keeps an existing shell through a failed provider read with no computer rows', async () => {
    const { show, engine, qc } = mount();
    const { sockets, close } = monitorStream();
    const win = await engine.openWindow({ kind: 'terminal_cloud', ref: { type: 'exec_session', id: cloud.id }, title: 'Cloud terminal' });
    show(<terminalCloudRenderer.Live win={win} level="hot" active provideSnapshot={noSnapshot} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Connect' }));
    await waitFor(() => expect(sockets).toHaveLength(1));
    await act(async () => {
      qc.setQueryData(compute.computeKeys.list(), { items: [], source: { state: 'error', read_at: null, setup: null }, next_cursor: null });
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
    expect(close).not.toHaveBeenCalled();
    expect(document.querySelector('[data-transport="cloud"]')).toBeTruthy();
  });

  it('keeps one explicitly connected non-tmux shell across focus, cold, dock and restore', async () => {
    const { show, engine } = mount();
    const { sockets, close } = monitorStream();
    const win = await engine.openWindow({ kind: 'terminal_cloud', ref: { type: 'exec_session', id: cloud.id }, title: 'Cloud terminal' });
    const view = show(<WorkPage spaceId="space" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Connect' }));
    await waitFor(() => expect(sockets).toHaveLength(1));
    act(() => sockets[0]!.onmessage?.({ data: JSON.stringify({ type: 'stdout', data: TERM_COPY.noTmux }) }));
    act(() => engine.setScreenLayout(() => null));
    await waitFor(() => expect(engine.getLevel(win.id)).toBe('cold'));
    expect(close).not.toHaveBeenCalled();
    act(() => engine.setScreenLayout(null));
    await act(async () => {
      await engine.setWindowState([win.id], 'docked', 'Close');
    });
    expect(close).not.toHaveBeenCalled();
    await act(async () => {
      await engine.openWindow({ kind: 'terminal_cloud', ref: win.ref, title: 'Cloud terminal' });
    });
    await waitFor(() => expect(engine.getLevel(win.id)).toBe('hot'));
    expect(document.querySelector('[data-transport="cloud"]')).toBeTruthy();
    expect(sockets).toHaveLength(1);
    expect(close).not.toHaveBeenCalled();
    view.unmount();
    expect(close).toHaveBeenCalledTimes(1);
  });

  it.each([terminalsKeys.sessions, compute.computeKeys.list(), MODULES_KEY].map((key) => ({ key })))(
    'keeps an existing cloud stream on a transient $key refresh failure',
    async ({ key }) => {
      const { show, engine, qc } = mount();
      const { sockets, close } = monitorStream();
      const win = await engine.openWindow({ kind: 'terminal_cloud', ref: { type: 'exec_session', id: cloud.id }, title: 'Cloud terminal' });
      show(<terminalCloudRenderer.Live win={win} level="hot" active provideSnapshot={noSnapshot} />);
      fireEvent.click(await screen.findByRole('button', { name: 'Connect' }));
      await waitFor(() => expect(sockets).toHaveLength(1));
      await act(async () => {
        await expect(
          qc.fetchQuery({
            queryKey: key,
            queryFn: async () => {
              throw new Error('offline');
            },
            staleTime: 0,
            retry: false,
          }),
        ).rejects.toThrow('offline');
        await new Promise((resolve) => setTimeout(resolve, 5));
      });
      expect(close).not.toHaveBeenCalled();
      expect(document.querySelector('[data-transport="cloud"]')).toBeTruthy();
      expect(sockets).toHaveLength(1);
    },
  );

  it('treats permission denial as revocation even with a cached session', async () => {
    const { show, engine, qc } = mount();
    const { sockets, close } = monitorStream();
    const win = await engine.openWindow({ kind: 'terminal_cloud', ref: { type: 'exec_session', id: cloud.id }, title: 'Cloud terminal' });
    show(<terminalCloudRenderer.Live win={win} level="hot" active provideSnapshot={noSnapshot} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Connect' }));
    await waitFor(() => expect(sockets).toHaveLength(1));
    vi.spyOn(http, 'canvasFetch').mockResolvedValue(Response.json({}, { status: 403 }));
    await act(async () => {
      await expect(qc.fetchQuery({ ...goSessionsQuery, staleTime: 0 })).rejects.toMatchObject({ status: 403 });
    });
    await waitFor(() => expect(close).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('button', { name: 'Connect' })).toBeNull();
  });

  it('requires a new explicit connection after access is revoked and restored', async () => {
    const { show, engine, qc } = mount();
    const { sockets, close } = monitorStream();
    const win = await engine.openWindow({ kind: 'terminal_cloud', ref: { type: 'exec_session', id: cloud.id }, title: 'Cloud terminal' });
    show(<terminalCloudRenderer.Live win={win} level="hot" active provideSnapshot={noSnapshot} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Connect' }));
    await waitFor(() => expect(sockets).toHaveLength(1));
    act(() => {
      qc.setQueryData(MODULES_KEY, { compute: false });
    });
    await waitFor(() => expect(close).toHaveBeenCalledTimes(1));
    act(() => {
      qc.setQueryData(MODULES_KEY, { compute: true });
    });
    expect(await screen.findByRole('button', { name: 'Connect' })).toBeTruthy();
    expect(sockets).toHaveLength(1);
  });

  it.each(['another-user', undefined])('hides cloud rows from a manager when the creator is %s and denies saved access', async (created_by) => {
    const { show, engine, qc } = mount(false);
    qc.setQueryData(terminalsKeys.sessions, { rows: [{ ...cloud, created_by }], available: true });
    const win = await engine.openWindow({ kind: 'terminal_cloud', ref: { type: 'exec_session', id: cloud.id }, title: 'Cloud terminal' });
    show(
      <>
        <WorkPage spaceId="space" />
        <terminalCloudRenderer.Live win={win} level="hot" active provideSnapshot={noSnapshot} />
      </>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Sessions and computers' }));
    expect(screen.queryByText(cloud.title)).toBeNull();
    expect(screen.queryAllByRole('button', { name: 'Connect' })).toHaveLength(0);
  });

  it.each([
    ['foreign workspace', []],
    ['foreign creator', [{ ...local, created_by: 'other' }]],
    ['unknown creator', [{ ...local, created_by: undefined }]],
    ['ended session', [{ ...local, ended_at: '2026-01-01' }]],
    ['wrong transport', [{ ...local, transport: 'cloud' }]],
  ] as const)('a saved local ID from a %s never attaches or reads ports', async (_reason, rows) => {
    const { show, engine, qc } = mount();
    const { term } = localBridge();
    vi.spyOn(http, 'canvasFetch').mockImplementation(async () => Response.json(rows));
    qc.setQueryData(terminalsKeys.sessions, { rows, available: true });
    const win = await engine.openWindow({ kind: 'terminal_local', ref: null, props: { session_ids: ['pty'] }, title: 'Terminal' });
    show(<terminalLocalRenderer.Live win={win} level="hot" active provideSnapshot={noSnapshot} />);
    await waitFor(() => expect(document.querySelector('[data-window-availability], [data-terminal-window]')).toBeTruthy());
    expect(term.attach).not.toHaveBeenCalled();
    expect(term.ports.visible).not.toHaveBeenCalled();
    expect(term.ports.list).not.toHaveBeenCalled();
  });

  it('checks a second shell against the daemon even with a fresh first-shell cache and no status event', async () => {
    const { show, engine, qc } = mount();
    const { term } = localBridge();
    const first = { ...local, id: 'first', daemon_session_id: 'elsewhere' };
    qc.setQueryData(['terminals', 'work', 'team'], [{ id: first.daemon_session_id, status: 'idle' }]);
    qc.setQueryData(terminalsKeys.sessions, { rows: [first], available: true });
    const load = vi.spyOn(http, 'canvasFetch').mockImplementation(async () => Response.json([first, local]));
    const spec = await terminalLocalRenderer.create!(undefined);
    const win = await engine.openWindow({ kind: 'terminal_local', ...spec });
    show(<terminalLocalRenderer.Live win={win} level="hot" active provideSnapshot={noSnapshot} />);
    await waitFor(() => expect(term.attach).toHaveBeenCalledWith('pty'));
    expect(load).toHaveBeenCalledTimes(1);
    expect(term.ports.list).toHaveBeenCalledTimes(1);
  });

  it('does not attach or reveal ports when an apparently live cached shell has since exited', async () => {
    const { show, engine, qc } = mount();
    const { term } = localBridge();
    const read = vi.spyOn(term, 'list');
    qc.setQueryData(['terminals', 'work', 'team'], [{ id: 'old', status: 'idle' }]);
    qc.setQueryData(terminalsKeys.sessions, { rows: [{ ...local, daemon_session_id: 'old' }], available: true });
    const win = await engine.openWindow({ kind: 'terminal_local', ref: { type: 'pty_session', id: 'old' }, title: 'Terminal' });
    show(<terminalLocalRenderer.Live win={win} level="hot" active provideSnapshot={noSnapshot} />);
    await waitFor(() => expect(document.querySelector('[data-window-availability="unavailable"], [data-terminal-window]')).toBeTruthy());
    expect(term.attach).not.toHaveBeenCalled();
    expect(term.ports.list).not.toHaveBeenCalled();
    expect(read).toHaveBeenCalled();
  });

  it('waits for workspace registration of a newly created local shell before attaching', async () => {
    const { show, engine, qc } = mount();
    const { term } = localBridge();
    qc.setQueryData(terminalsKeys.sessions, { rows: [], available: true });
    const load = vi
      .spyOn(http, 'canvasFetch')
      .mockResolvedValueOnce(Response.json([]))
      .mockImplementation(async () => Response.json([local]));
    const spec = await terminalLocalRenderer.create!(undefined);
    const win = await engine.openWindow({ kind: 'terminal_local', ...spec });
    show(<terminalLocalRenderer.Live win={win} level="hot" active provideSnapshot={noSnapshot} />);
    await waitFor(() => expect(document.querySelector('[data-window-availability], [data-terminal-window]')).toBeTruthy());
    expect(term.attach).not.toHaveBeenCalled();
    expect(term.ports.list).not.toHaveBeenCalled();
    await waitFor(() => expect(term.attach).toHaveBeenCalledWith('pty'), { timeout: 2500 });
    expect(load).toHaveBeenCalledTimes(2);
    expect(term.ports.list).toHaveBeenCalledTimes(1);
  });

  it('filters local picker entries by creator even for the local operator', async () => {
    const { show, qc } = mount();
    localBridge();
    qc.setQueryData(terminalsKeys.sessions, {
      rows: [
        { ...local, created_by: 'other' },
        { ...local, id: 'no-creator', daemon_session_id: 'elsewhere', title: 'Unowned', created_by: undefined },
      ],
      available: true,
    });
    show(<WorkPage spaceId="space" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Sessions and computers' }));
    await waitFor(() => expect(qc.getQueryState(['terminals', 'work', 'team'])?.status).toBe('success'));
    expect(screen.queryByText(local.title)).toBeNull();
    expect(screen.queryByText('Unowned')).toBeNull();
  });

  it('closes a connected stream immediately when the workspace changes', async () => {
    const { show, engine } = mount();
    const { sockets, close } = monitorStream();
    const win = await engine.openWindow({ kind: 'terminal_cloud', ref: { type: 'exec_session', id: cloud.id }, title: 'Cloud terminal' });
    show(<terminalCloudRenderer.Live win={win} level="hot" active provideSnapshot={noSnapshot} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Connect' }));
    await waitFor(() => expect(sockets).toHaveLength(1));
    act(() => setWorkspaceId('another-team'));
    expect(close).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: 'Connect' })).toBeNull();
  });

  it.each([0, 17])('persists a confirmed cloud exit with code %i once and updates just that session', async (code) => {
    const { qc, keepAlive, receive } = await connectedCloudWindow();
    const ended = { ...cloud, status: 'exited', ended_reason: 'exit', exit_code: code, ended_at: '2026-01-01T12:00:00Z' };
    const patch = vi.spyOn(http, 'canvasFetch').mockResolvedValue(Response.json(ended));
    act(() => {
      receive({ type: 'exit', code });
      receive({ type: 'exit', code });
      receive({ type: 'close' });
    });
    expect(keepAlive).toHaveBeenLastCalledWith(false);
    expect(patch).toHaveBeenCalledTimes(1);
    expect(patch).toHaveBeenCalledWith('/api/v1/fos/terminals/sessions/session', {
      method: 'PATCH',
      body: JSON.stringify({ status: 'exited', ended_reason: 'exit', exit_code: code }),
    });
    await waitFor(() => expect(qc.getQueryData(terminalsKeys.sessions)).toEqual({ rows: [ended, local], available: true }));
    await waitFor(() => expect(document.querySelector('[data-transport="cloud"]')).toBeNull());
    expect(screen.getByText(TERM_COPY.ended)).toBeTruthy();
  });

  it.each(['no tmux', 'tmux retries exhausted'])('leaves the cloud session active on connection loss with %s', async (mode) => {
    const { qc, keepAlive, receive, sockets } = await connectedCloudWindow();
    const patch = vi.spyOn(http, 'canvasFetch').mockResolvedValue(Response.json({}));
    vi.useFakeTimers();
    try {
      if (mode === 'no tmux') {
        act(() => receive({ type: 'stdout', data: TERM_COPY.noTmux }));
      } else {
        for (const delay of RECONNECT_DELAYS) {
          act(() => receive({ type: 'close' }));
          await act(async () => {
            await vi.advanceTimersByTimeAsync(delay);
          });
        }
        expect(sockets).toHaveLength(RECONNECT_DELAYS.length + 1);
      }
      act(() => receive({ type: 'close' }));
      expect(keepAlive).toHaveBeenLastCalledWith(false);
      expect(patch).not.toHaveBeenCalled();
      expect(qc.getQueryData(terminalsKeys.sessions)).toEqual({ rows: [cloud, local], available: true });
    } finally {
      vi.useRealTimers();
    }
  });

  it('ignores a stale cloud exit event after a workspace switch', async () => {
    const { receive } = await connectedCloudWindow();
    const patch = vi.spyOn(http, 'canvasFetch').mockResolvedValue(Response.json({}));
    act(() => {
      setWorkspaceId('another-team');
      receive({ type: 'exit', code: 0 });
    });
    expect(patch).not.toHaveBeenCalled();
  });

  it('never applies a late cloud exit response to the next workspace', async () => {
    const { qc, receive } = await connectedCloudWindow();
    let finish!: (response: Response) => void;
    const patch = vi.spyOn(http, 'canvasFetch').mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    act(() => receive({ type: 'exit', code: 7 }));
    expect(patch).toHaveBeenCalledTimes(1);
    const incoming = { rows: [{ ...cloud, title: 'New workspace shell' }], available: true };
    act(() => {
      setWorkspaceId('another-team');
      qc.setQueryData(terminalsKeys.sessions, incoming);
    });
    await act(async () => {
      finish(Response.json({ ...cloud, status: 'exited', exit_code: 7 }));
    });
    expect(qc.getQueryData(terminalsKeys.sessions)).toEqual(incoming);
    expect(qc.getQueryState(terminalsKeys.sessions)?.isInvalidated).toBe(false);
  });

  it('an ended cloud session cannot reconnect to a shell', async () => {
    const { show, engine, qc } = mount();
    qc.setQueryData(terminalsKeys.sessions, { rows: [{ ...cloud, ended_at: '2026-01-01' }], available: true });
    const win = await engine.openWindow({ kind: 'terminal_cloud', ref: { type: 'exec_session', id: cloud.id }, title: 'Cloud terminal' });
    const socket = vi.fn();
    vi.stubGlobal('WebSocket', socket);
    show(<terminalCloudRenderer.Live win={win} level="hot" active provideSnapshot={noSnapshot} />);
    expect(await screen.findByText(/ended/i)).toBeTruthy();
    expect(socket).not.toHaveBeenCalled();
  });

  it('lists only the operator’s active workspace shells, docks without killing and reopens the same session', async () => {
    const { engine, qc, show } = mount();
    const { term, kill } = localBridge();
    qc.setQueryData(terminalsKeys.sessions, { rows: [local, { ...local, id: 'old', daemon_session_id: 'old', title: 'Old' }], available: true });
    show(<WorkPage spaceId="space" />);
    const toggle = await screen.findByRole('button', { name: 'Sessions and computers' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(toggle);
    const row = await screen.findByRole('button', { name: /Tasks/ });
    expect(screen.queryByText('Other team')).toBeNull();
    expect(screen.queryByText('Old')).toBeNull();
    fireEvent.click(row);
    await waitFor(() => expect(engine.windows()).toHaveLength(1));
    const first = engine.windows()[0]!;
    expect(first).toMatchObject({ kind: 'terminal_local', ref: { type: 'pty_session', id: 'pty' }, props: { session_ids: ['pty'] }, title: 'Terminal · This Mac' });
    await waitFor(() => expect(term.attach).toHaveBeenCalledWith('pty'));
    await act(async () => {
      await engine.setWindowState([first.id], 'docked', 'Close');
    });
    await waitFor(() => expect(term.detach).toHaveBeenCalledWith('pty'));
    fireEvent.click(row);
    await waitFor(() => expect(engine.getWindow(first.id)?.state).toBe('normal'));
    expect(engine.windows()).toHaveLength(1);
    expect(term.open).not.toHaveBeenCalled();
    expect(kill).not.toHaveBeenCalled();
  });

  it('opens a running VM and a sandbox by workspace ID and never reads local sessions for a non-operator', async () => {
    const { show, engine } = mount(false);
    const list = vi.fn();
    vi.stubGlobal('fos', { local: { pty: {}, fs: {} }, term: { open: vi.fn(), list } });
    show(<WorkPage spaceId="space" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Sessions and computers' }));
    fireEvent.click(await screen.findByRole('button', { name: /Build VM/ }));
    fireEvent.click(await screen.findByRole('button', { name: /Build sandbox/ }));
    await waitFor(() =>
      expect(engine.windows().map((w) => w.ref)).toEqual([
        { type: 'miosa_computer', id: 'vm' },
        { type: 'miosa_computer', id: 'sandbox' },
      ]),
    );
    expect(list).not.toHaveBeenCalled();
  });

  it('brings newly opened windows into view when the first free spot is offscreen', async () => {
    const { show, engine } = mount(false);
    await engine.openWindow({ kind: 'notes', ref: null, title: 'Notes', size: { w: 1200, h: 1000 } }, { x: 0, y: 0 });
    show(<WorkPage spaceId="space" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Sessions and computers' }));
    engine.camera.setViewport(1200, 800);
    fireEvent.click(await screen.findByRole('button', { name: /Build sandbox/ }));
    await waitFor(() => {
      const rect = engine.camera.rectToScreen(engine.windows()[1]!.rect);
      expect(rect.y).toBeGreaterThanOrEqual(0);
      expect(rect.y + rect.h).toBeLessThanOrEqual(800);
      expect(rect.x).toBeGreaterThanOrEqual(0);
      expect(rect.x + rect.w).toBeLessThanOrEqual(1200);
    });
  });

  it('dragging a cloud shell opens the linked session without starting the stream', async () => {
    const { show, engine } = mount(false);
    const socket = vi.fn();
    vi.stubGlobal('WebSocket', socket);
    show(<WorkPage spaceId="space" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Sessions and computers' }));
    const row = await screen.findByRole('button', { name: /Build shell/ });
    fireEvent.pointerDown(row, { pointerId: 3, button: 0, clientX: -20, clientY: 0 });
    fireEvent.pointerMove(row, { pointerId: 3, clientX: 0, clientY: 0 });
    expect(engine.stage?.querySelector('[data-canvas-ghost]')).toBeTruthy();
    fireEvent.pointerUp(document, { pointerId: 3, clientX: 0, clientY: 0 });
    await waitFor(() => expect(engine.windows()[0]).toMatchObject({ kind: 'terminal_cloud', ref: { type: 'exec_session', id: 'session' }, props: { session_ids: ['session'] } }));
    expect(socket).not.toHaveBeenCalled();
  });

  it('shows the offline state instead of offering cached remote resources as live', async () => {
    const { show } = mount(false);
    onlineManager.setOnline(false);
    show(<WorkPage spaceId="space" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Sessions and computers' }));
    expect(screen.getByText(/offline/i)).toBeTruthy();
    expect(screen.queryByText(vm.name)).toBeNull();
    expect(screen.queryByText(cloud.title)).toBeNull();
  });

  it('workspace changes hide the outgoing workspace catalog immediately', async () => {
    const { show } = mount(false);
    show(<WorkPage spaceId="space" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Sessions and computers' }));
    expect(await screen.findByText(vm.name)).toBeTruthy();
    act(() => setWorkspaceId('another-team'));
    expect(screen.queryByText(vm.name)).toBeNull();
    expect(screen.queryByText(cloud.title)).toBeNull();
  });

  it('an ordinary workspace member cannot use a saved window to open a cloud stream', async () => {
    const { show, engine, qc } = mount(false);
    qc.setQueryData(membersQuery.queryKey, [{ user_id: 'user', name: 'Member', role: 'member', status: 'active', joined_at: null }]);
    const win = await engine.openWindow({ kind: 'terminal_cloud', ref: { type: 'exec_session', id: cloud.id }, title: 'Cloud terminal' });
    show(<terminalCloudRenderer.Live win={win} level="hot" active provideSnapshot={noSnapshot} />);
    expect(await screen.findByText(/manager role/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Connect' })).toBeNull();
  });

  it('a disabled Compute module hides computers and cloud shells, including cached rows', async () => {
    const { show, qc } = mount(false);
    qc.setQueryData(MODULES_KEY, { compute: false });
    show(<WorkPage spaceId="space" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Sessions and computers' }));
    expect(screen.queryByText(vm.name)).toBeNull();
    expect(screen.queryByText(cloud.title)).toBeNull();
  });
});
