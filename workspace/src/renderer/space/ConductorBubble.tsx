import { X } from 'lucide-react';
import { useId, useLayoutEffect, useRef, type ReactNode } from 'react';
import { CONDUCTOR_ID } from '../../shared/org';
import { GlassAgent } from './GlassAgent';

type Box = Pick<DOMRect, 'left' | 'top' | 'width' | 'height'>;

// Convert screen coordinates to the tile's own units, including canvas zoom.
export function connector(frame: Box, width: number, hub: Box, card: Box, departments = 0) {
  if (!width || !frame.width || !hub.width) return;
  if (hub.left + hub.width <= frame.left || hub.left >= frame.left + frame.width ||
      hub.top + hub.height <= frame.top || hub.top >= frame.top + frame.height) return;
  const scale = width / frame.width;
  const x = hub.left + hub.width / 2, y = hub.top + hub.height / 2;
  const right = card.left + card.width, bottom = card.top + card.height;
  const side = x < card.left || x > right;
  if (!side && y >= card.top && y <= bottom) return;
  const pad = 18 / scale;
  const tx = side ? (x < card.left ? card.left : right) : Math.max(card.left + pad, Math.min(right - pad, x));
  const ty = side ? Math.max(card.top + pad, Math.min(bottom - pad, y)) : (y < card.top ? card.top : bottom);
  const radius = hub.width / 2, distance = Math.hypot(tx - x, ty - y);
  if (distance <= radius) return;
  // Leave through the first clockwise gap and clear the outer ring before turning.
  if (departments && x < card.left && tx - x > radius * 6) {
    const angle = Math.PI / Math.max(4, departments);
    const xAt = (r: number) => (x - frame.left + r * radius * Math.cos(angle)) * scale;
    const yAt = (r: number) => (y - frame.top + r * radius * Math.sin(angle)) * scale;
    const end = (tx - frame.left) * scale;
    const join = Math.min(yAt(6.5), (bottom - pad - frame.top) * scale);
    return `M${xAt(1)} ${yAt(1)} L${xAt(5.8)} ${yAt(5.8)} Q${xAt(6.5)} ${yAt(6.5)} ${end} ${join}`;
  }
  const ax = (x - frame.left + (tx - x) * radius / distance) * scale;
  const ay = (y - frame.top + (ty - y) * radius / distance) * scale;
  const bx = (tx - frame.left) * scale, by = (ty - frame.top) * scale;
  const mx = (ax + bx) / 2, my = (ay + by) / 2;
  return side ? `M${ax} ${ay} C${mx} ${ay} ${mx} ${by} ${bx} ${by}` : `M${ax} ${ay} C${ax} ${my} ${bx} ${my} ${bx} ${by}`;
}

export function ConductorBubble({ context, close, children, busy = false, moving = false }: {
  context: 'Orbit' | 'Memory'; close(): void; children: ReactNode; busy?: boolean; moving?: boolean;
}) {
  const tether = useId();
  const layer = useRef<HTMLDivElement>(null);
  const memory = context === 'Memory';
  useLayoutEffect(() => {
    const root = layer.current!, host = root.parentElement!;
    const path = root.querySelector('[data-conductor-tether]')!;
    const card = root.querySelector<HTMLElement>('[role="dialog"]')!;
    const connect = () => {
      const hub = host.querySelector(memory ? '[data-memory-conductor] > circle' : '[data-orbit-conductor]');
      const count = memory ? 0 : host.querySelectorAll('[data-orbit-team]').length;
      const d = hub && connector(root.getBoundingClientRect(), root.clientWidth, hub.getBoundingClientRect(), card.getBoundingClientRect(), count);
      if (d) path.setAttribute('d', d);
      else path.removeAttribute('d');
    };
    connect();
    const size = new ResizeObserver(connect);
    size.observe(root);
    size.observe(card);
    const view = new MutationObserver(connect);
    view.observe(host, { subtree: true, attributes: true,
      attributeFilter: memory ? ['data-ground', 'data-memory-section', 'data-flight', 'data-bearing', 'data-memory-elevation'] : ['viewBox'] });
    return () => { size.disconnect(); view.disconnect(); };
  }, [memory]);

  return <div ref={layer} className="conductor-overlay" data-memory-chat={memory || undefined}>
    <svg aria-hidden="true" className="absolute inset-0 h-full w-full" fill="none" strokeLinecap="round">
      <path id={tether} data-conductor-tether="" pathLength="1" stroke="var(--dashboard-blue)" strokeWidth={busy ? 2 : 1.35} />
      {busy && moving && <use data-chat-pulse="" className="orbit-flow" href={'#' + tether} strokeDasharray=".14 .86" />}
    </svg>
    <section className="glass-float conductor-conversation text-cap text-g-muted" role="dialog" aria-label={context + ' conversation'}
      onKeyDown={e => {
        if (e.key === 'Escape' && !e.nativeEvent.isComposing) { e.stopPropagation(); close(); }
      }}>
      <header className="flex shrink-0 items-center gap-2">
        <GlassAgent id={CONDUCTOR_ID} size={24} running={busy} />
        <h3 className="font-medium text-g-ink">Conductor</h3>
        <span role="status" className="truncate text-faint">{busy ? 'Working…' : context}</span>
        <button type="button" aria-label="Close Conductor" onClick={close}
          className="glass-row ms-auto rounded-pill p-1.5 hover:glass-row-hover focus-visible:glass-focus"><X className="size-4" /></button>
      </header>
      {children}
    </section>
  </div>;
}
