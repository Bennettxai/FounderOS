import * as React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setWorkspaceId } from '@/api/workspace';
import type { AppearancePrefs } from '@/lib/appearance-model';
import { useAppearanceSync, type AppearanceStore, type FosAppearance } from '@/lib/appearance-sync';

// W03-07: the server copy is applied only when it differs from what is on
// screen, compared field by field after normalising. An equal copy used to
// call setPrefs anyway, and the new object made the provider run a Ground
// Shift over every element on each load and sign-in (research 05 §1.6).

const ctx = vi.hoisted(() => ({
  prefs: { ground: 'grey', accent: 'ice', transparency: 'auto', motion: 'auto' } as AppearancePrefs,
  setPrefs: (() => undefined) as (p: Partial<AppearancePrefs>) => void,
}));
vi.mock('@/components/ui/appearance', () => ({ useAppearance: () => ctx }));

function Sync({ store }: { store: AppearanceStore }) {
  useAppearanceSync(store);
  return null;
}

async function mountWith(server: FosAppearance, prefs: AppearancePrefs) {
  setWorkspaceId('ws-unit');
  ctx.prefs = prefs;
  const setPrefs = vi.fn();
  ctx.setPrefs = setPrefs;
  const store: AppearanceStore = { load: vi.fn(async () => server), save: vi.fn(async () => undefined) };
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(React.createElement(QueryClientProvider, { client: qc }, React.createElement(Sync, { store })));
  await act(async () => {
    await vi.waitFor(() => expect(store.load).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 20));
  });
  return { setPrefs, store };
}

const GREY: AppearancePrefs = { ground: 'grey', accent: 'ice', transparency: 'auto', motion: 'auto' };

describe('useAppearanceSync (W03-07)', () => {
  afterEach(() => {
    cleanup();
    setWorkspaceId(null);
    vi.clearAllMocks();
  });

  it('asks for the server copy only once a workspace is chosen (the route answers 400 without one)', async () => {
    setWorkspaceId(null);
    ctx.prefs = GREY;
    ctx.setPrefs = vi.fn();
    const store: AppearanceStore = { load: vi.fn(async () => ({ ground: 'grey', accent: 'ice', transparency: 'auto', motion: 'auto' }) as FosAppearance), save: vi.fn(async () => undefined) };
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(React.createElement(QueryClientProvider, { client: qc }, React.createElement(Sync, { store })));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });
    expect(store.load).not.toHaveBeenCalled();
    await act(async () => setWorkspaceId('ws-unit'));
    await vi.waitFor(() => expect(store.load).toHaveBeenCalledTimes(1));
  });

  it('an equal server copy makes 0 setPrefs calls', async () => {
    const { setPrefs } = await mountWith({ ground: 'grey', accent: 'ice', transparency: 'auto', motion: 'auto' }, GREY);
    expect(setPrefs).toHaveBeenCalledTimes(0);
  });

  it('equal after normalising (system is auto) is still equal: 0 calls', async () => {
    const { setPrefs } = await mountWith({ ground: 'system', accent: 'ice', transparency: 'auto', motion: 'auto' }, { ...GREY, ground: 'auto' });
    expect(setPrefs).toHaveBeenCalledTimes(0);
  });

  it('a different server copy makes 1 call, with the server copy', async () => {
    const { setPrefs } = await mountWith({ ground: 'white', accent: 'ice', transparency: 'auto', motion: 'auto' }, GREY);
    expect(setPrefs).toHaveBeenCalledTimes(1);
    expect(setPrefs).toHaveBeenCalledWith({ ground: 'white', accent: 'ice', transparency: 'auto', motion: 'auto' });
  });

  it('one field different (the accent) is a change: 1 call', async () => {
    const { setPrefs } = await mountWith({ ground: 'grey', accent: 'ember', transparency: 'auto', motion: 'auto' }, GREY);
    expect(setPrefs).toHaveBeenCalledTimes(1);
  });

  it('an equal copy saves nothing back either', async () => {
    const { store } = await mountWith({ ground: 'grey', accent: 'ice', transparency: 'auto', motion: 'auto' }, GREY);
    expect(store.save).not.toHaveBeenCalled();
  });
});
