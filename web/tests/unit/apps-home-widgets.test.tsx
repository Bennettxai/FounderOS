import * as React from 'react';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setWorkspaceId } from '@/api/workspace';
import { defaultHomeWidgets, HOME_WIDGETS, offeredWidgets } from '@/modules/apps/widgets/map';

/**
 * P-19 and P-20 (P-apps.md §8): Home's widgets. Each body reads exactly
 * sections=<its name>; the first Work seed follows Home's prefs and order.
 */
const backend = vi.hoisted(() => {
  const ref = {
    calls: [] as URL[],
    answer: (_u: URL): Response => Response.json({}),
  };
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = input instanceof Request ? input : new Request(input, init);
    const u = new URL(req.url);
    ref.calls.push(u);
    return ref.answer(u);
  }) as typeof fetch;
  return ref;
});

const { HomeWidget } = await import('@/modules/apps/widgets/home-widgets');

function payload(sections: Record<string, unknown>) {
  return {
    as_of: '2026-12-11T10:00:00Z',
    sample: false,
    workspace: { name: 'Northwind', timezone: 'UTC', timezone_source: 'profile' },
    greeting: { name: 'Ada', part_of_day: 'morning' },
    sections,
    status_line: [],
    status_pills: [],
  };
}

/** The widget inside a query client and a router (the cards' Set up links are router links). */
function wrap(node: React.ReactNode) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createRouter({ routeTree: createRootRoute({ component: () => <>{node}</> }), history: createMemoryHistory({ initialEntries: ['/work'] }) });
  return render(
    <QueryClientProvider client={qc}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

describe('P-19: Home widget bodies', () => {
  beforeEach(() => {
    setWorkspaceId('ws-unit');
    backend.calls = [];
  });
  afterEach(() => {
    cleanup();
    setWorkspaceId(null);
  });

  for (const w of HOME_WIDGETS) {
    it(`${w.key} requests exactly sections=${w.section}`, async () => {
      backend.answer = () => Response.json(payload({}));
      const { unmount } = wrap(<HomeWidget widgetKey={w.key} />);
      await waitFor(() => expect(backend.calls.filter((u) => u.pathname === '/api/v1/fos/home')).toHaveLength(1));
      const call = backend.calls.find((u) => u.pathname === '/api/v1/fos/home')!;
      expect(call.searchParams.get('sections')).toBe(w.section);
      unmount();
    });
  }

  it('a section the API omits for this role says so', async () => {
    backend.answer = () => Response.json(payload({}));
    wrap(<HomeWidget widgetKey="home.revenue" />);
    expect((await screen.findByTestId('widget-not-for-role')).textContent).toContain('Not available for your role');
  });

  it('a section that is not set up keeps the card with its Set up link', async () => {
    backend.answer = () =>
      Response.json(payload({ computers: { state: 'not_configured', setup: { slug: 'miosa', href: '/connections#miosa' } } }));
    const { container } = wrap(<HomeWidget widgetKey="home.computers" />);
    await waitFor(() => expect(container.querySelector('[data-section="computers"]')).not.toBeNull());
    const card = container.querySelector('[data-section="computers"]')!;
    expect(card.getAttribute('data-state')).toBe('not_configured');
    expect(card.getAttribute('data-variant')).toBe('widget');
    expect(card.textContent).toContain('Not configured');
  });

  it('an unknown key is not available yet, with no request', async () => {
    backend.answer = () => Response.json(payload({}));
    wrap(<HomeWidget widgetKey="home.team" />);
    expect((await screen.findByTestId('widget-unknown')).textContent).toContain('Not available yet');
    expect(backend.calls.filter((u) => u.pathname === '/api/v1/fos/home')).toHaveLength(0);
  });
});

describe('P-20: the first Work seed', () => {
  const all = HOME_WIDGETS.map((w) => w.section);

  it('offers all 12 in Home order when nothing is hidden', () => {
    expect(defaultHomeWidgets({ hidden_cards: [] }, null).map((w) => w.section)).toEqual(all);
  });

  it('hiding outputs on Home leaves it out, and the order follows Home', () => {
    const seed = defaultHomeWidgets({ hidden_cards: ['outputs'] }, null).map((w) => w.section);
    expect(seed).not.toContain('outputs');
    expect(seed).toEqual(all.filter((s) => s !== 'outputs'));
  });

  it('only the sections the member saw on Home (the server already filters by role)', () => {
    const seen = { spend: {}, done_today: {}, revenue: {} } as never;
    expect(defaultHomeWidgets({ hidden_cards: [] }, seen).map((w) => w.section)).toEqual(['revenue', 'done_today', 'spend']);
    expect(defaultHomeWidgets(undefined, ['kpis', 'checklist']).map((w) => w.section)).toEqual(['kpis', 'checklist']);
  });

  it("C's Add menu is offered only the widgets the member's payload carries", () => {
    expect(offeredWidgets({ spend: {} } as never).map((w) => w.key)).toEqual(['home.spend']);
  });
});
