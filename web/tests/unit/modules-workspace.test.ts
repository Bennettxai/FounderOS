import * as React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setWorkspaceId } from '@/api/workspace';
import { useModuleStates } from '@/lib/modules';

function Probe() {
  useModuleStates();
  return null;
}

afterEach(() => {
  cleanup();
  setWorkspaceId(null);
  vi.restoreAllMocks();
});

describe('useModuleStates', () => {
  it('asks for module states only once a workspace is chosen', async () => {
    setWorkspaceId(null);
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(JSON.stringify({ items: [] }), { status: 200, headers: { 'content-type': 'application/json' } }));
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(React.createElement(QueryClientProvider, { client: qc }, React.createElement(Probe)));
    await new Promise((r) => setTimeout(r, 50));
    const modulesCalls = () => fetchSpy.mock.calls.filter(([u]) => String(u instanceof Request ? u.url : u).includes('/fos/settings/modules')).length;
    expect(modulesCalls()).toBe(0);
    await act(async () => setWorkspaceId('ws-unit'));
    await vi.waitFor(() => expect(modulesCalls()).toBe(1));
  });
});
