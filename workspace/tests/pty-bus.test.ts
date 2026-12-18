import { describe, expect, test } from 'vitest';
import type { PtyExitInfo } from '../src/shared/channels';
import { createPtyBus } from '../src/renderer/terminal/pty-bus';

function fakeApi() {
  let dataCb: ((id: string, data: string) => void) | null = null;
  let exitCb: ((id: string, info: PtyExitInfo) => void) | null = null;
  let unsubscribed = 0;
  return {
    api: {
      onData: (cb: (id: string, data: string) => void) => ((dataCb = cb), () => void unsubscribed++),
      onExit: (cb: (id: string, info: PtyExitInfo) => void) => ((exitCb = cb), () => void unsubscribed++),
    },
    data: (id: string, d: string) => dataCb!(id, d),
    exit: (id: string, info: PtyExitInfo) => exitCb!(id, info),
    unsubscribed: () => unsubscribed,
  };
}

function sink() {
  const got: string[] = [];
  const exits: PtyExitInfo[] = [];
  return { got, exits, handlers: { data: (d: string) => got.push(d), exit: (i: PtyExitInfo) => exits.push(i) } };
}

describe('createPtyBus', () => {
  test('routes each session its own output', () => {
    const f = fakeApi();
    const bus = createPtyBus(f.api);
    const a = sink();
    const b = sink();
    bus.attach('pty-1', a.handlers);
    bus.attach('pty-2', b.handlers);
    f.data('pty-1', 'one');
    f.data('pty-2', 'two');
    expect(a.got).toEqual(['one']);
    expect(b.got).toEqual(['two']);
  });

  test('output that arrives before the pane attaches is kept, then replayed in order', () => {
    const f = fakeApi();
    const bus = createPtyBus(f.api);
    f.data('pty-1', 'Last login');
    f.data('pty-1', ' ~ %');
    f.exit('pty-1', { exitCode: 0, signal: null });
    const a = sink();
    bus.attach('pty-1', a.handlers);
    expect(a.got).toEqual(['Last login', ' ~ %']);
    expect(a.exits).toEqual([{ exitCode: 0, signal: null }]);
  });

  test('after detach, a closed session no longer buffers', () => {
    const f = fakeApi();
    const bus = createPtyBus(f.api);
    const a = sink();
    const detach = bus.attach('pty-1', a.handlers);
    detach();
    f.data('pty-1', 'late');
    const again = sink();
    bus.attach('pty-1', again.handlers);
    expect(again.got).toEqual([]);
  });

  test('early output is capped so an unclaimed session cannot grow without bound', () => {
    const f = fakeApi();
    const bus = createPtyBus(f.api, { maxBufferedChars: 10 });
    f.data('pty-1', 'abcdefgh');
    f.data('pty-1', 'ijklmnop');
    const a = sink();
    bus.attach('pty-1', a.handlers);
    expect(a.got.join('')).toBe('ijklmnop');
  });

  test('dispose drops both subscriptions', () => {
    const f = fakeApi();
    createPtyBus(f.api).dispose();
    expect(f.unsubscribed()).toBe(2);
  });
});

test('abandoning a pending create discards early and late data, even the buffered exit', () => {
  const f = fakeApi();
  const bus = createPtyBus(f.api);
  f.data('pty-1', 'early');
  bus.discard('pty-1');
  f.data('pty-1', 'late');
  f.exit('pty-1', { exitCode: 0, signal: null });
  const again = sink();
  bus.attach('pty-1', again.handlers);
  expect(again.got).toEqual([]);
  expect(again.exits).toEqual([]);
});
