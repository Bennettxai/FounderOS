import { useEffect, useId, useRef } from 'react';
import { CONDUCTOR_ID } from '../../shared/org';

type Props = { id: string; size?: number; running?: boolean; moving?: boolean; selected?: boolean; sales?: boolean };

const shapes = [
  { name: 'drop', path: 'M51 5C64 5 92 37 92 56C92 80 73 93 50 93S8 79 8 55C8 34 37 5 51 5Z' },
  { name: 'pebble', path: 'M50 6a43 43 0 1 0 .1 0Z' },
  { name: 'facet', path: 'M22 16L58 9Q80 5 85 24L91 59Q95 78 77 83L42 91Q20 95 15 76L8 40Q5 21 22 16Z' },
  { name: 'bloom', path: 'M50 12C73 0 90 20 87 39C103 56 91 82 70 82C57 97 33 95 25 80C4 75 0 51 14 39C11 18 30 3 50 12Z' },
] as const;

export function gaze(dx: number, dy: number, size: number) {
  const length = Math.hypot(dx, dy, size || 1);
  return [Math.round(12 * dx / length), Math.round(12 * dy / length)];
}

export function GlassAgent({ id, size = 32, running, moving, selected, sales }: Props) {
  const lens = useId();
  const animate = running && moving;
  // Keep each face consistent across the sidebar, board and map.
  let hash = 0;
  for (const letter of id) hash = (31 * hash + letter.charCodeAt(0)) >>> 0;
  const conductor = id === CONDUCTOR_ID;
  const tracking = conductor && size >= 40 && !!moving;
  const eyes = useRef<SVGGElement>(null);
  useEffect(() => {
    const pupil = eyes.current;
    const face = pupil?.ownerSVGElement;
    if (!tracking || !pupil || !face) return;
    let pending = 0;
    const reset = () => {
      cancelAnimationFrame(pending);
      pupil.removeAttribute('transform');
    };
    const follow = (e: PointerEvent) => {
      if (e.pointerType === 'touch' || document.hidden) return;
      cancelAnimationFrame(pending);
      pending = requestAnimationFrame(() => {
        const { x, y, width, height } = face.getBoundingClientRect();
        if (!width) return;
        const [dx, dy] = gaze(e.clientX - x - width / 2, e.clientY - y - height / 2, width);
        pupil.setAttribute('transform', 'translate(' + dx + ' ' + dy + ')');
      });
    };
    window.addEventListener('pointermove', follow, true);
    document.documentElement.addEventListener('pointerleave', reset);
    return () => {
      window.removeEventListener('pointermove', follow, true);
      document.documentElement.removeEventListener('pointerleave', reset);
      reset();
    };
  }, [tracking]);
  const shape = shapes[conductor ? 1 : sales ? 0 : (hash >>> 3) % shapes.length]!;
  const color = conductor ? '#080910' : sales ? '#7840ce' : `var(--g-series-${1 + hash % 8})`;
  return <svg data-glass-agent={id} aria-hidden="true" width={size} height={size} viewBox="0 0 100 100"
    data-running={running || undefined} data-moving={animate || undefined} data-agent-shape={shape.name}
    className="pointer-events-none shrink-0" style={{ color }}>
    <defs>
      <radialGradient id={lens} cx=".32" cy=".22" r=".78">
        <stop stopColor={conductor ? '#30323d' : 'color-mix(in srgb, currentColor 43%, white)'} />
        <stop offset=".27" stopColor="currentColor" />
        <stop offset=".52" stopColor={conductor ? 'black' : 'color-mix(in srgb, currentColor 62%, #071525)'} />
        <stop offset=".81" stopColor="color-mix(in srgb, currentColor 38%, #071525)" />
        <stop offset="1" stopColor="color-mix(in srgb, currentColor 72%, var(--g-series-4))" />
      </radialGradient>
      <radialGradient id={lens + '-rim'}>
        <stop offset=".76" stopColor="white" stopOpacity="0" />
        <stop offset=".96" stopColor="white" stopOpacity=".2" />
        <stop offset="1" stopColor="white" stopOpacity=".6" />
      </radialGradient>
    </defs>
    {selected && <circle cx="50" cy="50" r="48" fill="none" stroke="var(--g-ink)" strokeWidth="3" />}
    <g className={animate ? 'motion-safe:animate-[gl-rise-sm_1.4s_ease-in-out_infinite_alternate]' : undefined}>
      <path d={shape.path} fill={`url(#${lens})`} />
      <path d={shape.path} fill={`url(#${lens}-rim)`} stroke="white" strokeOpacity=".42" strokeWidth="1.5" />
      <path d="M25 36Q37 12 66 23Q46 22 25 36Z" fill="white" opacity=".38" />
      <ellipse cx="35" cy="25" rx="7" ry="3" transform="rotate(-35 35 25)" fill="white" opacity=".9" />
      <circle cx="45" cy="19" r="1.7" fill="white" />
      <g ref={eyes} data-conductor-gaze={tracking || undefined}>
        <path d="M41 46v13M62 46v13" transform={conductor ? 'rotate(-25 51 52)' : hash % 2 ? 'rotate(7 51 52)' : 'rotate(-8 51 52)'}
          stroke="white" strokeWidth="9" strokeLinecap="round" />
      </g>
    </g>
    {running && <circle cx="82" cy="78" r="10" fill="var(--g-ok)" stroke="var(--g-bg)" strokeWidth="4" />}
  </svg>;
}
