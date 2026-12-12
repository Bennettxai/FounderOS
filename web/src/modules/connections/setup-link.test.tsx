import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, createRootRoute, createRoute, createRouter, Outlet, RouterProvider } from '@tanstack/react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CATALOGUE, CONNECTABLE_SLUGS, CONNECTION_ALIASES, CONNECTION_SLUGS } from '@/api/catalog.gen';
import { TooltipProvider } from '@/components/ui/tooltip';
import { connectionKeys, type ConnectionList, type Entry } from './api';
import { boardSections, cardAction, fieldPlaceholder, lastCheckLine, lettermark, safeReturn, sourceLine, summaryLine } from './model';
import { ConnectionBadge, connectionStatus, resolveSlug, setupHrefFor, SetupLink, useConnection } from './public';

afterEach(cleanup);

describe('setupHrefFor (M10 §5.6)', () => {
  it('builds /connections#<slug> after alias resolution', () => {
    expect(setupHrefFor('zernio')).toBe('/connections#zernio');
    expect(setupHrefFor('anthropic')).toBe('/connections#llm');
    expect(setupHrefFor('openai_compat')).toBe('/connections#llm');
    expect(setupHrefFor('GHL')).toBe('/connections#gohighlevel');
    for (const [alias, slug] of Object.entries(CONNECTION_ALIASES)) expect(setupHrefFor(alias)).toBe(`/connections#${slug}`);
  });

  it('keeps a safe return path and drops any other', () => {
    expect(setupHrefFor('stripe', { returnTo: '/studio' })).toBe('/connections?return=%2Fstudio#stripe');
    expect(setupHrefFor('stripe', { returnTo: '//evil.example' })).toBe('/connections#stripe');
    expect(setupHrefFor('stripe', { returnTo: 'https://evil.example' })).toBe('/connections#stripe');
    expect(safeReturn('/lab/ideas?x=1')).toBe('/lab/ideas?x=1');
    expect(safeReturn('/a#b')).toBeUndefined();
    expect(safeReturn(3)).toBeUndefined();
  });

  it('gives /connections for an unknown slug and warns in dev', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(setupHrefFor('nope')).toBe('/connections');
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('unknown connection slug "nope"'));
  });

  it('every slug in the generated catalogue resolves to itself', () => {
    expect(CONNECTION_SLUGS).toHaveLength(69);
    expect(CONNECTABLE_SLUGS).toHaveLength(21);
    for (const s of CONNECTION_SLUGS) expect(resolveSlug(s)).toBe(s);
    expect(resolveSlug('instagram')).toBeNull();
  });
});

describe('connectionStatus, the only wording', () => {
  it('matches the Go labels and tones exactly (derive parity)', () => {
    expect(connectionStatus('live')).toEqual({ label: 'Live', tone: 'ok' });
    expect(connectionStatus('key_saved')).toEqual({ label: 'Key saved', tone: 'warn' });
    expect(connectionStatus('error')).toEqual({ label: 'Error', tone: 'err' });
    expect(connectionStatus('not_set_up')).toEqual({ label: 'Not set up', tone: 'off' });
  });

  it('never says Connected', () => {
    for (const s of ['live', 'key_saved', 'error', 'not_set_up'] as const) expect(connectionStatus(s).label).not.toMatch(/connected/i);
  });
});

describe('the board model', () => {
  const entry = (slug: string, over: Partial<Entry> = {}): Entry => {
    const c = CATALOGUE.find((e) => e.slug === slug)!;
    return {
      slug, name: c.name, tagline: c.tagline, category: c.category, kind: c.kind, scope: c.scope, popular: c.popular,
      state: 'not_set_up', label: 'Not set up', tone: 'off', usable: false, fake: false, detail: '', checked_at: null, source: null,
      capabilities: [], setup_href: `/connections#${slug}`, ...over,
    };
  };

  it('puts each entry in exactly one section', () => {
    const items = CATALOGUE.map((c) => entry(c.slug, c.slug === 'attio' ? { state: 'key_saved' } : c.slug === 'stripe' ? { state: 'error' } : {}));
    const s = boardSections(items);
    expect(s.core.map((e) => e.slug)).toEqual(['optimalengine', 'miosa', 'contentlab', 'llm']);
    expect(s.yours.map((e) => e.slug).sort()).toEqual(['attio', 'stripe']);
    expect(s.popular.every((e) => e.popular && e.state === 'not_set_up' && e.kind !== 'catalogue')).toBe(true);
    const all = [...s.core, ...s.yours, ...s.popular, ...s.byCategory.flatMap((c) => c.items)].map((e) => e.slug);
    expect(new Set(all).size).toBe(69);
    expect(all).toHaveLength(69);
    expect(s.byCategory.every((c) => c.items.length > 0 && c.category !== 'Core')).toBe(true);
  });

  it('picks the card action by kind and state', () => {
    expect(cardAction({ kind: 'service', state: 'not_set_up' })).toBe('Set up');
    expect(cardAction({ kind: 'service', state: 'key_saved' })).toBe('Test');
    expect(cardAction({ kind: 'oauth', state: 'not_set_up' })).toBe('Connect');
    expect(cardAction({ kind: 'oauth', state: 'error' })).toBe('Reconnect');
    expect(cardAction({ kind: 'catalogue', state: 'not_set_up' })).toBeNull();
  });

  it('words fields, sources, checks and the summary', () => {
    expect(fieldPlaceholder({ set: true, last4: 'a1b2' })).toBe('Saved, ends a1b2');
    expect(fieldPlaceholder({ set: true, last4: null })).toBe('Saved');
    expect(fieldPlaceholder({ set: false, last4: null })).toBe('Not saved');
    expect(sourceLine('workspace')).toBe('Workspace key');
    expect(sourceLine('install')).toBe('Set by the install');
    expect(sourceLine('user', 'b***@domain.com')).toBe('Signed in as b***@domain.com');
    expect(sourceLine(null)).toBeNull();
    const now = Date.parse('2026-11-22T10:02:00Z');
    expect(lastCheckLine('2026-11-22T10:00:00Z', 184, now)).toBe('Checked 2 min ago in 184 ms');
    expect(summaryLine({ live: 12, key_saved: 3, error: 1, not_set_up: 53 })).toBe('12 live · 3 key saved · 1 error · 53 not set up');
    // A state no service is in is left out; live always shows.
    expect(summaryLine({ live: 12, key_saved: 0, error: 0, not_set_up: 0 })).toBe('12 live');
    expect(summaryLine({ live: 0, key_saved: 0, error: 1, not_set_up: 68 })).toBe('0 live · 1 error · 68 not set up');
    expect(lettermark('Content Lab engine')).toBe('CL');
    expect(lettermark('Stripe')).toBe('ST');
  });
});

function renderWithRouter(ui: () => React.ReactNode, qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  const root = createRootRoute({ component: () => <Outlet /> });
  const index = createRoute({ getParentRoute: () => root, path: '/', component: () => <>{ui()}</> });
  const conn = createRoute({ getParentRoute: () => root, path: '/connections', component: () => null });
  const router = createRouter({ routeTree: root.addChildren([index, conn]), history: createMemoryHistory({ initialEntries: ['/'] }) });
  render(
    <QueryClientProvider client={qc}>
      <TooltipProvider>
        <RouterProvider router={router} />
      </TooltipProvider>
    </QueryClientProvider>,
  );
  return qc;
}

describe('<SetupLink> and useConnection', () => {
  it('renders the library outline button as a link to setupHrefFor', async () => {
    renderWithRouter(() => (
      <>
        <SetupLink slug="anthropic" hint="ANTHROPIC_API_KEY is not set" />
        <SetupLink slug="zernio" label="Connect Zernio" returnTo="/studio" />
      </>
    ));
    const a = (await screen.findByText('Set up')).closest('a')!;
    expect(a.getAttribute('href')).toBe('/connections#llm');
    expect(a.getAttribute('data-setup-slug')).toBe('llm');
    expect(a.getAttribute('data-slot')).toBe('button');
    const b = screen.getByText('Connect Zernio').closest('a')!;
    expect(b.getAttribute('href')).toMatch(/^\/connections\?return=%2Fstudio#zernio$/);
  });

  it('reads one cached GET /connections and is never usable before it answers', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
    const list: ConnectionList = {
      items: [
        { slug: 'stripe', name: 'Stripe', tagline: '', category: 'Finance', kind: 'service', scope: 'workspace_or_install', popular: true, state: 'key_saved', label: 'Key saved', tone: 'warn', usable: true, fake: true, detail: 'A fake is answering.', checked_at: null, source: 'install', capabilities: [], setup_href: '/connections#stripe' },
      ],
      summary: { live: 0, key_saved: 1, error: 0, not_set_up: 68, connectable: 21, fakes: ['stripe'] },
      next_cursor: null,
    };
    qc.setQueryData(connectionKeys.list, list);
    const seen: ReturnType<typeof useConnection>[] = [];
    function Probe() {
      const c = useConnection('payments');
      seen.push(c);
      return (
        <>
          <span data-testid="state">{c.state}</span>
          <ConnectionBadge slug="stripe" />
        </>
      );
    }
    renderWithRouter(() => <Probe />, qc);
    await waitFor(() => expect(screen.getByTestId('state').textContent).toBe('key_saved'));
    const last = seen.at(-1)!;
    expect(last).toMatchObject({ usable: true, fake: true, href: '/connections#stripe', isLoading: false });
    expect(screen.getByText('Key saved')).toBeTruthy();
    expect(screen.getByText('Fake')).toBeTruthy();
  });

  it('an entry missing from the list reads Not set up', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
    qc.setQueryData(connectionKeys.list, { items: [], summary: { live: 0, key_saved: 0, error: 0, not_set_up: 69, connectable: 21, fakes: [] }, next_cursor: null });
    function Probe() {
      const c = useConnection('gmail');
      return <span data-testid="c">{`${c.state} ${c.usable}`}</span>;
    }
    renderWithRouter(() => <Probe />, qc);
    await waitFor(() => expect(screen.getByTestId('c').textContent).toBe('not_set_up false'));
  });
});
