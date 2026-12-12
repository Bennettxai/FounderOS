import * as React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Providers } from '@/app/providers';
import { createQueryClient } from '@/app/query-client';
import { setWorkspaceId } from '@/api/workspace';
import { asEventSource, FakeEventSource } from './fake-event-source';
import { backendFetch, createBackend, type Backend } from './mock-backend';

/**
 * P-12 (P-apps.md §6): the module window renderer. One router per window
 * over a memory history (two Funnel windows hold different paths), the root
 * renders only the outlet (no sidebar inside a window), a throw stops only
 * that window, props.path follows navigation 500 ms after the last change,
 * and a link out of the module opens elsewhere.
 */
const backend = vi.hoisted(() => {
  const ref: { current: Backend | null; fetch: typeof fetch | null } = { current: null, fetch: null };
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => ref.fetch!(input, init)) as typeof fetch;
  return ref;
});

const { ModuleWindowLive, WindowBoundary, PATH_SYNC_MS } = await import('@/modules/apps/window/module-window');
const { appsKeys } = await import('@/modules/apps/api');
const { readFileSync, readdirSync } = await import('node:fs');
const { join } = await import('node:path');

const DIR = join(__dirname, '../../../desktop/backend-go/internal/founderos/modules/manifests');
const MODULES = readdirSync(DIR).map((f) => {
  const { x_fos: _x, ...m } = JSON.parse(readFileSync(join(DIR, f), 'utf8'));
  return { ...m, available: 'yes' };
});

const win = (id: string, refId: string, path: string) => ({ id, kind: 'module', ref: { type: 'module_page', id: refId }, title: refId, props: { path } });

function renderWindows(node: React.ReactNode) {
  const qc = createQueryClient();
  qc.setQueryData(appsKeys.modules, { v: 1.1, modules: MODULES });
  return render(<Providers queryClient={qc}>{node}</Providers>);
}

beforeEach(() => {
  backend.current = createBackend();
  backend.fetch = backendFetch(backend.current);
  vi.stubGlobal('EventSource', asEventSource);
  FakeEventSource.reset();
  setWorkspaceId('ws-unit');
});

afterEach(() => {
  cleanup();
  setWorkspaceId(null);
});

describe('P-12: module windows', () => {
  it('two Funnel windows hold different paths, with no frame or sidebar inside', async () => {
    const { container } = renderWindows(
      <>
        <ModuleWindowLive win={win('w1', 'funnel:overview', '/funnel')} level="hot" active />
        <ModuleWindowLive win={win('w2', 'funnel:journeys', '/funnel/journeys')} level="hot" active={false} />
      </>,
    );
    await waitFor(() => expect(container.querySelectorAll('[data-module="funnel"]').length).toBeGreaterThanOrEqual(2));
    const w1 = container.querySelector('[data-window-id="w1"]')!;
    const w2 = container.querySelector('[data-window-id="w2"]')!;
    expect(w1.getAttribute('data-window-path')).toBe('/funnel');
    expect(w2.getAttribute('data-window-path')).toBe('/funnel/journeys');
    expect(container.querySelector('[data-slot="sidebar"]')).toBeNull();
    expect(container.querySelector('[data-window-id] [data-testid="chat-dock-toggle"]')).toBeNull();
  });

  it('a page that throws shows "This window stopped" and its sibling still renders', async () => {
    const Boom = () => {
      throw new Error('boom');
    };
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const reload = vi.fn();
    render(
      <>
        <WindowBoundary onReload={reload}>
          <Boom />
        </WindowBoundary>
        <WindowBoundary onReload={() => undefined}>
          <p>sibling window</p>
        </WindowBoundary>
      </>,
    );
    expect(screen.getByTestId('window-stopped').textContent).toContain('This window stopped');
    expect(screen.getByText('sibling window')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Reload/ }));
    expect(reload).toHaveBeenCalledTimes(1);
    spy.mockRestore();
  });

  it('props.path follows navigation inside the module, 500 ms after it settles; a link out opens elsewhere', async () => {
    const onPath = vi.fn();
    const onElsewhere = vi.fn();
    const { container } = renderWindows(<ModuleWindowLive win={win('w3', 'funnel:overview', '/funnel')} level="hot" active onPath={onPath} onElsewhere={onElsewhere} />);
    await waitFor(() => expect(container.querySelector('[data-window-id="w3"] [data-module="funnel"]')).not.toBeNull());
    const inside = container.querySelector<HTMLAnchorElement>('[data-window-id="w3"] a[href="/funnel/journeys"]');
    expect(inside, 'the Funnel tabs link to Journeys').not.toBeNull();
    fireEvent.click(inside!);
    await waitFor(() => expect(container.querySelector('[data-window-id="w3"]')!.getAttribute('data-window-path')).toBe('/funnel/journeys'));
    expect(onPath).not.toHaveBeenCalled();
    await act(() => new Promise((r) => setTimeout(r, PATH_SYNC_MS + 100)));
    expect(onPath).toHaveBeenCalledWith('/funnel/journeys');

    const out = [...container.querySelectorAll<HTMLAnchorElement>('[data-window-id="w3"] a[href]')].find((a) => !a.getAttribute('href')!.startsWith('/funnel'));
    if (out) {
      fireEvent.click(out);
      await waitFor(() => expect(onElsewhere).toHaveBeenCalled());
      expect(container.querySelector('[data-window-id="w3"]')!.getAttribute('data-window-path')).toBe('/funnel/journeys');
    }
  });

  it('B5: a window with no path, `/` or /work opens its module page, never Work', async () => {
    const { container } = renderWindows(
      <>
        <ModuleWindowLive win={win('w4', 'funnel:overview', '')} level="hot" active={false} />
        <ModuleWindowLive win={win('w5', 'funnel:journeys', '/')} level="hot" active={false} />
        <ModuleWindowLive win={win('w6', 'funnel:overview', '/work')} level="hot" active={false} />
        <ModuleWindowLive win={win('w7', 'funnel:overview', '/work/01900000-0000-7000-8000-000000000001')} level="hot" active={false} />
      </>,
    );
    await waitFor(() => expect(container.querySelectorAll('[data-module="funnel"]').length).toBeGreaterThanOrEqual(4));
    const path = (id: string) => container.querySelector(`[data-window-id="${id}"]`)!.getAttribute('data-window-path');
    expect([path('w4'), path('w5'), path('w6'), path('w7')]).toEqual(['/funnel', '/funnel/journeys', '/funnel', '/funnel']);
    expect(container.querySelector('[data-canvas-stage]')).toBeNull();
  });

  it('B5: a window whose ref names no module page keeps a module path, else says so and starts no router', async () => {
    const { container } = renderWindows(
      <>
        <ModuleWindowLive win={win('w8', 'nope:nothing', '')} level="hot" active={false} />
        <ModuleWindowLive win={win('w9', 'nope:nothing', '/work')} level="hot" active={false} />
        <ModuleWindowLive win={win('w10', 'funnel:nothing', '/funnel/journeys')} level="hot" active={false} />
      </>,
    );
    await waitFor(() => expect(container.querySelectorAll('[data-testid="window-no-page"]').length).toBe(2));
    expect(container.querySelector('[data-window-id="w8"] [data-testid="window-no-page"]')).not.toBeNull();
    expect(container.querySelector('[data-window-id="w9"] [data-testid="window-no-page"]')).not.toBeNull();
    await waitFor(() => expect(container.querySelector('[data-window-id="w10"] [data-module="funnel"]')).not.toBeNull());
    expect(container.querySelector('[data-canvas-stage]')).toBeNull();
  });
});
