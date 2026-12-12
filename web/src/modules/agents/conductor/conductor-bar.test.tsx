import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@/components/ui/tooltip';
import { ConductorBar, focusConductorComposer } from './conductor-bar';
import { conductorContextKey, findConductor } from './thread';

/**
 * A-01 (2.2 A §3.1): the conductor bar's basic chat, in the component with
 * a fake API and a fake thread stream. It opens the caller's conductor
 * thread for the space (context_key "space:<id>"), sends, streams the reply
 * in above the composer, stops a run, expands to M05's thread view, and
 * C's `/` reaches its composer. The whole bar on /work is
 * web/tests/e2e/conductor-bar.spec.ts once C's frame (C-66) lands.
 */

afterEach(() => cleanup());

// openapi-fetch keeps the fetch it finds when the API client is made (at
// import), so the fake goes in before any import and forwards to each
// test's handler.
const net = vi.hoisted(() => {
  const h: { impl: ((input: RequestInfo | URL, init?: RequestInit) => Promise<Response>) | null } = { impl: null };
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    if (!h.impl) return Promise.reject(new Error('no fake API in this test'));
    return h.impl(input, init);
  }) as typeof fetch;
  return h;
});

const SPACE = '7b0e7a4e-5a43-4b8e-9d7e-0c2a3b4c5d6e';
const NOW = '2026-12-11T10:00:00Z';
const CONDUCTOR = { id: 'agent-conductor', slug: 'conductor', name: 'Conductor', role: 'Routes the team thread', builtin: true };

type Call = { method: string; path: string; body: unknown };

function fakeApi(opts: { configured?: boolean } = {}) {
  const calls: Call[] = [];
  const thread = {
    id: 'th-cond',
    kind: 'direct',
    agent: { id: CONDUCTOR.id, slug: 'conductor', name: 'Conductor', state: 'active', builtin_key: 'conductor' },
    owner_user_id: 'u-me',
    context_key: conductorContextKey(SPACE),
    title: 'Conductor',
    memory_enabled: false,
    message_count: 0,
    created_at: NOW,
    updated_at: NOW,
  };
  const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
  const fetchFn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = input instanceof Request ? input : new Request(String(input), init);
    const url = new URL(req.url);
    const text = req.method === 'GET' ? '' : await req.text();
    const body = text ? JSON.parse(text) : null;
    calls.push({ method: req.method, path: url.pathname, body });
    const key = `${req.method} ${url.pathname.replace(/^.*\/api\/v1/, '')}`;
    if (key === 'GET /auth/csrf') return json({ csrf_token: 'tok' });
    if (key === 'GET /fos/agents') return json({ items: [{ ...CONDUCTOR, slug: 'ada', id: 'agent-ada', name: 'Ada', builtin: false }, CONDUCTOR], next_cursor: null });
    if (key === 'GET /fos/threads/context')
      return json(
        opts.configured === false
          ? { model: { state: 'not_set_up', provider: null, model: null, fake: false } }
          : { model: { state: 'live', provider: 'stub', model: 'stub', fake: true } },
      );
    if (key === 'POST /fos/threads') return json(thread);
    if (key === `GET /fos/threads/${thread.id}/messages`) return json({ items: [], next_cursor: null });
    if (key === `POST /fos/threads/${thread.id}/messages`)
      return json(
        {
          message: { id: 'm-user', thread_id: thread.id, seq: 1, role: 'user', content: (body as { content: string }).content, parts: [], author_user_id: 'u-me', agent_id: null, run_id: null, status: 'done', created_at: NOW },
          run_id: 'run-1',
        },
        202,
      );
    if (key === `POST /fos/threads/${thread.id}/runs/run-1/cancel`) return json({ id: 'run-1', status: 'cancelled' });
    return json({}, 200);
  });
  return { calls, fetchFn, thread };
}

// A stand-in EventSource: the test pushes the thread's stream events.
class FakeES {
  static all: FakeES[] = [];
  url: string;
  readyState = 1;
  listeners = new Map<string, Set<(e: MessageEvent) => void>>();
  onerror: ((e: Event) => void) | null = null;
  onopen: ((e: Event) => void) | null = null;
  constructor(url: string) {
    this.url = url;
    FakeES.all.push(this);
  }
  addEventListener(name: string, cb: (e: MessageEvent) => void) {
    if (!this.listeners.has(name)) this.listeners.set(name, new Set());
    this.listeners.get(name)!.add(cb);
  }
  removeEventListener(name: string, cb: (e: MessageEvent) => void) {
    this.listeners.get(name)?.delete(cb);
  }
  close() {
    this.readyState = 2;
  }
  emit(event: string, id: string, data: unknown) {
    for (const cb of this.listeners.get(event) ?? []) cb(new MessageEvent(event, { data: JSON.stringify(data), lastEventId: id }));
  }
}

function mount(ui: ReactNode) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createRouter({ routeTree: createRootRoute({ component: () => <>{ui}</> }), history: createMemoryHistory({ initialEntries: ['/work'] }) });
  return render(
    <QueryClientProvider client={qc}>
      <TooltipProvider>
        <RouterProvider router={router} />
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

function setup(opts: { configured?: boolean } = {}) {
  const api = fakeApi(opts);
  FakeES.all = [];
  net.impl = api.fetchFn;
  vi.stubGlobal('EventSource', FakeES as unknown as typeof EventSource);
  return api;
}

const threadStream = () => FakeES.all.find((s) => s.url.includes('/threads/th-cond/stream'));

describe('conductor thread (A-01)', () => {
  it('the key is "space:<id>" and the Conductor is the built-in, never an agent named conductor', () => {
    expect(conductorContextKey(SPACE)).toBe(`space:${SPACE}`);
    expect(findConductor([{ ...CONDUCTOR, builtin: false } as never])).toBeNull();
    expect(findConductor([CONDUCTOR as never])?.id).toBe(CONDUCTOR.id);
  });
});

describe('<ConductorBar> (A-01)', () => {
  it('opens the caller\'s conductor thread for the space, sends, and streams the reply in', async () => {
    const api = setup();
    mount(<ConductorBar spaceId={SPACE} />);
    const box = await screen.findByRole('textbox', { name: 'Message the Conductor' });
    const open = api.calls.find((c) => c.method === 'POST' && c.path.endsWith('/fos/threads'));
    expect(open?.body).toEqual({ kind: 'direct', agent_id: CONDUCTOR.id, context_key: `space:${SPACE}` });
    await waitFor(() => expect(threadStream()).toBeTruthy());

    fireEvent.change(box, { target: { value: 'What needs me today?' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => expect(api.calls.some((c) => c.method === 'POST' && c.path.endsWith('/threads/th-cond/messages'))).toBe(true));
    const sent = api.calls.find((c) => c.method === 'POST' && c.path.endsWith('/threads/th-cond/messages'))!.body as { content: string };
    expect(sent.content).toBe('What needs me today?');

    const es = threadStream()!;
    act(() => {
      es.emit('run.started', '1.1', { run_id: 'run-1', agent_id: CONDUCTOR.id, message_id: 'm-reply', model: 'stub' });
      es.emit('token', '1.2', { run_id: 'run-1', message_id: 'm-reply', text: 'stub reply:' });
    });
    const streaming = await screen.findByTestId('conductor-reply');
    expect(streaming.getAttribute('data-status')).toBe('streaming');
    expect(streaming.textContent).toContain('stub reply:');
    act(() => es.emit('token', '1.3', { run_id: 'run-1', message_id: 'm-reply', text: ' two things' }));
    expect(screen.getByTestId('conductor-reply').textContent).toContain('stub reply: two things');
    expect(screen.getByTestId('conductor-stop')).toBeTruthy();

    act(() => {
      es.emit('message.done', '2.0', { id: 'm-reply', thread_id: 'th-cond', seq: 2, role: 'assistant', content: 'stub reply: two things', parts: [], author_user_id: null, agent_id: CONDUCTOR.id, run_id: 'run-1', status: 'done', created_at: NOW });
      es.emit('run.done', '2.1', { run_id: 'run-1' });
    });
    await waitFor(() => expect(screen.getByTestId('conductor-reply').getAttribute('data-status')).toBe('done'));
    expect(screen.getByTestId('conductor-reply').textContent).toContain('stub reply: two things');
    expect(screen.queryByTestId('conductor-stop')).toBeNull();
  });

  it('Stop cancels the running reply', async () => {
    const api = setup();
    mount(<ConductorBar spaceId={SPACE} />);
    await screen.findByRole('textbox', { name: 'Message the Conductor' });
    await waitFor(() => expect(threadStream()).toBeTruthy());
    act(() => threadStream()!.emit('run.started', '1.1', { run_id: 'run-1', agent_id: CONDUCTOR.id, message_id: 'm-reply', model: 'stub' }));
    fireEvent.click(await screen.findByTestId('conductor-stop'));
    await waitFor(() => expect(api.calls.some((c) => c.method === 'POST' && c.path.endsWith('/threads/th-cond/runs/run-1/cancel'))).toBe(true));
  });

  it('expands to the whole thread in the thread view, with one composer on screen, and collapses back', async () => {
    setup();
    mount(<ConductorBar spaceId={SPACE} />);
    await screen.findByRole('textbox', { name: 'Message the Conductor' });
    fireEvent.click(screen.getByRole('button', { name: 'Expand to the conductor thread' }));
    const view = await screen.findByTestId('agent-thread');
    expect(view.getAttribute('data-thread')).toBe('th-cond');
    expect(screen.getByTestId('conductor-bar').getAttribute('data-expanded')).toBe('true');
    expect(screen.queryByRole('textbox', { name: 'Message the Conductor' })).toBeNull();
    expect(screen.getAllByRole('textbox')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Collapse the conductor thread' }));
    expect(await screen.findByRole('textbox', { name: 'Message the Conductor' })).toBeTruthy();
  });

  it("C's `/` focuses the composer; nothing to focus without a bar", async () => {
    expect(focusConductorComposer()).toBe(false);
    setup();
    mount(<ConductorBar spaceId={SPACE} />);
    const box = await screen.findByRole('textbox', { name: 'Message the Conductor' });
    expect(focusConductorComposer()).toBe(true);
    expect(document.activeElement).toBe(box);
  });

  it('without a model it says Not set up with a Set up link, and the composer is disabled and unfocusable', async () => {
    const api = setup({ configured: false });
    mount(<ConductorBar spaceId={SPACE} />);
    expect(await screen.findByTestId('chat-not-configured')).toBeTruthy();
    const box = screen.getByRole('textbox', { name: 'Message the Conductor' }) as HTMLTextAreaElement;
    expect(box.disabled).toBe(true);
    expect(focusConductorComposer()).toBe(false);
    expect(api.calls.some((c) => c.method === 'POST' && c.path.endsWith('/messages'))).toBe(false);
  });

  it('opens nothing until C gives it a space', async () => {
    const api = setup();
    mount(<ConductorBar spaceId={null} />);
    await screen.findByTestId('conductor-bar');
    await new Promise((r) => setTimeout(r, 50));
    expect(api.calls.some((c) => c.method === 'POST' && c.path.endsWith('/fos/threads'))).toBe(false);
  });
});
