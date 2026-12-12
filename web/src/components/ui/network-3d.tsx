'use client';
import * as React from 'react';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.
import { cn } from '@/lib/utils';
import { isReducedMotion } from '@/hooks/use-reduced-motion';

/** A node on the unit sphere. `size` 0..1 sets its radius; `hot` glows in the accent. */
export type NetworkNode = { id: string; label: string; size: number; hot?: boolean; x: number; y: number; z: number; title?: string };
/** A link between two nodes (by id or index); `w` 0..1 is its strength. `dashed` for a weaker kind of tie. */
export type NetworkEdge = { a: string | number; b: string | number; w: number; dashed?: boolean };

export type Network3DProps = Omit<React.ComponentProps<'div'>, 'onSelect'> & {
  nodes: NetworkNode[];
  edges?: NetworkEdge[];
  /** Accessible name, e.g. "Creator network". */
  label: string;
  /** One or two sentences for screen readers: what the graph shows. */
  summary: string;
  /** Turn speed in radians per millisecond. 0.00011 is about one turn a minute. */
  yawSpeed?: number;
  /** Stop turning (the caller's own reason: a paused card, a sheet open over it). */
  paused?: boolean;
  /** How many of the largest nodes keep a label. */
  labelCount?: number;
  /** Arrows move through nodes by size; Enter or a click calls this. */
  onSelect?: (node: NetworkNode) => void;
  /** The text of the pill over the hovered or focused node. Defaults to its label. */
  describe?: (node: NetworkNode) => string;
  /** CSS tokens for the ink (nodes, edges, labels), the paper (label chips) and the hot glow. */
  inkVar?: string;
  paperVar?: string;
  hotVar?: string;
  /** Starting camera, radians. */
  initialYaw?: number;
  initialPitch?: number;
};

type Camera = { yaw: number; pitch: number };
export type Projected = { x: number; y: number; k: number; d: number };

/** Camera distance in sphere radii: enough perspective to read as 3D, never enough to distort. */
const DIST = 3.2;

/** Project a unit-sphere point through a turning camera. `d` is depth: 0 at the back, 1 at the front. */
export function projectPoint(p: { x: number; y: number; z: number }, cam: Camera, cx: number, cy: number, R: number): Projected {
  const cyw = Math.cos(cam.yaw), syw = Math.sin(cam.yaw), cp = Math.cos(cam.pitch), sp = Math.sin(cam.pitch);
  const x1 = p.x * cyw + p.z * syw;
  const z1 = -p.x * syw + p.z * cyw;
  const y2 = p.y * cp - z1 * sp;
  const z2 = p.y * sp + z1 * cp;
  const k = DIST / Math.max(0.6, DIST - z2);
  const d = Math.max(0, Math.min(1, (z2 + 1) / 2));
  return { x: cx + x1 * R * k, y: cy + y2 * R * k, k, d };
}

/** Node indexes, largest first (ties by label): the keyboard order and the labelled top k. */
export function orderBySize(nodes: NetworkNode[]): number[] {
  return nodes
    .map((n, i) => ({ n, i }))
    .sort((a, b) => b.n.size - a.n.size || a.n.label.localeCompare(b.n.label))
    .map((x) => x.i);
}

/** The node under a point, within 8 px of its rim; the front one wins a tie. -1 for none. */
export function pickNode(P: { x: number; y: number; r: number; d: number }[], x: number, y: number): number {
  let best = -1;
  let bd = Infinity;
  for (let i = 0; i < P.length; i++) {
    const d = Math.hypot(P[i].x - x, P[i].y - y) - P[i].r;
    if (d < 8 && (d < bd || (d === bd && P[i].d > P[best].d))) {
      best = i;
      bd = d;
    }
  }
  return best;
}

type Ink = { ink: string; paper: string; hot: string; font: string; glow: number };

function readInk(el: HTMLElement, inkVar: string, paperVar: string, hotVar: string): Ink {
  const probe = document.createElement('span');
  probe.style.cssText = `position:absolute;visibility:hidden;pointer-events:none;color:var(${inkVar});background-color:var(${paperVar});border-color:var(${hotVar})`;
  el.appendChild(probe);
  const cs = getComputedStyle(probe);
  const out = { ink: cs.color, paper: cs.backgroundColor, hot: cs.borderTopColor, font: cs.fontFamily };
  probe.remove();
  const n = (out.ink.match(/[\d.]+/g) ?? []).slice(0, 3).map(Number);
  const scale = /^color\(/.test(out.ink) ? 1 : 255;
  const lum = n.length === 3 ? (0.2126 * n[0] + 0.7152 * n[1] + 0.0722 * n[2]) / scale : 1;
  // a glow reads on a dark ground; on a light one a halo turns to a smudge
  return { ...out, glow: lum > 0.5 ? 1 : 0.3 };
}

const THEME_ATTRS = ['data-ground', 'data-mode', 'data-accent', 'data-transparency', 'class', 'style'];

/**
 * Network3D (L-W10-1): a slowly turning 3D network on a canvas, ported from GladOS's creator network. Nodes sit on
 * the unit sphere (the layout is the caller's). It turns only while nothing holds it: hover, a drag, keyboard focus,
 * being offscreen, a hidden tab and `paused` all stop the loop (no frame is drawn while stopped). Drag rotates it;
 * reduced motion draws one still frame. One tab stop: arrows move through nodes by size, Enter selects. Every colour
 * is a token, re-read when the ground, accent or mode changes. Nothing re-renders React per frame.
 */
function Network3D({
  nodes,
  edges = [],
  label,
  summary,
  yawSpeed = 0.00011,
  paused = false,
  labelCount = 3,
  onSelect,
  describe = (n) => n.label,
  inkVar = '--g-ink',
  paperVar = '--g-bg',
  hotVar = '--g-accent',
  initialYaw = 0.6,
  initialPitch = -0.32,
  className,
  ...props
}: Network3DProps) {
  const wrap = React.useRef<HTMLDivElement>(null);
  const canvas = React.useRef<HTMLCanvasElement>(null);
  const order = React.useMemo(() => orderBySize(nodes), [nodes]);
  const idx = React.useMemo(() => new Map(nodes.map((n, i) => [n.id, i])), [nodes]);
  const links = React.useMemo(
    () =>
      edges
        .map((e) => ({ a: typeof e.a === 'number' ? e.a : (idx.get(e.a) ?? -1), b: typeof e.b === 'number' ? e.b : (idx.get(e.b) ?? -1), w: Math.max(0, Math.min(1, e.w)), dashed: e.dashed }))
        .filter((e) => e.a >= 0 && e.b >= 0 && e.a < nodes.length && e.b < nodes.length),
    [edges, idx, nodes.length],
  );
  const st = React.useRef({
    yaw: initialYaw,
    pitch: initialPitch,
    hover: -1,
    focus: -1,
    drag: null as null | { x: number; y: number; moved: boolean; yaw: number; pitch: number },
    proj: [] as { x: number; y: number; r: number; d: number }[],
    ink: null as Ink | null,
    w: 0,
    h: 0,
    visible: true,
    inside: false,
    focused: false,
  });
  // React state only for what the DOM shows (the aria label), never per frame
  const [focusIdx, setFocusIdx] = React.useState(-1);
  const [hovering, setHovering] = React.useState(false);
  const live = React.useRef({ nodes, links, order, labelCount, describe, paused });
  live.current = { nodes, links, order, labelCount, describe, paused };

  const draw = React.useCallback(() => {
    const c = canvas.current;
    const el = wrap.current;
    const s = st.current;
    if (!c || !el || !s.w) return;
    const { nodes: N, links: L, order: O, labelCount: K, describe: D } = live.current;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const W = Math.round(s.w * dpr), H = Math.round(s.h * dpr);
    if (c.width !== W || c.height !== H) {
      c.width = W;
      c.height = H;
    }
    const g = c.getContext('2d');
    if (!g) return;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, s.w, s.h);
    if (!s.ink) s.ink = readInk(el, inkVar, paperVar, hotVar);
    const ink = s.ink;
    const { w, h } = s;
    const R = Math.min(w * 0.4, h * 0.36);
    const cam = { yaw: s.yaw, pitch: s.pitch };
    s.proj = N.map((n) => {
      const p = projectPoint(n, cam, w / 2, h / 2, R);
      return { x: p.x, y: p.y, r: (2.4 + 6 * Math.sqrt(Math.max(0, Math.min(1, n.size)))) * p.k, d: p.d };
    });
    const P = s.proj;
    const active = s.hover >= 0 ? s.hover : s.focus;
    g.lineCap = 'round';
    g.strokeStyle = ink.ink;
    for (const e of L) {
      const a = P[e.a], b = P[e.b];
      const lit = active >= 0 && (e.a === active || e.b === active);
      g.globalAlpha = lit ? 0.8 : (0.12 + 0.35 * e.w) * (0.3 + 0.7 * Math.min(a.d, b.d)) * (active >= 0 ? 0.45 : 1);
      g.lineWidth = lit ? 1.4 : 0.7 + 0.4 * e.w;
      g.setLineDash(e.dashed ? [2, 3] : []);
      g.beginPath();
      g.moveTo(a.x, a.y);
      g.lineTo(b.x, b.y);
      g.stroke();
    }
    g.setLineDash([]);
    const byDepth = N.map((_, i) => i).sort((a, b) => Number(a === active) - Number(b === active) || P[a].d - P[b].d);
    for (const i of byDepth) {
      const p = P[i], n = N[i];
      const fog = i === active ? 1 : 0.28 + 0.72 * p.d;
      const colour = n.hot ? ink.hot : ink.ink;
      g.save();
      if (n.hot) {
        g.shadowColor = ink.hot;
        g.shadowBlur = (14 * p.d + 4) * ink.glow;
      }
      g.fillStyle = colour;
      g.globalAlpha = (n.size > 0 ? 0.95 : 0.55) * fog;
      g.beginPath();
      g.arc(p.x, p.y, p.r, 0, Math.PI * 2);
      g.fill();
      g.restore();
      if (n.hot || i === active) {
        g.strokeStyle = colour;
        g.globalAlpha = (i === active ? 0.95 : 0.55) * fog;
        g.lineWidth = 1.2;
        g.beginPath();
        g.arc(p.x, p.y, p.r + 3.5, 0, Math.PI * 2);
        g.stroke();
      }
    }
    // the largest nodes stay labelled, faded with depth, so the graph reads without hovering
    g.font = `500 11px ${ink.font}`;
    g.textAlign = 'center';
    const boxes: { x: number; y: number; w: number; h: number }[] = [];
    for (const i of O.slice(0, K)) {
      if (i === active || !(N[i].size > 0)) continue;
      const p = P[i];
      const tw = g.measureText(N[i].label).width;
      const spots = [p.y + p.r + 4, p.y - p.r - 21].map((y) => ({ x: p.x - tw / 2 - 5, y, w: tw + 10, h: 17 }));
      const box = spots.find((b) => b.x >= 0 && b.x + b.w <= w && b.y >= 0 && b.y + b.h <= h && !boxes.some((o) => b.x < o.x + o.w && o.x < b.x + b.w && b.y < o.y + o.h && o.y < b.y + b.h));
      if (!box) continue;
      boxes.push(box);
      g.globalAlpha = 0.55;
      g.fillStyle = ink.paper;
      g.beginPath();
      g.roundRect(box.x, box.y, box.w, box.h, 8);
      g.fill();
      g.fillStyle = ink.ink;
      g.globalAlpha = 0.5 + 0.5 * p.d;
      g.fillText(N[i].label, p.x, box.y + 12.5);
    }
    g.textAlign = 'left';
    g.globalAlpha = 1;
    if (active >= 0 && P[active]) {
      const p = P[active];
      const text = D(N[active]);
      g.font = `600 12px ${ink.font}`;
      const pw = g.measureText(text).width + 14;
      const px = Math.max(4, Math.min(w - pw - 4, p.x - pw / 2));
      const py = Math.max(4, Math.min(h - 26, p.y - p.r - 30));
      g.save();
      g.globalAlpha = 0.92;
      g.fillStyle = ink.ink;
      g.beginPath();
      g.roundRect(px, py, pw, 22, 11);
      g.fill();
      g.globalAlpha = 1;
      g.globalCompositeOperation = 'destination-out';
      g.textBaseline = 'alphabetic';
      g.fillText(text, px + 7, py + 15);
      g.restore();
    }
  }, [inkVar, paperVar, hotVar]);

  // the loop: runs only while the graph should turn; anything that holds it stops the loop, and kick() restarts it
  const raf = React.useRef(0);
  const holding = React.useCallback(() => {
    const s = st.current;
    return live.current.paused || !s.visible || document.hidden || s.drag !== null || s.inside || s.focused || isReducedMotion() || !live.current.nodes.length;
  }, []);
  const kick = React.useCallback(() => {
    if (raf.current) return;
    let last = performance.now();
    const tick = (t: number) => {
      raf.current = 0;
      if (holding()) {
        draw();
        return;
      }
      st.current.yaw += Math.min(64, t - last) * yawSpeed;
      last = t;
      draw();
      raf.current = requestAnimationFrame(tick);
    };
    raf.current = requestAnimationFrame(tick);
  }, [draw, holding, yawSpeed]);

  React.useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const size = () => {
      const r = el.getBoundingClientRect();
      st.current.w = Math.round(r.width);
      st.current.h = Math.round(r.height);
      draw();
    };
    size();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(size) : null;
    ro?.observe(el);
    const io =
      typeof IntersectionObserver !== 'undefined'
        ? new IntersectionObserver(([e]) => {
            st.current.visible = e.isIntersecting;
            kick();
          })
        : null;
    io?.observe(el);
    const onVis = () => kick();
    document.addEventListener('visibilitychange', onVis);
    const mo = new MutationObserver(() => {
      st.current.ink = null;
      draw();
      kick();
    });
    mo.observe(document.documentElement, { attributes: true, attributeFilter: [...THEME_ATTRS, 'data-motion'] });
    kick();
    return () => {
      ro?.disconnect();
      io?.disconnect();
      mo.disconnect();
      document.removeEventListener('visibilitychange', onVis);
      cancelAnimationFrame(raf.current);
      raf.current = 0;
    };
  }, [draw, kick]);

  // new data or a change of `paused`: draw it and let the loop decide
  React.useEffect(() => {
    draw();
    kick();
  }, [nodes, links, paused, labelCount, draw, kick]);

  const local = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const onDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const { x, y } = local(e);
    st.current.drag = { x, y, moved: false, yaw: st.current.yaw, pitch: st.current.pitch };
    e.currentTarget.setPointerCapture?.(e.pointerId);
  };
  const onMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const { x, y } = local(e);
    const d = st.current.drag;
    if (d) {
      if (Math.hypot(x - d.x, y - d.y) > 4) d.moved = true;
      if (d.moved) {
        st.current.yaw = d.yaw + (x - d.x) * 0.008;
        st.current.pitch = Math.max(-1.2, Math.min(1.2, d.pitch + (y - d.y) * 0.008));
        draw();
      }
      return;
    }
    const i = pickNode(st.current.proj, x, y);
    if (i !== st.current.hover) {
      st.current.hover = i;
      draw();
    }
  };
  const onUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const d = st.current.drag;
    st.current.drag = null;
    if (d && !d.moved) {
      const { x, y } = local(e);
      const i = pickNode(st.current.proj, x, y);
      if (i >= 0) onSelect?.(nodes[i]);
    }
    kick();
  };
  // the pointer anywhere over the graph holds it, not only over a node
  const onEnter = () => {
    st.current.inside = true;
    setHovering(true);
  };
  const onLeave = () => {
    st.current.inside = false;
    st.current.hover = -1;
    setHovering(false);
    draw();
    kick();
  };

  const onKey = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (!order.length) return;
    const pos = order.indexOf(st.current.focus);
    if (['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp'].includes(e.key)) {
      e.preventDefault();
      const fwd = e.key === 'ArrowRight' || e.key === 'ArrowDown';
      const next = order[pos < 0 ? 0 : (pos + (fwd ? 1 : -1) + order.length) % order.length];
      st.current.focus = next;
      setFocusIdx(next);
      draw();
    } else if (e.key === 'Enter' && st.current.focus >= 0) {
      e.preventDefault();
      onSelect?.(nodes[st.current.focus]);
    } else if (e.key === 'Escape' && st.current.focus >= 0) {
      st.current.focus = -1;
      setFocusIdx(-1);
      draw();
      kick();
    }
  };
  const cur = focusIdx >= 0 ? nodes[focusIdx] : null;
  return (
    <div
      ref={wrap}
      data-slot="network-3d"
      data-held={hovering || focusIdx >= 0 ? '' : undefined}
      data-node-count={nodes.length}
      tabIndex={nodes.length ? 0 : -1}
      role="application"
      aria-roledescription="graph"
      aria-label={cur ? `${cur.title ?? describe(cur)}.${onSelect ? ' Enter opens it.' : ''}` : `${label}. ${summary}${nodes.length ? ` Arrow keys move through ${nodes.length} nodes${onSelect ? ', Enter opens one' : ''}.` : ''}`}
      onKeyDown={onKey}
      onFocus={() => {
        st.current.focused = true;
      }}
      onBlur={() => {
        st.current.focused = false;
        st.current.focus = -1;
        setFocusIdx(-1);
        draw();
        kick();
      }}
      className={cn('relative min-h-40 w-full touch-none select-none outline-none focus-visible:glass-focus rounded-nested', className)}
      {...props}
    >
      <canvas
        ref={canvas}
        width={0}
        height={0}
        aria-hidden="true"
        className="absolute inset-0 size-full cursor-grab active:cursor-grabbing"
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerEnter={onEnter}
        onPointerLeave={onLeave}
      />
      <p className="sr-only">{summary}</p>
    </div>
  );
}

export { Network3D };
