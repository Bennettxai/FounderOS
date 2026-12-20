import { useId } from 'react';
import { CONDUCTOR_ID } from '../../shared/org';

type Props = { id: string; size?: number; running?: boolean; moving?: boolean; selected?: boolean };

// Identity follows the agent between views, even when the roster changes order.
function tint(id: string) {
  if (id === CONDUCTOR_ID) return 'white';
  let hash = 0;
  for (const letter of id) hash = (31 * hash + letter.charCodeAt(0)) >>> 0;
  return `var(--g-series-${1 + hash % 8})`;
}

export function GlassAgent({ id, size = 32, running, moving, selected }: Props) {
  const lens = useId();
  const animate = running && moving;
  return <svg data-glass-agent={id} aria-hidden="true" width={size} height={size} viewBox="0 0 100 100"
    data-running={running || undefined} data-moving={animate || undefined}
    className="pointer-events-none shrink-0" style={{ color: tint(id) }}>
    <defs>
      <radialGradient id={lens} cx=".32" cy=".22" r=".78">
        <stop stopColor="color-mix(in srgb, currentColor 43%, white)" />
        <stop offset=".43" stopColor="currentColor" />
        <stop offset=".74" stopColor="color-mix(in srgb, currentColor 76%, var(--g-series-5))" />
        <stop offset=".92" stopColor="color-mix(in srgb, currentColor 42%, black)" />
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
      <circle cx="50" cy="49" r="43" fill={`url(#${lens})`} />
      <circle cx="50" cy="49" r="43" fill={`url(#${lens}-rim)`} />
      <path d="M12 34C23 2 75 1 86 31Q59 14 12 34Z" fill="white" opacity=".22" />
      <ellipse cx="32" cy="22" rx="7" ry="3" transform="rotate(-32 32 22)" fill="white" opacity=".87" />
      <circle cx="42" cy="17" r="1.6" fill="white" />
      <path d="M38 46v10M62 46v10" stroke="color-mix(in srgb, var(--g-series-5) 19%, black)" strokeWidth="8" strokeLinecap="round" />
      <path d="M37 45v2M61 45v2" stroke="white" strokeWidth="2" strokeOpacity=".65" strokeLinecap="round" />
    </g>
    {running && <circle cx="82" cy="78" r="10" fill="var(--g-ok)" stroke="var(--g-bg)" strokeWidth="4" />}
  </svg>;
}
