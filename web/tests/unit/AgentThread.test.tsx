import * as React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setWorkspaceId } from '@/api/workspace';

// M05-U03: <AgentThread agentId contextKey> opens the caller's direct thread
// for that context once and reuses it.

const calls = vi.hoisted(() => {
  const list: { method: string; path: string; body: unknown }[] = [];
  const threads = new Map<string, string>();
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = input instanceof Request ? input : new Request(input, init);
    const url = new URL(req.url);
    const body = req.method === 'POST' ? await req.json().catch(() => null) : null;
    list.push({ method: req.method, path: url.pathname, body });
    if (url.pathname === '/api/v1/auth/csrf') return Response.json({ csrf_token: 'unit-csrf' });
    if (req.method === 'POST' && url.pathname === '/api/v1/fos/threads') {
      const b = body as { agent_id: string; context_key?: string };
      const key = `${b.agent_id}/${b.context_key ?? ''}`;
      const existing = threads.get(key);
      const id = existing ?? `thread-${threads.size + 1}`;
      threads.set(key, id);
      return Response.json(
        { id, kind: 'direct', agent: { id: b.agent_id, slug: 'studio', name: 'Studio', state: 'active', builtin_key: 'studio' }, owner_user_id: 'u1', context_key: b.context_key ?? null, title: 'Studio', memory_enabled: true, message_count: 0, last_message_at: null, last_committed_seq: 0, archived_at: null, created_at: '2026-11-22T10:00:00Z', preview: '', last_role: null },
        { status: existing ? 200 : 201 },
      );
    }
    return Response.json({ error: 'page not found' }, { status: 404 });
  }) as typeof fetch;
  return list;
});

vi.mock('@/modules/agents/thread-view', () => ({
  ThreadView: ({ thread }: { thread: { id: string; context_key: string | null } }) => (
    <div data-testid="thread-view" data-thread={thread.id}>
      {thread.context_key}
    </div>
  ),
}));

import { AgentThread } from '@/modules/agents/agent-thread';

describe('<AgentThread>', () => {
  beforeEach(() => setWorkspaceId('ws-unit'));
  afterEach(() => setWorkspaceId(null));

  it('opens by agentId and contextKey, and reuses the thread', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrap = (node: React.ReactNode) => <QueryClientProvider client={qc}>{node}</QueryClientProvider>;
    const first = render(wrap(<AgentThread agentId="agent-studio" contextKey="studio:t:abc" />));
    await waitFor(() => expect(screen.getByTestId('thread-view').dataset.thread).toBe('thread-1'));
    const posts = () => calls.filter((c) => c.method === 'POST' && c.path === '/api/v1/fos/threads');
    expect(posts()).toHaveLength(1);
    expect(posts()[0]!.body).toEqual({ kind: 'direct', agent_id: 'agent-studio', context_key: 'studio:t:abc' });
    first.unmount();

    // Mounting again in the same app reuses the open thread (no second create).
    render(wrap(<AgentThread agentId="agent-studio" contextKey="studio:t:abc" />));
    await waitFor(() => expect(screen.getByTestId('thread-view').dataset.thread).toBe('thread-1'));
    expect(posts()).toHaveLength(1);

    // A fresh app (a reload) asks the server, which answers the same thread.
    const qc2 = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc2}>
        <div data-testid="fresh">
          <AgentThread agentId="agent-studio" contextKey="studio:t:abc" />
        </div>
      </QueryClientProvider>,
    );
    await waitFor(() => expect(posts()).toHaveLength(2));
    await waitFor(() => expect(screen.getByTestId('fresh').querySelector('[data-testid="thread-view"]')?.getAttribute('data-thread')).toBe('thread-1'));

    // Another context key is another thread.
    render(wrap(<AgentThread agentId="agent-studio" contextKey="studio:t:other" />));
    await waitFor(() => expect(screen.getAllByTestId('thread-view').some((el) => el.dataset.thread === 'thread-2')).toBe(true));
  });
});
