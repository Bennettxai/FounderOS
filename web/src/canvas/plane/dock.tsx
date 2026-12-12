import { useCallback, useSyncExternalStore } from 'react';
import { Button } from '@/components/ui/button';
import type { CanvasEngine } from '../engine';
import { KindIcon } from '../frame/icons';

/**
 * The dock strip, bottom left above the safe area (C §3.5, C-22): a chip per
 * minimized window. A minimized window is off the plane and always cold;
 * its chip restores it to its last rect. Until the kit's chip gains a close
 * action and a kind icon (L-C-4), a chip is a kit button with the icon.
 */
export function DockStrip({ engine }: { engine: CanvasEngine }) {
  const sub = useCallback(
    (l: () => void) => {
      return engine.onDockChange(l);
    },
    [engine],
  );
  const key = useSyncExternalStore(sub, () => engine.dockKey());
  const minimized = key ? key.split('|') : [];
  if (!minimized.length) return null;
  return (
    <nav className="cv-dock" aria-label="Minimized windows" data-canvas-dock="">
      {minimized.map((id) => {
        const w = engine.getWindow(id);
        if (!w) return null;
        const title = w.title || engine.kind(w.kind)?.label || 'Window';
        return (
          <Button
            key={id}
            size="compact"
            variant="secondary"
            className="cv-dock-chip"
            data-dock-chip={id}
            aria-label={`Restore ${title}`}
            title={`Restore ${title}`}
            onClick={() => {
              void engine.setWindowState([id], 'normal', 'Restore');
              engine.setFocus(id, { front: true });
            }}
          >
            <KindIcon kind={w.kind} />
            <span className="cv-dock-title">{title}</span>
          </Button>
        );
      })}
    </nav>
  );
}
