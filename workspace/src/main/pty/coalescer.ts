/**
 * Batches PTY output per session so a chatty process (a build log, an agent
 * TUI redrawing) costs one IPC message per frame instead of one per read.
 */
export type Coalescer = {
  push(id: string, data: string): void;
  /** Send one session's pending output now, or everyone's. */
  flush(id?: string): void;
  dispose(): void;
};

export function createCoalescer(
  send: (id: string, data: string) => void,
  opts: { delayMs?: number; maxChars?: number } = {},
): Coalescer {
  const delayMs = opts.delayMs ?? 8;
  const maxChars = opts.maxChars ?? 256 * 1024;
  const pending = new Map<string, string[]>();
  const sizes = new Map<string, number>();
  let timer: ReturnType<typeof setTimeout> | null = null;

  const sendOne = (id: string) => {
    const parts = pending.get(id);
    if (!parts) return;
    pending.delete(id);
    sizes.delete(id);
    send(id, parts.join(''));
  };

  const sendAll = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    for (const id of [...pending.keys()]) sendOne(id);
  };

  return {
    push(id, data) {
      if (!data) return;
      const parts = pending.get(id) ?? [];
      parts.push(data);
      pending.set(id, parts);
      const size = (sizes.get(id) ?? 0) + data.length;
      sizes.set(id, size);
      if (size >= maxChars) {
        sendOne(id);
        return;
      }
      if (timer === null) timer = setTimeout(sendAll, delayMs);
    },
    flush(id) {
      if (id === undefined) sendAll();
      else sendOne(id);
    },
    dispose() {
      if (timer !== null) clearTimeout(timer);
      timer = null;
      pending.clear();
      sizes.clear();
    },
  };
}
