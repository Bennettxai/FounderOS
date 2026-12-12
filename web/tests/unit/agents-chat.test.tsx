import * as React from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setWorkspaceId } from '@/api/workspace';
import type { Message } from '@/modules/agents/api';
import { SCREEN_SUMMARY_CAP, TRUNCATION_MARKER, capSummary, getScreenContext, screenBody, setScreenContext, useScreenContext } from '@/modules/agents/screen-context';
import { emptyThread, loadMessages, orderThreads, orderedMessages, reduceThread, splitCode, type StreamEvent } from '@/modules/agents/thread-state';
import { registerToolRenderer, toolRenderer } from '@/modules/agents/tool-renderers';
import { useThread } from '@/modules/agents/use-thread';
import { FakeEventSource, asEventSource } from './fake-event-source';

// M05 web: screen context, the stream reducer, thread ordering, tool renderers.

// The typed client captures fetch when it's created: install ours first.
const backend = vi.hoisted(() => {
  const ref: { answer: (path: string) => Response } = { answer: () => Response.json({ error: 'page not found' }, { status: 404 }) };
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = input instanceof Request ? input : new Request(input, init);
    return ref.answer(new URL(req.url).pathname);
  }) as typeof fetch;
  return ref;
});

const msg = (seq: number, extra: Partial<Message> = {}): Message => ({
  id: `m${seq}`,
  thread_id: 't1',
  seq,
  role: 'user',
  author_user_id: 'u1',
  agent_id: null,
  run_id: null,
  content: `message ${seq}`,
  parts: [],
  routed_agent_id: null,
  route_reason: null,
  route_note: null,
  screen_context: null,
  status: 'sent',
  error_code: null,
  error_message: null,
  edited_at: null,
  created_at: `2026-11-22T10:00:0${seq}Z`,
  ...extra,
});

describe('useScreenContext', () => {
  afterEach(() => setScreenContext(null));

  it('caps the summary at 4,000 characters with a truncation marker', () => {
    expect(capSummary('short')).toBe('short');
    const long = 'x'.repeat(5000);
    const capped = capSummary(long);
    expect(capped).toHaveLength(SCREEN_SUMMARY_CAP);
    expect(capped.endsWith(TRUNCATION_MARKER)).toBe(true);
    expect(capSummary('y'.repeat(SCREEN_SUMMARY_CAP))).toHaveLength(SCREEN_SUMMARY_CAP);
  });

  it('registers the route context while mounted, keeps 4 quick actions, and clears on unmount', () => {
    const actions = Array.from({ length: 6 }, (_, i) => ({ label: `A${i}`, prompt: `p${i}` }));
    const { unmount } = renderHook(() => useScreenContext({ title: 'Studio', summary: 'z'.repeat(4100), selectedIds: ['e1'], quickActions: actions }, '/studio'));
    const ctx = getScreenContext();
    expect(ctx?.route).toBe('/studio');
    expect(ctx?.summary).toHaveLength(SCREEN_SUMMARY_CAP);
    expect(ctx?.quickActions).toHaveLength(4);
    expect(screenBody(ctx, { route: '/studio', title: 'x' })).toEqual({ route: '/studio', title: 'Studio', selected_ids: ['e1'], summary: ctx?.summary });
    unmount();
    expect(getScreenContext()).toBeNull();
  });

  it('falls back to the bare route when the screen registered nothing', () => {
    expect(screenBody(null, { route: '/usage', title: 'Usage' })).toEqual({ route: '/usage', title: 'Usage', selected_ids: [], summary: '' });
    setScreenContext({ route: '/studio', title: 'Studio' });
    expect(screenBody(getScreenContext(), { route: '/usage', title: 'Usage' }).title).toBe('Usage');
  });
});

describe('the thread stream reducer', () => {
  const run = (events: StreamEvent[], start = emptyThread) => events.reduce(reduceThread, start);

  it('folds a turn in event order: tokens stream, the reply replaces them', () => {
    let s = run([
      { id: '1.1', event: 'message.created', data: msg(1) },
      { id: '1.2', event: 'run.started', data: { run_id: 'r1', agent_id: 'a1', message_id: 'm2', routed_to: { agent_id: 'a1', name: 'Ada', reason: 'mention', note: null } } },
      { id: '1.3', event: 'token', data: { run_id: 'r1', message_id: 'm2', text: 'Hel' } },
      { id: '1.4', event: 'token', data: { run_id: 'r1', message_id: 'm2', text: 'lo' } },
    ]);
    expect(s.live.r1!.text).toBe('Hello');
    expect(s.live.r1!.routed?.name).toBe('Ada');
    s = run([{ id: '1.5', event: 'tool.call', data: { run_id: 'r1', step: 1, tool: 'agents_x', args_summary: 'q: y' } }], s);
    expect(s.live.r1!.calling?.tool).toBe('agents_x');
    s = run([{ id: '1.6', event: 'tool.result', data: { run_id: 'r1', step: 1, tool: 'agents_x', status: 'ok', summary: 'done', links: [] } }], s);
    expect(s.live.r1!.calling).toBeNull();
    s = run(
      [
        { id: '2.1', event: 'message.done', data: msg(2, { id: 'm2', role: 'assistant', content: 'Hello', status: 'done', run_id: 'r1' }) },
        { id: '2.2', event: 'run.done', data: { run_id: 'r1', status: 'done', steps: 1, usage: { tokens_in: 1, tokens_out: 1, cost_cents: 0 } } },
      ],
      s,
    );
    expect(s.live).toEqual({});
    expect(orderedMessages(s).map((m) => m.id)).toEqual(['m1', 'm2']);
    expect(s.lastEventId).toBe('2.2');
  });

  it('merges a resume snapshot without doubling the text', () => {
    let s = run([
      { id: '3.1', event: 'run.started', data: { run_id: 'r2', agent_id: 'a1', message_id: 'm9', routed_to: null } },
      { id: '3.2', event: 'token', data: { run_id: 'r2', message_id: 'm9', text: 'one ' } },
    ]);
    // Reconnect: the snapshot is the whole text so far.
    s = run([{ id: '', event: 'snapshot', data: { run_id: 'r2', message_id: 'm9', agent_id: 'a1', text_so_far: 'one two ', steps: [] } }], s);
    expect(s.live.r2!.text).toBe('one two ');
    s = run([{ id: '3.4', event: 'token', data: { run_id: 'r2', message_id: 'm9', text: 'three' } }], s);
    expect(s.live.r2!.text).toBe('one two three');
    // A snapshot for a reply already persisted is ignored.
    const done = loadMessages(emptyThread, [msg(9, { id: 'm9', role: 'assistant', status: 'done' })]);
    expect(run([{ id: '', event: 'snapshot', data: { run_id: 'r2', message_id: 'm9', text_so_far: 'x', steps: [] } }], done).live).toEqual({});
  });

  it('keeps a run error and never lets a stale copy replace a finished message', () => {
    let s = run([
      { id: '4.1', event: 'run.started', data: { run_id: 'r3', agent_id: 'a1', message_id: 'm4', routed_to: null } },
      { id: '4.2', event: 'run.error', data: { run_id: 'r3', code: 'upstream_failed', message: 'The model failed', ref: 'r3' } },
    ]);
    expect(s.live).toEqual({});
    expect(s.errors.r3?.message).toBe('The model failed');
    s = loadMessages(s, [msg(5, { role: 'assistant', status: 'done', content: 'final' })]);
    s = loadMessages(s, [msg(5, { role: 'assistant', status: 'streaming', content: 'fin' })]);
    expect(s.messages.m5!.content).toBe('final');
  });

  it('orders thread lists: team first, then newest', () => {
    const t = (id: string, kind: 'team' | 'direct', at: string | null) => ({ id, kind, last_message_at: at }) as never;
    expect(orderThreads([t('d1', 'direct', '2026-11-20T00:00:00Z'), t('team', 'team', null), t('d2', 'direct', '2026-11-22T00:00:00Z'), t('d3', 'direct', null)]).map((x: { id: string }) => x.id)).toEqual([
      'team',
      'd2',
      'd1',
      'd3',
    ]);
  });

  it('splits fenced code out of a reply', () => {
    expect(splitCode('Run this:\n```bash\nls -la\n```\ndone')).toEqual([
      { kind: 'text', text: 'Run this:\n' },
      { kind: 'code', code: 'ls -la\n', language: 'bash' },
      { kind: 'text', text: '\ndone' },
    ]);
  });
});

describe('registerToolRenderer (R4)', () => {
  it('registers a module card for a tool and unregisters it', () => {
    const Card = () => <div>card</div>;
    const off = registerToolRenderer('studio_find_edits', Card);
    expect(toolRenderer('studio_find_edits')).toBe(Card);
    off();
    expect(toolRenderer('studio_find_edits')).toBeUndefined();
    expect(() => registerToolRenderer('Bad Name', Card)).toThrow();
  });
});

describe('useThread', () => {
  beforeEach(() => {
    FakeEventSource.reset();
    setWorkspaceId('ws-unit');
  });
  afterEach(() => setWorkspaceId(null));

  it('loads the page, then streams from the latest seq', async () => {
    backend.answer = (path) => (path === '/api/v1/fos/threads/t1/messages' ? Response.json({ items: [msg(1), msg(2)], next_cursor: null }) : Response.json({}, { status: 404 }));
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: React.ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
    const { result } = renderHook(() => useThread('t1', { EventSource: asEventSource }), { wrapper });
    await waitFor(() => expect(result.current.messages).toHaveLength(2));
    const es = FakeEventSource.last();
    expect(es.url).toContain('/api/v1/fos/threads/t1/stream');
    expect(es.params.get('last_event_id')).toBe('2.0');
    expect(es.params.get('workspace_id')).toBe('ws-unit');
    act(() => {
      es.emit({ run_id: 'r1', agent_id: 'a1', message_id: 'm3', routed_to: null }, { event: 'run.started', id: '2.1' });
      es.emit({ run_id: 'r1', message_id: 'm3', text: 'hi' }, { event: 'token', id: '2.2' });
    });
    expect(result.current.live[0]?.text).toBe('hi');
  });
});
