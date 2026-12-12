/** An in-memory pg-boss for e2e tests: send queues a job, drain runs workers until empty. */
export class MemoryBoss {
  readonly sent: { queue: string; data: Record<string, unknown> }[] = [];
  readonly scheduled: { queue: string; cron: string }[] = [];
  readonly unscheduled: string[] = [];
  private readonly workers = new Map<string, (job: { id: string; data: Record<string, unknown> }) => Promise<unknown>>();
  private queue: { queue: string; data: Record<string, unknown> }[] = [];

  async send(queue: string, data: Record<string, unknown>): Promise<string> {
    this.sent.push({ queue, data });
    this.queue.push({ queue, data });
    return `job_${this.sent.length}`;
  }
  async work(queue: string, a: unknown, b?: unknown): Promise<string> {
    this.workers.set(queue, (typeof a === "function" ? a : b) as never);
    return queue;
  }
  async schedule(queue: string, cron: string): Promise<void> {
    this.scheduled.push({ queue, cron });
  }
  async unschedule(queue: string): Promise<void> {
    this.unscheduled.push(queue);
  }
  async drain(max = 200): Promise<string[]> {
    const ran: string[] = [];
    while (this.queue.length && ran.length < max) {
      const j = this.queue.shift()!;
      const w = this.workers.get(j.queue);
      if (!w) continue;
      await w({ id: String(ran.length), data: j.data });
      ran.push(j.queue);
    }
    return ran;
  }
}
