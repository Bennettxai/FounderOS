import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sse, wsUrl, type SseMessage } from '@/api/stream';
import { setWorkspaceId } from '@/api/workspace';
import { FakeEventSource, asEventSource } from './fake-event-source';

const BASE = 'http://api.test';
const opts = { baseUrl: BASE, EventSource: asEventSource, retry: { initialMs: 100, maxMs: 400 } };

describe('sse()', () => {
  beforeEach(() => {
    FakeEventSource.reset();
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    setWorkspaceId(null);
  });

  it('opens with credentials and the workspace in the query', () => {
    setWorkspaceId('ws-1');
    sse('/api/v1/fos/events', () => {}, opts);
    const es = FakeEventSource.last();
    expect(es.withCredentials).toBe(true);
    expect(es.url.startsWith(`${BASE}/api/v1/fos/events?`)).toBe(true);
    expect(es.params.get('workspace_id')).toBe('ws-1');
    expect(es.params.has('last_event_id')).toBe(false);
  });

  it('delivers unnamed and named events with their ids', () => {
    const got: SseMessage[] = [];
    sse('/s', (m) => got.push(m), { ...opts, events: ['agents'] });
    const es = FakeEventSource.last();
    es.emit('one', { id: '1' });
    es.emit('two', { id: '2', event: 'agents' });
    es.emit('ignored', { id: '3', event: 'not-listened' });
    expect(got).toEqual([
      { id: '1', event: 'message', data: 'one' },
      { id: '2', event: 'agents', data: 'two' },
    ]);
  });

  it('leaves transient errors to the browser, which resends Last-Event-ID itself', () => {
    sse('/s', () => {}, opts);
    FakeEventSource.last().fail(false);
    vi.advanceTimersByTime(10_000);
    expect(FakeEventSource.instances).toHaveLength(1);
  });

  it('reopens a closed stream with backoff, resuming from the last id seen', () => {
    const onError = vi.fn();
    const h = sse('/s', () => {}, { ...opts, onError });
    const first = FakeEventSource.last();
    first.open();
    first.emit('x', { id: '41' });
    first.emit('y', { id: '42' });
    first.fail(true);
    expect(onError).toHaveBeenLastCalledWith({ closed: true, retryInMs: 100 });
    vi.advanceTimersByTime(99);
    expect(FakeEventSource.instances).toHaveLength(1);
    vi.advanceTimersByTime(1);
    const second = FakeEventSource.last();
    expect(second).not.toBe(first);
    expect(second.params.get('last_event_id')).toBe('42');
    expect(h.lastEventId()).toBe('42');

    // backoff doubles up to the cap while the stream keeps failing
    second.fail(true);
    expect(onError).toHaveBeenLastCalledWith({ closed: true, retryInMs: 200 });
    vi.advanceTimersByTime(200);
    FakeEventSource.last().fail(true);
    expect(onError).toHaveBeenLastCalledWith({ closed: true, retryInMs: 400 });
    vi.advanceTimersByTime(400);
    FakeEventSource.last().fail(true);
    expect(onError).toHaveBeenLastCalledWith({ closed: true, retryInMs: 400 });

    // and resets once a connection opens
    vi.advanceTimersByTime(400);
    FakeEventSource.last().open();
    FakeEventSource.last().fail(true);
    expect(onError).toHaveBeenLastCalledWith({ closed: true, retryInMs: 100 });
  });

  it('starts from a given lastEventId', () => {
    sse('/s', () => {}, { ...opts, lastEventId: '7' });
    expect(FakeEventSource.last().params.get('last_event_id')).toBe('7');
  });

  it('close() stops the stream and any pending reconnect', () => {
    const h = sse('/s', () => {}, opts);
    const es = FakeEventSource.last();
    es.fail(true);
    h.close();
    vi.advanceTimersByTime(10_000);
    expect(FakeEventSource.instances).toHaveLength(1);
    expect(es.readyState).toBe(FakeEventSource.CLOSED);
  });
});

describe('wsUrl()', () => {
  afterEach(() => setWorkspaceId(null));

  it('switches the scheme and carries the workspace', () => {
    setWorkspaceId('ws-9');
    expect(wsUrl('/api/v1/fos/term', { baseUrl: 'http://api.test' })).toBe('ws://api.test/api/v1/fos/term?workspace_id=ws-9');
    expect(wsUrl('/x', { baseUrl: 'https://api.test', workspaceId: null, query: { a: '1' } })).toBe('wss://api.test/x?a=1');
  });
});
