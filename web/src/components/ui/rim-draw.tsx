'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import { cn } from '@/lib/utils';
import { useInView } from '@/hooks/use-in-view';

/**
 * Rim Draw (SPEC §8.7): an accent rim that draws from the bottom centre out
 * along both sides and meets at the top, then settles. For emphasis on a
 * face's arrival. Wrap the face; the rim is a leaf on top of it.
 */
export function RimDraw({ play = 'in-view', radius = 28, className, children }: { play?: boolean | 'in-view'; radius?: number; className?: string; children: React.ReactNode }) {
  const [viewRef, inView] = useInView<HTMLDivElement>();
  const [box, setBox] = React.useState<HTMLDivElement | null>(null);
  const [size, setSize] = React.useState({ w: 0, h: 0 });
  React.useEffect(() => {
    if (!box) return;
    const ro = new ResizeObserver(() => setSize({ w: box.clientWidth, h: box.clientHeight }));
    ro.observe(box);
    return () => ro.disconnect();
  }, [box]);
  const { w, h } = size;
  // The rim first paints undrawn, then arms a frame later; without this, play={true}
  // mounts the path already at offset 0 and there is nothing to transition from.
  const [armed, setArmed] = React.useState(false);
  const ready = w > 0;
  React.useEffect(() => {
    if (!ready) return;
    let raf = requestAnimationFrame(() => {
      raf = requestAnimationFrame(() => setArmed(true));
    });
    return () => cancelAnimationFrame(raf);
  }, [ready]);
  const on = armed && (play === 'in-view' ? inView : play);
  const r = Math.max(0, Math.min(radius, w / 2, h / 2) - 0.5);
  const o = 0.75;
  const left = `M${w / 2},${h - o}H${r + o}A${r},${r} 0 0 1 ${o},${h - r - o}V${r + o}A${r},${r} 0 0 1 ${r + o},${o}H${w / 2}`;
  const right = `M${w / 2},${h - o}H${w - r - o}A${r},${r} 0 0 0 ${w - o},${h - r - o}V${r + o}A${r},${r} 0 0 0 ${w - r - o},${o}H${w / 2}`;
  return (
    <div
      ref={(el) => {
        viewRef(el);
        setBox(el);
      }}
      data-slot="rim-draw"
      className={cn('relative', className)}
    >
      {children}
      {w > 0 ? (
        <svg aria-hidden width={w} height={h} className="pointer-events-none absolute inset-0 overflow-visible">
          {[left, right].map((d, i) => (
            <path
              key={i}
              d={d}
              pathLength={1}
              fill="none"
              stroke="var(--g-accent)"
              strokeWidth="1.5"
              strokeDasharray="1"
              className={cn('[filter:drop-shadow(0_0_6px_var(--gl-glow))] transition-[stroke-dashoffset,opacity] [transition-duration:var(--dur-draw),var(--dur-page)] [transition-delay:0ms,var(--dur-draw)] [transition-timing-function:var(--ease-enter)]', on ? 'opacity-50' : 'opacity-100')}
              style={{ strokeDashoffset: on ? 0 : 1 }}
            />
          ))}
        </svg>
      ) : null}
    </div>
  );
}
