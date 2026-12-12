import { kvStore, type KvStore } from './idb';

/**
 * The offline outbox for idea capture, and only idea capture (W14-21; W14
 * §4.4 "Offline writes"). Decisions are never queued (W14-08).
 *
 * - IndexedDB `fos-outbox`, one item per idea, kept per user and workspace.
 * - The Idempotency-Key is made at capture time and stored with the item, so
 *   a replay of the same key returns the first answer and two flushes (two
 *   tabs, a retry after a lost response) create one idea.
 * - It flushes on the `online` event, when the app opens, and when it comes
 *   back to the front (iOS has no Background Sync).
 * - 409 idea_exists (W09's exact-duplicate answer) clears the item and says
 *   so; it is never a failure. A network error or a 5xx keeps it for next
 *   time; any other refusal keeps it with its reason, so nothing is lost
 *   silently.
 */

export const OUTBOX_DB = 'fos-outbox';

export type IdeaBody = { title: string; body?: string | null; day?: string | null };

export type OutboxItem = {
  key: string;
  user_id: string;
  workspace_id: string;
  body: IdeaBody;
  captured_at: string;
  tries: number;
  last_error: string | null;
};

/** What the server said to one send. */
export type SendResult =
  | { kind: 'created'; id: string }
  | { kind: 'exists'; id: string | null }
  | { kind: 'offline' }
  | { kind: 'retry'; message: string }
  | { kind: 'refused'; message: string };

export type FlushReport = { sent: OutboxItem[]; existed: { item: OutboxItem; id: string | null }[]; kept: OutboxItem[] };

export type Sender = (item: OutboxItem) => Promise<SendResult>;

export function newIdempotencyKey(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

type Listener = () => void;

export class Outbox {
  private listeners = new Set<Listener>();
  private running: Promise<FlushReport> | null = null;

  constructor(private store: KvStore<OutboxItem>) {}

  onChange(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private changed() {
    for (const l of this.listeners) l();
  }

  async add(input: Omit<OutboxItem, 'tries' | 'last_error'>): Promise<OutboxItem> {
    const item: OutboxItem = { ...input, tries: 0, last_error: null };
    await this.store.set(item.key, item);
    this.changed();
    return item;
  }

  /** This user's and workspace's unsent ideas, oldest first. */
  async items(userId: string, workspaceId: string): Promise<OutboxItem[]> {
    const out: OutboxItem[] = [];
    for (const k of await this.store.keys()) {
      const it = await this.store.get(k);
      if (it && it.user_id === userId && it.workspace_id === workspaceId) out.push(it);
    }
    return out.sort((a, b) => a.captured_at.localeCompare(b.captured_at));
  }

  /** Every unsent idea of this user, in any workspace (the sign-out warning). */
  async countForUser(userId: string): Promise<number> {
    let n = 0;
    for (const k of await this.store.keys()) if ((await this.store.get(k))?.user_id === userId) n++;
    return n;
  }

  async clearUser(userId: string): Promise<void> {
    for (const k of await this.store.keys()) if ((await this.store.get(k))?.user_id === userId) await this.store.delete(k);
    this.changed();
  }

  /**
   * Send this user's and workspace's items, one at a time. Concurrent calls
   * share one run, so a tab never sends an item twice at once; across tabs the
   * Idempotency-Key makes the second send a replay.
   */
  flush(userId: string, workspaceId: string, send: Sender): Promise<FlushReport> {
    this.running ??= this.run(userId, workspaceId, send).finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async run(userId: string, workspaceId: string, send: Sender): Promise<FlushReport> {
    const report: FlushReport = { sent: [], existed: [], kept: [] };
    for (const item of await this.items(userId, workspaceId)) {
      let r: SendResult;
      try {
        r = await send(item);
      } catch (e) {
        r = { kind: 'retry', message: e instanceof Error ? e.message : String(e) };
      }
      if (r.kind === 'created') {
        await this.store.delete(item.key);
        report.sent.push(item);
      } else if (r.kind === 'exists') {
        await this.store.delete(item.key);
        report.existed.push({ item, id: r.id });
      } else if (r.kind === 'offline') {
        report.kept.push(item);
        break; // still offline: the rest wait too
      } else {
        const kept = { ...item, tries: item.tries + 1, last_error: r.message };
        await this.store.set(item.key, kept);
        report.kept.push(kept);
      }
    }
    if (report.sent.length || report.existed.length || report.kept.length) this.changed();
    return report;
  }
}

let shared: Outbox | null = null;

/** The app's outbox over IndexedDB. */
export function outbox(): Outbox {
  shared ??= new Outbox(kvStore<OutboxItem>(OUTBOX_DB));
  return shared;
}

/** "2 ideas haven't sent yet." */
export function unsentLine(n: number): string {
  return n === 1 ? "1 idea hasn't sent yet." : `${n} ideas haven't sent yet.`;
}
