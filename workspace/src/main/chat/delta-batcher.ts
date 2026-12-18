/**
 * Merges streamed text so a fast answer costs one IPC message and one render
 * per frame instead of one per token (the same idea as pty/coalescer.ts).
 * Every event of a run passes through one batcher: text deltas for the same
 * block wait up to `delayMs` and go out joined; anything else sends the
 * waiting text first, so a block's complete text can never overtake its
 * deltas.
 */
import type { ChatEvent } from '../../shared/stream-json';

type TextDelta = Extract<ChatEvent, { kind: 'text-delta' }>;

export type DeltaBatcher = {
  push(event: ChatEvent): void;
  /** Send the waiting text now. */
  flush(): void;
  /** Drop the waiting text and the timer. */
  dispose(): void;
};

export function createDeltaBatcher(
  emit: (event: ChatEvent) => void,
  opts: { delayMs?: number; maxChars?: number } = {},
): DeltaBatcher {
  const delayMs = opts.delayMs ?? 16;
  const maxChars = opts.maxChars ?? 64 * 1024;
  let waiting: TextDelta | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const flush = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    if (!waiting) return;
    const event = waiting;
    waiting = null;
    emit(event);
  };

  return {
    push(event) {
      if (event.kind !== 'text-delta') {
        flush();
        emit(event);
        return;
      }
      if (waiting && (waiting.messageId !== event.messageId || waiting.index !== event.index)) flush();
      waiting = waiting ? { ...waiting, text: waiting.text + event.text } : event;
      if (waiting.text.length >= maxChars) {
        flush();
        return;
      }
      if (timer === null) timer = setTimeout(flush, delayMs);
    },
    flush,
    dispose() {
      if (timer !== null) clearTimeout(timer);
      timer = null;
      waiting = null;
    },
  };
}
