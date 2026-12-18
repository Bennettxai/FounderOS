import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { createDeltaBatcher } from '../src/main/chat/delta-batcher';
import type { ChatEvent } from '../src/shared/stream-json';

const delta = (text: string, index = 0, messageId: string | null = 'msg_a'): ChatEvent => ({
  kind: 'text-delta',
  messageId,
  index,
  text,
});
const final = (text: string, messageId: string | null = 'msg_a'): ChatEvent => ({ kind: 'text', text, messageId });

describe('createDeltaBatcher', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  function setup(opts?: { delayMs?: number; maxChars?: number }) {
    const out: ChatEvent[] = [];
    const batcher = createDeltaBatcher((e) => out.push(e), opts);
    return { out, batcher };
  }

  test('a burst of deltas for one block goes out as one event per frame', () => {
    const { out, batcher } = setup({ delayMs: 16 });
    batcher.push(delta('Hel'));
    batcher.push(delta('lo, '));
    batcher.push(delta('world'));
    expect(out).toEqual([]);
    vi.advanceTimersByTime(16);
    expect(out).toEqual([delta('Hello, world')]);
    batcher.push(delta('!'));
    vi.advanceTimersByTime(16);
    expect(out).toEqual([delta('Hello, world'), delta('!')]);
  });

  test('anything else flushes the waiting text first, so order never changes', () => {
    const { out, batcher } = setup();
    batcher.push(delta('Hel'));
    batcher.push(delta('lo'));
    batcher.push(final('Hello'));
    expect(out).toEqual([delta('Hello'), final('Hello')]);
    vi.runAllTimers();
    expect(out).toHaveLength(2);
  });

  test('events that are not deltas pass straight through', () => {
    const { out, batcher } = setup();
    const tool: ChatEvent = { kind: 'tool', name: 'Bash', detail: 'ls' };
    batcher.push(tool);
    expect(out).toEqual([tool]);
  });

  test('deltas of another block or message are never merged into the waiting one', () => {
    const { out, batcher } = setup();
    batcher.push(delta('a', 0));
    batcher.push(delta('b', 2));
    expect(out).toEqual([delta('a', 0)]);
    batcher.push(delta('c', 2, 'msg_b'));
    expect(out).toEqual([delta('a', 0), delta('b', 2)]);
    vi.runAllTimers();
    expect(out).toEqual([delta('a', 0), delta('b', 2), delta('c', 2, 'msg_b')]);
  });

  test('a very large burst is sent without waiting for the timer', () => {
    const { out, batcher } = setup({ maxChars: 10 });
    batcher.push(delta('12345'));
    batcher.push(delta('67890'));
    expect(out).toEqual([delta('1234567890')]);
  });

  test('flush sends what is waiting; dispose drops it', () => {
    const { out, batcher } = setup();
    batcher.push(delta('a'));
    batcher.flush();
    expect(out).toEqual([delta('a')]);
    batcher.push(delta('b'));
    batcher.dispose();
    vi.runAllTimers();
    expect(out).toEqual([delta('a')]);
  });
});
