import * as React from 'react';
import { CONDUCTOR_RING, conductorTicks, type DialSector } from './conductor';
import '../instrument/tokens.css';

/**
 * `<ConductorRing>` (B-46): the Conductor's static department tick ring as
 * SVG, sized around a Conductor body of `size` px. Each tick strokes in its
 * department's family token. Decorative: the agent's name and state live on
 * the creature's proxy.
 */
export function ConductorRing({ sectors, size, className, style }: { sectors: readonly DialSector[]; size: number; className?: string; style?: React.CSSProperties }) {
  const r = (size / 2) * CONDUCTOR_RING.radius;
  const half = r + CONDUCTOR_RING.length + 2;
  const ticks = React.useMemo(() => conductorTicks(sectors), [sectors]);
  return (
    <svg
      viewBox={`${-half} ${-half} ${half * 2} ${half * 2}`}
      width={half * 2}
      height={half * 2}
      className={className}
      style={style}
      aria-hidden="true"
      focusable="false"
      data-conductor-ring=""
    >
      {ticks.map((t, i) => {
        const a = (t.bearing * Math.PI) / 180;
        const sx = Math.sin(a);
        const cy = -Math.cos(a);
        return (
          <line
            key={i}
            x1={sx * r}
            y1={cy * r}
            x2={sx * (r + CONDUCTOR_RING.length)}
            y2={cy * (r + CONDUCTOR_RING.length)}
            data-tick-family={t.family}
            data-tick-bearing={t.bearing.toFixed(2)}
            style={{ stroke: `var(${t.token})`, strokeWidth: CONDUCTOR_RING.width }}
          />
        );
      })}
    </svg>
  );
}
