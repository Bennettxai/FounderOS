import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PULSE_CONCURRENT, PULSE_QUEUE, PulseQueue, type PulseItem } from './pulses';

/** W06-41: the pulse queue's rules (3 at once, 12 waiting, the rest in the count tick). */
const item = (k: number): PulseItem => ({ id: `kp:n${k}`, department_id: k % 2 ? 'd1' : null, title: `Note ${k}` });

describe('PulseQueue', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('runs at most 3 at once, queues 12, and ticks the count by total_new at once', () => {
    let running = 0;
    let peak = 0;
    const fired: string[] = [];
    let count = 0;
    const q = new PulseQueue({
      fire: (it) => {
        fired.push(it.id);
        running++;
        peak = Math.max(peak, running);
        setTimeout(() => running--, 900);
        return true;
      },
      tick: (n) => (count += n),
      duration: () => 900,
    });
    for (let k = 0; k < 15; k++) q.push({ items: [item(k)], total_new: 1 });
    expect(count).toBe(15);
    expect(q.active).toBe(PULSE_CONCURRENT);
    expect(q.waiting).toBe(PULSE_QUEUE);
    expect(fired).toHaveLength(3);
    vi.advanceTimersByTime(900 * 5 + 10);
    // 3 ran, 12 waited: all 15 got a spark, never more than 3 at once.
    expect(fired).toHaveLength(15);
    expect(peak).toBe(3);
    expect(q.maxRunning).toBe(3);
    expect(q.collapsed).toBe(0);
  });

  it('collapses items past the 12 waiting into the count tick', () => {
    const fired: string[] = [];
    let count = 0;
    const q = new PulseQueue({ fire: (it) => (fired.push(it.id), true), tick: (n) => (count += n), duration: () => 900 });
    q.push({ items: Array.from({ length: 20 }, (_, k) => item(k)), total_new: 37 });
    expect(count).toBe(37);
    expect(q.active).toBe(3);
    expect(q.waiting).toBe(12);
    expect(q.collapsed).toBe(5);
    vi.advanceTimersByTime(10_000);
    expect(fired).toHaveLength(15);
  });

  it('waits for a free engine slot when the engine is full', () => {
    let free = false;
    const fired: string[] = [];
    const q = new PulseQueue({ fire: (it) => (free ? (fired.push(it.id), true) : false), tick: () => {}, duration: () => 900 });
    q.push({ items: [item(1)], total_new: 1 });
    expect(fired).toEqual([]);
    free = true;
    vi.advanceTimersByTime(900);
    expect(fired).toEqual(['kp:n1']);
  });

  it('destroy cancels every timer', () => {
    const q = new PulseQueue({ fire: () => true, tick: () => {}, duration: () => 900 });
    q.push({ items: [item(1), item(2)], total_new: 2 });
    q.destroy();
    expect(vi.getTimerCount()).toBe(0);
  });
});
