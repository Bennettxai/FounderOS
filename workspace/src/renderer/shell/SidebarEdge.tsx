import { useEffect, useRef, useState } from 'react';
import { boundsFor, dragWidth, keyboardWidth, preferredWidth, type Edge } from './sidebar-size';

const titles = { navigation: 'Main navigation', workspaces: 'Build workspaces', terminals: 'Side terminals' };

/** The Build canvas owns which terminals are visible. The border only remembers its width. */
export function useSidebarEdge(edge: Edge, available: number, visible?: boolean, setVisible?: (open: boolean) => void) {
  const key = 'founderos.build.edge.' + edge;
  const b = boundsFor(edge, available);
  const [saved, save] = useState(() => {
    try {
      const value = JSON.parse(localStorage.getItem(key) ?? 'null');
      return { width: typeof value?.width === 'number' ? value.width as number : null, folded: value?.folded === true };
    } catch {
      return { width: null, folded: false };
    }
  });
  const open = visible ?? !saved.folded;
  const width = open ? preferredWidth(b, saved.width) : b.closed;
  const drag = useRef<{ pointer: number; x: number; start: number } | null>(null);

  useEffect(() => {
    const timer = setTimeout(() => {
      try { localStorage.setItem(key, JSON.stringify(saved)); } catch { /* in-memory only */ }
    }, 200);
    return () => clearTimeout(timer);
  }, [key, saved]);

  function resize(next: number) {
    if (width === next) return;
    const show = next !== b.closed;
    if (show !== open) setVisible?.(show);
    save({ width: show ? next : saved.width, folded: !show });
  }
  const toggle = () => resize(open ? b.closed : preferredWidth(b, saved.width));
  const name = titles[edge];
  const overlay = b.right && available < 884 && open;
  const handle = (
    <div role="separator" tabIndex={0} aria-orientation="vertical" aria-label={name}
      aria-valuemin={b.closed} aria-valuemax={overlay ? available : b.max} aria-valuenow={overlay ? available : width}
      aria-valuetext={!open ? 'Collapsed' : overlay ? 'Full width' : width + ' pixels'}
      title={name + ' · Drag to resize, double-click to ' + (open ? 'collapse' : 'expand')}
      data-build-edge={edge} data-open={open} data-space-ui=""
      style={edge === 'navigation' ? { right: 0 } : overlay ? { left: 0 } :
        { [b.right ? 'right' : 'left']: Math.max(0, width - 4) }}
      onDoubleClick={toggle}
      onKeyDown={e => {
        const next = keyboardWidth(b, width, e.key);
        if (next === undefined && e.key !== 'Enter') return;
        e.preventDefault();
        if (next === undefined) toggle();
        else resize(next);
      }}
      onPointerDown={e => {
        if (e.button !== 0 || drag.current) return;
        if (e.isTrusted) e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { pointer: e.pointerId, x: e.clientX, start: width };
      }}
      onPointerMove={e => {
        const d = drag.current;
        if (d?.pointer === e.pointerId) resize(dragWidth(b, d.start, e.clientX - d.x));
      }}
      onPointerUp={e => { if (drag.current?.pointer === e.pointerId) drag.current = null; }}
      onPointerCancel={() => { drag.current = null; }}
      onLostPointerCapture={() => { drag.current = null; }}
    />
  );
  return { width, open, handle, overlay };
}
