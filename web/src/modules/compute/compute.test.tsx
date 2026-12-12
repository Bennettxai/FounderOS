import { act, cleanup, render, renderHook, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@/components/ui/tooltip';
import * as computeApi from './api';
import type { Picker, PickerOption, Viewer } from './api';
import { fmtBurn, fmtRate, statusTone, toPickerComputer, ttlLeft } from './format';
import { useViewer } from './hooks';
import { ComputerPickerField } from './picker';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('fmtRate (GladOS fmtRate parity, M06 §6.7)', () => {
  it('is absent when the rate is unknown, never 0', () => {
    expect(fmtRate(null)).toBeNull();
    expect(fmtRate(undefined)).toBeNull();
    expect(fmtBurn(null)).toBeNull();
  });
  it('says under $0.01/h below 1 credit', () => {
    expect(fmtRate(0.4)).toBe('under $0.01/h');
    expect(fmtRate(0)).toBe('under $0.01/h');
  });
  it('shows credits and dollars at 1 credit = 1 cent, or the override', () => {
    expect(fmtRate(8)).toBe('8 credits/h (about $0.08/h)');
    expect(fmtRate(125)).toBe('125 credits/h (about $1.25/h)');
    expect(fmtRate(12, 2)).toBe('6 credits/h (about $0.12/h)');
  });
  it('words status and time to live', () => {
    expect(statusTone('running')).toBe('ok');
    expect(statusTone('error')).toBe('err');
    expect(statusTone('offline')).toBe('warn');
    const now = Date.parse('2026-11-22T10:00:00Z');
    expect(ttlLeft('2026-11-22T11:30:00Z', now)).toBe('1 h 30 min left');
    expect(ttlLeft('2026-11-22T09:00:00Z', now)).toBe('Expired');
    expect(ttlLeft(null, now)).toBeNull();
  });
});

const opt = (o: Partial<PickerOption>): PickerOption => ({
  id: 'x',
  name: 'x',
  kind: 'miosa_sandbox',
  status: 'running',
  status_text: 'Running',
  rate_text: 'Rate not given',
  takes_work: true,
  reason: null,
  caps: [],
  ...o,
});

describe('toPickerComputer (§3.6 to the library block)', () => {
  it('keeps a known rate as the cost and an unknown one out of it', () => {
    expect(toPickerComputer(opt({ rate_text: '8 credits/h (about $0.08/h)' })).cost).toBe('8 credits/h (about $0.08/h)');
    const unknown = toPickerComputer(opt({}));
    expect(unknown.cost).toBeNull();
    expect(unknown.detail).toContain('Rate not given');
  });
  it('maps kinds and says why a machine takes no work', () => {
    const mac = toPickerComputer(opt({ kind: 'own_machine', status: 'offline', rate_text: 'Your Mac, no FounderOS charge', takes_work: false, reason: 'Offline 2 h' }));
    expect(mac).toMatchObject({ kind: 'mac', status: 'stopped', cost: 'Your Mac, no FounderOS charge', detail: 'Offline 2 h' });
    expect(toPickerComputer(opt({ status: 'making' })).status).toBe('starting');
    expect(toPickerComputer(opt({ id: 'any', kind: null, status: null, name: 'Any free machine' })).kind).toBe('server');
  });
});

describe('useViewer (§6.3)', () => {
  it('renews the link at renew_at and swaps it in', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const base = Date.now();
    let n = 0;
    const spy = vi.spyOn(computeApi, 'fetchViewer').mockImplementation(async () => {
      n++;
      const v: Viewer = { url: `https://d.miosa.ai/embed?n=${n}`, host: 'd.miosa.ai', expires_at: new Date(base + 70_000).toISOString(), renew_at: new Date(Date.now() + 40_000).toISOString() };
      return v;
    });
    const { result } = renderHook(() => useViewer('c1', true));
    await waitFor(() => expect(result.current.state).toBe('ready'));
    expect(result.current.state === 'ready' && result.current.viewer.url).toContain('n=1');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(41_000);
    });
    await waitFor(() => expect(result.current.state === 'ready' && result.current.viewer.url).toContain('n=2'));
    expect(spy).toHaveBeenCalledTimes(2);
  });
  it('stays idle and fetches nothing while the computer isn’t running', () => {
    const spy = vi.spyOn(computeApi, 'fetchViewer');
    const { result } = renderHook(() => useViewer('c1', false));
    expect(result.current.state).toBe('idle');
    expect(spy).not.toHaveBeenCalled();
  });
});

function withRouter(ui: ReactNode, data: Picker) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  qc.setQueryData(computeApi.computeKeys.picker({ for: 'studio' }), data);
  const router = createRouter({ routeTree: createRootRoute({ component: () => <>{ui}</> }), history: createMemoryHistory({ initialEntries: ['/'] }) });
  return render(
    <QueryClientProvider client={qc}>
      <TooltipProvider>
        <RouterProvider router={router} />
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

describe('ComputerPickerField (M06-U06)', () => {
  it('lists Any free machine first, honest rates and the reasons', async () => {
    withRouter(<ComputerPickerField value={null} onValueChange={() => {}} params={{ for: 'studio' }} />, {
      source: { state: 'fake', read_at: null, setup: null },
      options: [
        opt({ id: 'any', name: 'Any free machine', kind: null, status: null, rate_text: '', status_text: '' }),
        opt({ id: 'm1', name: 'Edit Mac', kind: 'own_machine', status: 'offline', rate_text: 'Your Mac, no FounderOS charge', takes_work: false, reason: 'Offline 2 h' }),
        opt({ id: 's1', name: 'Render box', rate_text: '8 credits/h (about $0.08/h)' }),
        opt({ id: 's2', name: 'Unrated box' }),
      ],
    });
    const radios = await screen.findAllByRole('radio');
    expect(radios).toHaveLength(4);
    expect(screen.getByText('Any free machine')).toBeTruthy();
    expect(screen.getByText('Your Mac, no FounderOS charge')).toBeTruthy();
    expect(screen.getByText('Offline 2 h')).toBeTruthy();
    expect(screen.getByText('8 credits/h (about $0.08/h)')).toBeTruthy();
    expect(screen.queryByText('$0.00')).toBeNull();
  });
  it('with cloud not set up shows Macs only plus a Set up link', async () => {
    withRouter(<ComputerPickerField value={null} onValueChange={() => {}} params={{ for: 'studio' }} />, {
      source: { state: 'not_set_up', read_at: null, setup: '/x' },
      options: [opt({ id: 'any', name: 'Any free machine', kind: null, status: null }), opt({ id: 'm1', name: 'Mac', kind: 'own_machine', rate_text: 'Your Mac, no FounderOS charge' })],
    });
    expect(await screen.findByText('Not set up')).toBeTruthy();
    const link = document.querySelector('a[data-setup-slug="miosa"]');
    expect(link?.getAttribute('href')).toContain('#miosa');
  });
  it('with no machines offers Add a Mac', async () => {
    withRouter(<ComputerPickerField value={null} onValueChange={() => {}} params={{ for: 'studio' }} />, {
      source: { state: 'fake', read_at: null, setup: null },
      options: [opt({ id: 'any', name: 'Any free machine', kind: null, status: null })],
    });
    expect(await screen.findByTestId('picker-empty')).toBeTruthy();
    expect(screen.getByText('Add a Mac')).toBeTruthy();
  });
});
