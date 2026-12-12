import * as React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setWorkspaceId } from '@/api/workspace';

/**
 * P-08 and P-09 (P-apps.md §3), rendered: the drawer is a non-modal kit
 * Sheet (no scrim), lists rows in order with Coming later disabled, focuses
 * search, filters, and shows Not configured with a Set up link.
 */
const backend = vi.hoisted(() => {
  const ref = { calls: [] as string[], answer: (_p: string): Response => Response.json({}) };
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = input instanceof Request ? input : new Request(input, init);
    const p = new URL(req.url).pathname;
    ref.calls.push(`${req.method} ${p}`);
    return ref.answer(p);
  }) as typeof fetch;
  return ref;
});

const { AppsDrawer } = await import('@/modules/apps/drawer');

const DIR = join(__dirname, '../../../desktop/backend-go/internal/founderos/modules/manifests');
const MODULES = readdirSync(DIR)
  .map((f) => JSON.parse(readFileSync(join(DIR, f), 'utf8')))
  .sort((a, b) => a.order - b.order)
  .map(({ x_fos: _x, ...m }) => ({ ...m, available: m.id === 'contentlab' ? 'needs_setup' : 'yes' }));

function renderDrawer() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createRouter({ routeTree: createRootRoute({ component: () => <AppsDrawer open onOpenChange={() => undefined} /> }), history: createMemoryHistory({ initialEntries: ['/work'] }) });
  return render(
    <QueryClientProvider client={qc}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  setWorkspaceId('ws-unit');
  backend.calls = [];
  backend.answer = (p) => {
    if (p === '/api/v1/fos/modules') return Response.json({ v: 1.1, modules: MODULES });
    if (p === '/api/v1/fos/apps/state') return Response.json({ landing: 'work', pins: [] });
    return Response.json({ error: 'page not found' }, { status: 404 });
  };
});
afterEach(() => {
  cleanup();
  setWorkspaceId(null);
});

describe('the Apps drawer, rendered', () => {
  it('is non-modal (no scrim), focuses search, and lists the rows then Coming later', async () => {
    renderDrawer();
    const drawer = await screen.findByTestId('apps-drawer');
    expect(document.querySelector('.glass-scrim')).toBeNull();
    await waitFor(() => expect(drawer.querySelectorAll('[data-app-row]').length).toBe(17));
    const ids = [...drawer.querySelectorAll('[data-app-row]')].map((e) => e.getAttribute('data-app-row'));
    expect(ids.slice(-2)).toEqual(['whatsapp', 'user_module']);
    expect(ids[0]).toBe('home');
    expect(document.activeElement).toBe(screen.getByTestId('apps-search'));
    expect(drawer.querySelector('[data-group="Coming later"] h3')?.textContent).toBe('Coming later');
  });

  it('search filters, and an empty result says so', async () => {
    renderDrawer();
    const drawer = await screen.findByTestId('apps-drawer');
    await waitFor(() => expect(drawer.querySelectorAll('[data-app-row]').length).toBe(17));
    fireEvent.change(screen.getByTestId('apps-search'), { target: { value: 'fun' } });
    expect([...drawer.querySelectorAll('[data-app-row]')].map((e) => e.getAttribute('data-app-row'))).toEqual(['funnel']);
    fireEvent.change(screen.getByTestId('apps-search'), { target: { value: 'zzz' } });
    expect(screen.getByTestId('apps-empty').textContent).toContain("No app called 'zzz'");
  });

  it('Not configured has a Set up link; reserved rows have no enabled control', async () => {
    renderDrawer();
    const drawer = await screen.findByTestId('apps-drawer');
    await waitFor(() => expect(drawer.querySelector('[data-app-row="contentlab"]')).not.toBeNull());
    const lab = drawer.querySelector('[data-app-row="contentlab"]')!;
    expect(lab.textContent).toContain('Not configured');
    expect(lab.querySelector('[data-setup-slug="contentlab"]')?.getAttribute('href')).toMatch(/\/connections#contentlab$/);
    for (const id of ['whatsapp', 'user_module']) {
      const row = drawer.querySelector(`[data-app-row="${id}"]`)!;
      expect(row.querySelectorAll('button:not([disabled]), a')).toHaveLength(0);
      expect(row.textContent).toContain('Not available yet');
    }
  });
});
