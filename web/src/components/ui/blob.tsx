import * as React from 'react';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.
import { cn } from '@/lib/utils';

/**
 * Blob (SPEC §14.2.21, GladOS GBlob): a soft dot coloured by state. It encodes
 * state only, so it always carries the state in words. It is a leaf: it sits
 * inside its card and is drawn with a radial fill, not a blur filter. Live
 * breathes and running orbits; everything else is still. Reduced motion keeps
 * every state still.
 */
const STATES = {
  // health (FounderOS Blueprint stores and daemons, connection states)
  live: { color: 'var(--g-ok)', motion: 'breathe' },
  running: { color: 'var(--g-accent)', motion: 'orbit' },
  configured: { color: 'var(--g-accent)', motion: null },
  warn: { color: 'var(--g-warn)', motion: null },
  error: { color: 'var(--g-err)', motion: null },
  not_set_up: { color: 'var(--g-dim)', motion: null },
  off: { color: 'var(--g-track-soft)', motion: null },
  // content states (ported from GladOS)
  ready: { color: 'var(--g-ok)', motion: null },
  approved: { color: 'var(--g-series-3)', motion: null },
  draft: { color: 'var(--g-dim)', motion: null },
  // GladOS used --g-badge, which is too pale to see on the white ground
  sent: { color: 'var(--g-series-2)', motion: null },
} as const;

export type BlobState = keyof typeof STATES;
export const BLOB_STATES = Object.keys(STATES) as BlobState[];

export type BlobProps = Omit<React.ComponentProps<'span'>, 'children'> & {
  state: BlobState;
  /** The state in words, for assistive tech and the title: "OptimalEngine: live". */
  label: string;
  /** Diameter in px (default 28). */
  size?: number;
};

export function Blob({ state, label, size = 28, className, style, ...props }: BlobProps) {
  const s = STATES[state] ?? STATES.draft;
  return (
    <span
      data-slot="blob"
      data-state={state}
      role="img"
      aria-label={label}
      title={label}
      className={cn('relative inline-block shrink-0 rounded-full', s.motion === 'breathe' && 'glass-breathe-3', s.motion === 'orbit' && 'glass-orbit', className)}
      style={{ width: size, height: size, background: `radial-gradient(closest-side, ${s.motion === 'orbit' ? `color-mix(in srgb, ${s.color} 60%, transparent)` : s.color} 0%, color-mix(in srgb, ${s.color} ${s.motion === 'orbit' ? 30 : 55}%, transparent) 55%, transparent 100%)`, ...style }}
      {...props}
    >
      {s.motion === 'orbit' ? (
        // a brighter spot off centre makes the turn visible
        <span aria-hidden className="absolute rounded-full" style={{ width: size * 0.36, height: size * 0.36, left: size * 0.5, top: size * 0.14, background: `radial-gradient(closest-side, ${s.color} 0%, ${s.color} 45%, transparent 100%)` }} />
      ) : null}
    </span>
  );
}
