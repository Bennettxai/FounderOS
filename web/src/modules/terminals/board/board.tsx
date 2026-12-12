import * as React from 'react';
import { Card } from '@/components/ui/card';
import { cn } from '@/lib/utils';
import { STATUS_DOT, STATUS_LABEL, type TermStatus } from '../bridge';

/**
 * The board (T-19, T §3.5): four columns, Idle, Working, Needs attention and
 * Finished, one card per session. A card moves only when a terminal.status
 * event says so; nothing moves on a timer. Drawn with kit cards in a grid
 * until the kit's board lands (L-T-1); cards are not draggable (they move
 * only on events anyway).
 */
export const BOARD_COLUMNS: { status: Exclude<TermStatus, 'exited'>; label: string }[] = [
  { status: 'idle', label: STATUS_LABEL.idle },
  { status: 'working', label: STATUS_LABEL.working },
  { status: 'needs_attention', label: STATUS_LABEL.needs_attention },
  { status: 'finished', label: STATUS_LABEL.finished },
];

export type BoardCard = { id: string; title: string; where: string; harness: string | null; startedAt: number };

export type StatusEvent = { id: string; status: TermStatus };

/**
 * Each session's column: its status when first listed, then only what the
 * events say. `subscribe` is the status event source (the bridge's
 * onStatus, and the workspace stream's terminal.status on the terminals topic).
 */
export function useStatusColumns(cards: BoardCard[], initial: (id: string) => TermStatus, subscribe: (cb: (e: StatusEvent) => void) => () => void): Map<string, TermStatus> {
  const [byId, setById] = React.useState<Map<string, TermStatus>>(() => new Map());
  React.useEffect(() => subscribe((e) => setById((m) => (m.get(e.id) === e.status ? m : new Map(m).set(e.id, e.status)))), [subscribe]);
  return React.useMemo(() => {
    const out = new Map<string, TermStatus>();
    for (const c of cards) out.set(c.id, byId.get(c.id) ?? initial(c.id));
    return out;
  }, [cards, byId, initial]);
}

function age(startedAt: number, now: number): string {
  const m = Math.max(0, Math.round((now - startedAt) / 60_000));
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h} h` : `${Math.floor(h / 24)} d`;
}

/** The time, once a minute: card ages come from it, never a status. */
function useMinute(): number {
  const [now, setNow] = React.useState(() => Date.now());
  React.useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(t);
  }, []);
  return now;
}

export function Board({ cards, columns, onOpen }: { cards: BoardCard[]; columns: Map<string, TermStatus>; onOpen?: (id: string) => void }) {
  const now = useMinute();
  return (
    <div data-slot="terminal-board" className="grid size-full min-h-0 grid-cols-4 gap-3 p-3">
      {BOARD_COLUMNS.map((col) => {
        const mine = cards.filter((c) => (columns.get(c.id) ?? 'idle') === col.status);
        return (
          <section key={col.status} data-column={col.status} aria-label={col.label} className="flex min-h-0 flex-col gap-2">
            <header className="flex items-center gap-2 px-1 text-cap text-g-muted">
              <span aria-hidden className={cn('size-1.5 rounded-full', STATUS_DOT[col.status])} />
              <span>{col.label}</span>
              <span data-slot="count" className="ms-auto tabular-nums">
                {mine.length}
              </span>
            </header>
            <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto">
              {mine.map((c) => (
                <Card key={c.id} data-card={c.id} className="p-3">
                  <button type="button" onClick={() => onOpen?.(c.id)} className="flex w-full flex-col items-start gap-1 text-start outline-none focus-visible:glass-focus">
                    <span className="truncate text-body text-g-ink">{c.title}</span>
                    <span className="flex w-full items-center gap-2 text-faint text-g-muted">
                      <span>{c.where}</span>
                      {c.harness ? <span>{c.harness}</span> : null}
                      <span className="ms-auto">{age(c.startedAt, now)}</span>
                    </span>
                  </button>
                </Card>
              ))}
            </div>
          </section>
        );
      })}
    </div>
  );
}
