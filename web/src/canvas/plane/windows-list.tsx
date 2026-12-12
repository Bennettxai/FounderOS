import { useCallback, useSyncExternalStore } from 'react';
import type { CanvasEngine } from '../engine';
import { useWindowIds } from '../hooks';

/**
 * The Windows list for screen readers (C §3.13, C-26): every window in the
 * space by name, with its kind, state and level of detail, in reading
 * order. The stage keeps it visually hidden; the space menu can mount it
 * as a visible list.
 */
const STATE: Record<string, string> = { normal: 'open', minimized: 'minimized', docked: 'closed' };
const LEVEL: Record<string, string> = { hot: 'live', warm: 'live, paused', cold: 'snapshot', frozen: 'paused to save memory' };

export function WindowsList({ engine, className }: { engine: CanvasEngine; className?: string }) {
  const ids = useWindowIds(engine);
  const subAny = useCallback((l: () => void) => {
    const a = engine.subscribeAnyWindow(l);
    const b = engine.subscribeAnyLevel(l);
    return () => {
      a();
      b();
    };
  }, [engine]);
  useSyncExternalStore(subAny, () => `${engine.levelsKey()}:${ids.length}:${engine.windows().map((w) => `${w.id}${w.state}${w.title}${w.rect.x},${w.rect.y}`).join('|')}`);
  const wins = engine.windows().sort((a, b) => a.rect.y - b.rect.y || a.rect.x - b.rect.x || (a.id < b.id ? -1 : 1));
  return (
    <nav aria-label="Windows" className={className} data-canvas-windows-list="">
      <ul>
        {wins.map((w) => {
          const kind = engine.kind(w.kind)?.label ?? w.kind;
          const name = w.title || kind;
          return (
            <li key={w.id} data-windows-list-item={w.id}>
              {name}, {kind}, {STATE[w.state] ?? w.state}, {LEVEL[engine.getLevel(w.id)] ?? engine.getLevel(w.id)}
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
