import { QueryClient } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startWorkspaceEvents } from '@/api/events';
import { onStreamStatus, parseStatusEvent } from '@/modules/terminals/api';
import { FakeEventSource, asEventSource } from './fake-event-source';

// T-36 on the web side: the Terminals board takes K7's terminal.status from
// the workspace stream (the `terminals` topic), mapped from Go's session row
// to the card's daemon session id.

const rows = vi.hoisted(() => ({ list: [] as unknown[], calls: 0 }));
vi.mock('@/modules/work/http', () => ({
  canvasFetch: async (path: string) => {
    rows.calls++;
    if (path !== '/api/v1/fos/terminals/sessions') return new Response('null', { status: 404 });
    return new Response(JSON.stringify(rows.list), { status: 200, headers: { 'Content-Type': 'application/json' } });
  },
}));

const status = (session_id: string, s: string, id: string) => ({
  id,
  topic: 'terminals',
  type: 'terminal.status',
  subject_id: session_id,
  at: '2026-12-11T10:00:00Z',
  data: { session_id, status: s, at: 1 },
});

const flush = () => new Promise((r) => setTimeout(r, 0));

describe('terminal.status from the workspace stream', () => {
  beforeEach(() => {
    FakeEventSource.reset();
    rows.calls = 0;
    rows.list = [
      { id: 'go-1', daemon_session_id: 'daemon-1', status: 'idle' },
      { id: 'go-cloud', daemon_session_id: null, status: 'idle' },
    ];
  });
  afterEach(() => vi.restoreAllMocks());

  it('parses only terminal.status with a known status', () => {
    expect(parseStatusEvent('terminal.status', { session_id: 'a', status: 'needs_attention' })).toEqual({ sessionId: 'a', status: 'needs_attention' });
    expect(parseStatusEvent('terminal.status', { session_id: 'a', status: 'asleep' })).toBeNull();
    expect(parseStatusEvent('updated', { session_id: 'a', status: 'idle' })).toBeNull();
    expect(parseStatusEvent('terminal.status', null)).toBeNull();
  });

  it("moves the daemon session's card; a row with no daemon session and other topics move nothing", async () => {
    const qc = new QueryClient();
    const stop = startWorkspaceEvents(qc, 'ws-1', { EventSource: asEventSource, baseUrl: 'http://api.test' });
    const seen: { id: string; status: string }[] = [];
    const off = onStreamStatus(qc, (e) => seen.push(e));
    FakeEventSource.last().emit(status('go-1', 'working', '1'), { id: '1' });
    await flush();
    expect(seen).toEqual([{ id: 'daemon-1', status: 'working' }]);
    FakeEventSource.last().emit(status('go-cloud', 'working', '2'), { id: '2' });
    FakeEventSource.last().emit({ ...status('go-1', 'finished', '3'), topic: 'agents' }, { id: '3' });
    await flush();
    expect(seen).toHaveLength(1);
    // A session Go created after the last read: the event refetches the rows.
    rows.list.push({ id: 'go-2', daemon_session_id: 'daemon-2', status: 'idle' });
    FakeEventSource.last().emit(status('go-2', 'needs_attention', '4'), { id: '4' });
    await flush();
    expect(seen.at(-1)).toEqual({ id: 'daemon-2', status: 'needs_attention' });
    off();
    FakeEventSource.last().emit(status('go-1', 'idle', '5'), { id: '5' });
    await flush();
    expect(seen).toHaveLength(2);
    stop();
  });
});
