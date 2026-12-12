/**
 * The ingest pulse queue (W06-41, §6.4). Each `brain.learned` event ticks the
 * count line by its `total_new` at once, and queues one spark per item: at
 * most 3 run at once and up to 12 wait; past that, the extra items collapse
 * into the count tick (they were counted already). A spark that finds every
 * engine slot busy waits for the next one to end. Pure: the sink and the
 * clock are injected.
 */
export const PULSE_CONCURRENT = 3;
export const PULSE_QUEUE = 12;

export type PulseItem = { id: string; department_id: string | null; title: string };
export type PulseEvent = { items: PulseItem[]; total_new: number };

export type PulseSink = {
  /** Start one pulse; false when no spark slot is free (it stays queued). */
  fire(item: PulseItem): boolean;
  /** The count line goes up by n. */
  tick(n: number): void;
  /** How long one pulse runs (ms): the spark, or the reduced-motion ring. */
  duration(): number;
};

type Timer = ReturnType<typeof setTimeout>;

export class PulseQueue {
  private queue: PulseItem[] = [];
  private running = 0;
  private timers = new Set<Timer>();
  /** Items that never got a spark: the queue was full. */
  collapsed = 0;
  /** The most pulses that ran at once. */
  maxRunning = 0;

  constructor(
    private sink: PulseSink,
    private schedule: (fn: () => void, ms: number) => Timer = (fn, ms) => setTimeout(fn, ms),
    private cancel: (t: Timer) => void = (t) => clearTimeout(t),
  ) {}

  push(event: PulseEvent): void {
    const items = Array.isArray(event.items) ? event.items : [];
    const total = Number.isFinite(event.total_new) ? Math.max(event.total_new, items.length) : items.length;
    if (total > 0) this.sink.tick(total);
    for (const it of items) {
      // Start what can start before queueing, so the 3 running never take a waiting place.
      this.drain();
      if (this.queue.length >= PULSE_QUEUE) this.collapsed++;
      else this.queue.push(it);
    }
    this.drain();
  }

  get active(): number {
    return this.running;
  }

  get waiting(): number {
    return this.queue.length;
  }

  private drain(): void {
    while (this.running < PULSE_CONCURRENT && this.queue.length) {
      if (!this.sink.fire(this.queue[0])) {
        // Every slot is busy: try again when the next pulse ends.
        if (this.running === 0) this.later(this.sink.duration());
        return;
      }
      this.queue.shift();
      this.running++;
      this.maxRunning = Math.max(this.maxRunning, this.running);
      this.later(this.sink.duration(), true);
    }
  }

  private later(ms: number, ends = false): void {
    const t = this.schedule(() => {
      this.timers.delete(t);
      if (ends) this.running--;
      this.drain();
    }, ms);
    this.timers.add(t);
  }

  destroy(): void {
    for (const t of this.timers) this.cancel(t);
    this.timers.clear();
    this.queue = [];
    this.running = 0;
  }
}
