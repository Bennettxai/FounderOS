import * as React from 'react';
import { act, renderHook } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FOS_TOPICS, onFosEvent, parseFosEvent, startWorkspaceEvents, useWorkspaceEvents } from '@/api/events';
import { setWorkspaceId } from '@/api/workspace';
import { FakeEventSource, asEventSource } from './fake-event-source';

const event = (topic: string, extra: Record<string, unknown> = {}) => ({
  id: 12,
  topic,
  type: 'updated',
  subject_id: 's1',
  at: '2026-11-22T10:00:00Z',
  data: {},
  ...extra,
});

function seeded() {
  const qc = new QueryClient();
  qc.setQueryData(['connections'], []);
  qc.setQueryData(['connections', 'zernio'], {});
  qc.setQueryData(['agents'], []);
  return qc;
}
const invalidated = (qc: QueryClient, key: unknown[]) => qc.getQueryState(key)?.isInvalidated;

describe('parseFosEvent', () => {
  it('accepts the §6.5 shape and normalises numeric ids', () => {
    expect(parseFosEvent(JSON.stringify(event('studio')))).toMatchObject({ id: '12', topic: 'studio', type: 'updated' });
    expect(parseFosEvent(JSON.stringify(event('usage', { subject_id: null })))?.subject_id).toBeNull();
  });

  it('drops heartbeats, unknown topics and malformed payloads', () => {
    expect(parseFosEvent('')).toBeNull();
    expect(parseFosEvent('ping')).toBeNull();
    expect(parseFosEvent(JSON.stringify(event('weather')))).toBeNull();
    expect(parseFosEvent(JSON.stringify({ topic: 'agents' }))).toBeNull();
  });

  it('knows all 15 topics, canvas (2.2 C-82) and terminals (2.2 T-36) included', () => {
    expect(FOS_TOPICS).toHaveLength(15);
    expect(FOS_TOPICS).toContain('canvas');
    expect(FOS_TOPICS).toContain('terminals');
  });

  it('parses K7 terminal.status on the terminals topic', () => {
    const e = parseFosEvent(JSON.stringify(event('terminals', { type: 'terminal.status', data: { session_id: 'a', status: 'working', at: 1 } })));
    expect(e).toMatchObject({ topic: 'terminals', type: 'terminal.status', data: { session_id: 'a', status: 'working' } });
  });
});

describe('workspace event stream', () => {
  beforeEach(() => FakeEventSource.reset());
  afterEach(() => setWorkspaceId(null));

  it('invalidates the Query keys of the event topic only', async () => {
    const qc = seeded();
    const stop = startWorkspaceEvents(qc, 'ws-1', { EventSource: asEventSource, baseUrl: 'http://api.test' });
    const es = FakeEventSource.last();
    expect(es.url).toBe('http://api.test/api/v1/fos/events?workspace_id=ws-1');
    es.emit(event('connections'), { id: '12' });
    await vi.waitFor(() => expect(invalidated(qc, ['connections', 'zernio'])).toBe(true));
    expect(invalidated(qc, ['connections'])).toBe(true);
    expect(invalidated(qc, ['agents'])).toBe(false);
    stop();
    expect(es.readyState).toBe(FakeEventSource.CLOSED);
  });

  it('also handles events the server names by topic', async () => {
    const qc = seeded();
    startWorkspaceEvents(qc, 'ws-1', { EventSource: asEventSource, baseUrl: 'http://api.test' });
    FakeEventSource.last().emit(event('agents'), { event: 'agents', id: '13' });
    await vi.waitFor(() => expect(invalidated(qc, ['agents'])).toBe(true));
    expect(invalidated(qc, ['connections'])).toBe(false);
  });

  it('useWorkspaceEvents opens one stream per workspace and none without one', () => {
    vi.stubGlobal('EventSource', asEventSource);
    const qc = new QueryClient();
    const wrapper = ({ children }: { children: React.ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
    const { unmount } = renderHook(() => useWorkspaceEvents(), { wrapper });
    expect(FakeEventSource.instances).toHaveLength(0);

    act(() => setWorkspaceId('ws-a'));
    expect(FakeEventSource.instances).toHaveLength(1);
    const a = FakeEventSource.last();
    expect(a.params.get('workspace_id')).toBe('ws-a');

    act(() => setWorkspaceId('ws-b'));
    expect(a.readyState).toBe(FakeEventSource.CLOSED);
    expect(FakeEventSource.last().params.get('workspace_id')).toBe('ws-b');

    act(() => setWorkspaceId(null));
    expect(FakeEventSource.last().readyState).toBe(FakeEventSource.CLOSED);
    expect(FakeEventSource.instances).toHaveLength(2);
    unmount();
  });
});

describe('onFosEvent', () => {
  beforeEach(() => FakeEventSource.reset());

  it('calls a topic listener with the parsed event after its keys are invalidated, and only for its topic', async () => {
    const qc = seeded();
    const stop = startWorkspaceEvents(qc, 'ws-1', { EventSource: asEventSource, baseUrl: 'http://api.test' });
    const seen: { topic: string; invalidated: boolean | undefined }[] = [];
    const off = onFosEvent('connections', (e) => seen.push({ topic: e.topic, invalidated: invalidated(qc, ['connections']) }));
    FakeEventSource.last().emit(event('agents'), { id: '1' });
    FakeEventSource.last().emit(event('connections', { type: 'brain.learned', data: { total_new: 2 } }), { id: '2' });
    expect(seen).toEqual([{ topic: 'connections', invalidated: true }]);
    off();
    FakeEventSource.last().emit(event('connections'), { id: '3' });
    expect(seen).toHaveLength(1);
    stop();
  });

  it("one listener's error does not stop the others", () => {
    const qc = seeded();
    const stop = startWorkspaceEvents(qc, 'ws-1', { EventSource: asEventSource, baseUrl: 'http://api.test' });
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const calls: string[] = [];
    onFosEvent('brain', () => {
      calls.push('a');
      throw new Error('boom');
    });
    onFosEvent('brain', (e) => calls.push(`b:${e.type}`));
    FakeEventSource.last().emit(event('brain', { type: 'brain.learned' }), { id: '4' });
    expect(calls).toEqual(['a', 'b:brain.learned']);
    expect(err).toHaveBeenCalledTimes(1);
    err.mockRestore();
    stop();
  });

  it('stopping the stream clears every listener', () => {
    const qc = seeded();
    const stop = startWorkspaceEvents(qc, 'ws-1', { EventSource: asEventSource, baseUrl: 'http://api.test' });
    const calls: string[] = [];
    onFosEvent('brain', () => calls.push('old'));
    stop();
    startWorkspaceEvents(qc, 'ws-2', { EventSource: asEventSource, baseUrl: 'http://api.test' });
    FakeEventSource.last().emit(event('brain'), { id: '5' });
    expect(calls).toEqual([]);
  });
});
