import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { createCoalescer } from '../src/main/pty/coalescer';

describe('createCoalescer: PTY output reaches the renderer in batches', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  test('joins chunks that arrive within the window into one send per session', () => {
    const sent: Array<[string, string]> = [];
    const c = createCoalescer((id, data) => sent.push([id, data]), { delayMs: 8 });
    c.push('pty-1', 'a');
    c.push('pty-2', 'x');
    c.push('pty-1', 'b');
    expect(sent).toEqual([]);
    vi.advanceTimersByTime(8);
    expect(sent).toEqual([
      ['pty-1', 'ab'],
      ['pty-2', 'x'],
    ]);
  });

  test('sends at once when a session buffers too much', () => {
    const sent: Array<[string, string]> = [];
    const c = createCoalescer((id, data) => sent.push([id, data]), { delayMs: 8, maxChars: 4 });
    c.push('pty-1', 'abcd');
    expect(sent).toEqual([['pty-1', 'abcd']]);
    vi.advanceTimersByTime(8);
    expect(sent).toHaveLength(1);
  });

  test('flush(id) sends one session now and leaves the others', () => {
    const sent: Array<[string, string]> = [];
    const c = createCoalescer((id, data) => sent.push([id, data]), { delayMs: 8 });
    c.push('pty-1', 'a');
    c.push('pty-2', 'b');
    c.flush('pty-1');
    expect(sent).toEqual([['pty-1', 'a']]);
    vi.advanceTimersByTime(8);
    expect(sent).toEqual([
      ['pty-1', 'a'],
      ['pty-2', 'b'],
    ]);
  });

  test('dispose drops pending output and stops the timer', () => {
    const sent: Array<[string, string]> = [];
    const c = createCoalescer((id, data) => sent.push([id, data]), { delayMs: 8 });
    c.push('pty-1', 'a');
    c.dispose();
    vi.advanceTimersByTime(50);
    expect(sent).toEqual([]);
  });
});
