/**
 * One subscription to the PTY output and exit channels, routed to the pane
 * that owns each session. Output that lands before its pane attaches (a fast
 * shell can print its prompt first) is held and replayed, up to a cap.
 */
import type { PtyExitInfo } from '../../shared/channels';

export type PtyEvents = {
  onData(cb: (id: string, data: string) => void): () => void;
  onExit(cb: (id: string, info: PtyExitInfo) => void): () => void;
};

export type PtyHandlers = { data(data: string): void; exit(info: PtyExitInfo): void };

type Pending = { chunks: string[]; chars: number; exit: PtyExitInfo | null };

export function createPtyBus(api: PtyEvents, opts: { maxBufferedChars?: number } = {}) {
  const cap = opts.maxBufferedChars ?? 256_000;
  const handlers = new Map<string, PtyHandlers>();
  const pending = new Map<string, Pending>();
  const closed = new Set<string>();

  const hold = (id: string): Pending | null => {
    if (closed.has(id)) return null;
    let p = pending.get(id);
    if (!p) {
      p = { chunks: [], chars: 0, exit: null };
      pending.set(id, p);
    }
    return p;
  };

  const offData = api.onData((id, data) => {
    const h = handlers.get(id);
    if (h) return h.data(data);
    const p = hold(id);
    if (!p) return;
    p.chunks.push(data);
    p.chars += data.length;
    while (p.chars > cap && p.chunks.length > 1) p.chars -= p.chunks.shift()!.length;
  });

  const offExit = api.onExit((id, info) => {
    const h = handlers.get(id);
    if (h) return h.exit(info);
    const p = hold(id);
    if (p) p.exit = info;
  });

  return {
    discard(id: string) {
      pending.delete(id);
      closed.add(id);
    },
    attach(id: string, h: PtyHandlers): () => void {
      handlers.set(id, h);
      const p = pending.get(id);
      pending.delete(id);
      if (p) {
        for (const chunk of p.chunks) h.data(chunk);
        if (p.exit) h.exit(p.exit);
      }
      return () => {
        if (handlers.get(id) === h) handlers.delete(id);
        closed.add(id);
      };
    },
    dispose(): void {
      offData();
      offExit();
      handlers.clear();
      pending.clear();
    },
  };
}
