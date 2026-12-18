/**
 * One card on the Space: a floating glass window with a title bar. Drag the
 * bar to move it, an edge or a corner to size it, double-click the bar (or the
 * expand button) to fill the Space, × to close.
 *
 * The frame knows nothing about what is inside it. Positions are in world
 * coordinates; the pointer moves in screen pixels, so every drag divides by
 * the view's zoom.
 */
import { Maximize2, Minimize2, X } from 'lucide-react';
import type { CSSProperties, PointerEvent as ReactPointerEvent, ReactNode } from 'react';
import { cn } from '@/lib/utils';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import type { Rect } from '../build/viewport';
import { MIN_TILE, type Tile } from './space-model';

const HANDLES = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'] as const;
type Dir = (typeof HANDLES)[number];

const HANDLE_CLASS: Record<Dir, string> = {
  n: 'inset-x-3 -top-1 h-2 cursor-ns-resize',
  s: 'inset-x-3 -bottom-1 h-2 cursor-ns-resize',
  e: 'inset-y-3 -right-1 w-2 cursor-ew-resize',
  w: 'inset-y-3 -left-1 w-2 cursor-ew-resize',
  ne: '-right-1 -top-1 size-4 cursor-nesw-resize',
  nw: '-left-1 -top-1 size-4 cursor-nwse-resize',
  se: '-bottom-1 -right-1 size-4 cursor-nwse-resize',
  sw: '-bottom-1 -left-1 size-4 cursor-nesw-resize',
};

/** The rectangle a resize drag gives, never smaller than the smallest card. */
export function resizedRect(start: Rect, dir: string, dx: number, dy: number): Rect {
  let { x, y, w, h } = start;
  if (dir.includes('e')) w = Math.max(MIN_TILE.w, start.w + dx);
  if (dir.includes('s')) h = Math.max(MIN_TILE.h, start.h + dy);
  if (dir.includes('w')) {
    w = Math.max(MIN_TILE.w, start.w - dx);
    x = start.x + start.w - w;
  }
  if (dir.includes('n')) {
    h = Math.max(MIN_TILE.h, start.h - dy);
    y = start.y + start.h - h;
  }
  return { x, y, w, h };
}

/** Follow one pointer until it lifts, with the element holding the capture. */
export function track(e: ReactPointerEvent<HTMLElement>, onMove: (dx: number, dy: number, event: PointerEvent) => void,
  onEnd: (event?: PointerEvent) => void): void {
  const el = e.currentTarget;
  const id = e.pointerId;
  const px = e.clientX;
  const py = e.clientY;
  let lastX = px, lastY = py;
  if (e.isTrusted) el.setPointerCapture(id);
  const events = new AbortController();
  const { signal } = events;
  const move = (ev: PointerEvent) => {
    if (ev.pointerId !== id || (ev.clientX === lastX && ev.clientY === lastY)) return;
    lastX = ev.clientX;
    lastY = ev.clientY;
    onMove(lastX - px, lastY - py, ev);
  };
  const end = (ev?: PointerEvent) => {
    if (ev && ev.pointerId !== id) return;
    events.abort();
    // A fast Mac drag may land on a different element before the first move or capture.
    if (ev?.type === 'pointerup') move(ev);
    onEnd(ev);
  };
  window.addEventListener('pointermove', move, { signal, capture: true });
  window.addEventListener('pointerup', end, { signal, capture: true });
  window.addEventListener('pointercancel', end, { signal, capture: true });
  window.addEventListener('blur', () => end(), { signal });
  el.addEventListener('lostpointercapture', end, { signal });
}

export function TileFrame(props: {
  tile: Tile;
  title: string;
  icon: ReactNode;
  stacked: boolean;
  location?: string;
  /** Extra buttons before expand and close. */
  actions?: ReactNode;
  tabs?: ReactNode;
  inactiveTab?: boolean;
  joinTarget?: boolean;
  zoom: number;
  focused: boolean;
  /** Set while the card fills the Space: where, and the scale that cancels the zoom. */
  expanded: (Rect & { scale: number }) | null;
  /** True while anything on the canvas is being dragged: a page inside must not eat the pointer. */
  gesture: boolean;
  /** A card that holds a web page keeps a shield over it until it is the focused one. */
  shield?: boolean;
  onFocus(): void;
  onMove(x: number, y: number, event: PointerEvent): void;
  onBarDrop?(event: PointerEvent): void;
  onResize(rect: Rect): void;
  onExpand(): void;
  onClose(): void;
  onGesture(active: boolean): void;
  children: ReactNode;
}) {
  const { tile, zoom, focused, expanded, gesture } = props;

  const startMove = (e: ReactPointerEvent<HTMLElement>) => {
    if (e.button !== 0 || expanded || (e.target as Element).closest('button, a, input')) return;
    const start = { x: tile.x, y: tile.y };
    let moved = false;
    props.onGesture(true);
    track(
      e,
      (dx, dy, event) => {
        if (!moved && Math.hypot(dx, dy) < 5) return;
        moved = true;
        props.onMove(start.x + dx / zoom, start.y + dy / zoom, event);
      },
      event => {
        if (moved && event?.type === 'pointerup') props.onBarDrop?.(event);
        props.onGesture(false);
      },
    );
  };

  const startResize = (dir: Dir) => (e: ReactPointerEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    const start: Rect = { x: tile.x, y: tile.y, w: tile.w, h: tile.h };
    props.onGesture(true);
    track(
      e,
      (dx, dy) => props.onResize(resizedRect(start, dir, dx / zoom, dy / zoom)),
      () => props.onGesture(false),
    );
  };

  // Keep controls legible on fitted cards without resizing live shells on every zoom step.
  const terminal = tile.kind === 'terminal';
  const barZoom = expanded || props.stacked ? 1 : Math.min(Math.max(1, 0.9 / zoom), tile.w / (terminal ? 300 : 200), 1.65);
  const style: CSSProperties = expanded
    ? {
        left: expanded.x,
        top: expanded.y,
        width: expanded.w,
        height: expanded.h,
        zIndex: 100_000,
        transform: `scale(${expanded.scale})`,
      }
    : {
        left: tile.x,
        top: tile.y,
        width: tile.w,
        height: tile.h,
        zIndex: tile.z,
      };

  return (
    <section
      hidden={props.inactiveTab || (props.stacked && tile.kind !== 'terminal')}
      data-tile={tile.id}
      data-tile-kind={tile.kind}
      data-focused={focused || undefined}
      data-expanded={expanded ? '' : undefined}
      data-join-target={props.joinTarget || undefined}
      data-glass="float"
      aria-label={props.title}
      className={cn(
        'glass-float absolute flex origin-top-left cursor-default flex-col outline-1 transition-[outline-color] duration-150',
        props.stacked && !expanded ? 'rounded-none outline-offset-[-1px] shadow-none border-g-line border-t border-s' : 'rounded-nested',
        focused ? 'outline-g-accent/75' : 'outline-transparent hover:outline-g-accent/40',
        // The focused card is lit by the accent, as the kit lights anything that is "on".
        focused && '[--gl-tint:var(--g-accent)] [--gl-rim-a:32%] [--gl-low-a:44%]',
        props.joinTarget && 'outline-2 outline-g-accent',
      )}
      style={style}
      onDoubleClick={e => {
        const target = e.target as Element;
        if (target.closest('button:not([data-agent-card]), [role="button"], [data-memory-label], a, input, textarea:not(.xterm-helper-textarea), [contenteditable], [data-tile-resize]')) return;
        if (!expanded || target.closest('[data-tile-bar]')) props.onExpand();
      }}
      onPointerDownCapture={() => {
        if (!focused) props.onFocus();
      }}
      onDropCapture={e => { if (e.dataTransfer.files.length && !focused) props.onFocus(); }}
    >
      <header
        data-tile-bar
        style={{ zoom: barZoom, height: terminal ? 48 / barZoom : 40 }}
        className={cn(
          'flex flex-none items-center text-cap',
          terminal ? 'gap-0 px-1.5' : 'gap-1 ps-3.5 pe-2',
          expanded ? 'cursor-default' : 'cursor-grab active:cursor-grabbing',
        )}
        onPointerDown={startMove}
        title={expanded ? 'Double-click to return to the canvas' : props.onBarDrop
          ? 'Drag onto another chat header to join as tabs · Double-click to fill the work area' : 'Double-click to fill the work area'}
      >
        {expanded && (
          <button type="button" data-back-to-canvas onClick={props.onExpand} title="Return to canvas (Shift+Escape)"
            className="inline-flex h-7 flex-none items-center gap-1.5 rounded-pill bg-g-card-2 px-2.5 text-cap text-g-ink focus-visible:glass-focus">
            <Minimize2 className="size-3.5" /> {props.stacked ? 'Back to stack' : 'Back to canvas'}
          </button>
        )}
        <span className={cn('mx-1 inline-flex flex-none [&_svg]:size-3.5', focused ? 'text-g-accent' : 'text-g-muted')}>{props.icon}</span>
        <span className="mx-1 min-w-0 flex-1">
          <span data-tile-title data-stack-location={props.stacked && props.location ? '' : undefined}
            className="block truncate font-medium text-g-ink" title={props.title}>{props.location ?? props.title}</span>
        </span>
        {props.actions}
        {!expanded && <BarButton
          label="Full screen (double-click)"
          onClick={props.onExpand}
          data-tile-expand
        >
          <Maximize2 />
        </BarButton>}
        <BarButton label={tile.kind === 'terminal' ? 'Remove from canvas and keep the session running'
          : tile.kind === 'machine' ? 'Remove from canvas without stopping the machine' : 'Close card'} onClick={props.onClose} data-tile-close>
          <X />
        </BarButton>
      </header>

      {props.tabs && <div className="shrink-0" style={{ zoom: barZoom }}>{props.tabs}</div>}
      <div data-tile-body className="relative min-h-0 flex-1 overflow-hidden rounded-b-[inherit]">
        {props.children}
        {props.shield && (!focused || gesture) ? (
          // A web page takes every pointer and wheel event over it. Until its
          // card is the focused one the canvas keeps them, so the Space can be
          // moved and zoomed across it; a click here focuses the card.
          <div data-tile-shield className="absolute inset-0" />
        ) : null}
      </div>

      {expanded || props.stacked
        ? null
        : HANDLES.map((dir) => (
            <div
              key={dir}
              data-tile-resize={dir}
              className={cn('absolute touch-none', HANDLE_CLASS[dir])}
              onPointerDown={startResize(dir)}
            />
          ))}
    </section>
  );
}

/** A small clear button in a card's bar. */
export function BarButton({
  label,
  children,
  ...props
}: { label: string; children: ReactNode } & Omit<React.ComponentProps<'button'>, 'children' | 'aria-label'>) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            aria-label={label}
            className="inline-flex size-7 flex-none items-center justify-center rounded-pill text-g-muted outline-none glass-transition hover:bg-[var(--gl-row-hover-bg)] hover:text-g-ink focus-visible:glass-focus disabled:opacity-40 [&_svg]:size-3.5"
            {...props}
          />
        }
      >
        {children}
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}
