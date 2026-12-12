'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import { cn } from '@/lib/utils';
import { useInView } from '@/hooks/use-in-view';

/** Past this many dots the cloud stops and the label says how many are shown. */
export const DOT_CLOUD_CAP = 192;

export type DotCloudProps = {
  /** Dots in the cloud, one per item. null or 0 renders nothing: the figure beside it already says so. */
  total: number | null;
  /** How many of them are lit (drawn first). null is not known: every dot is hollow and the name says so, never 0 lit. */
  lit: number | null;
  /** What a dot is and what lit means: "31 of 100 ideas alike". */
  label: string;
  /** Dot size in px (default 4). */
  dot?: number;
  className?: string;
};

/**
 * Dot Cloud (SPEC §14.2.20, GladOS GDotCloud): an unordered count, one dot
 * per item, lit dots first. Display-only: it is one image with its label. On
 * first view the lit dots fill in order.
 */
export function DotCloud({ total, lit, label, dot = 4, className }: DotCloudProps) {
  const [ref, inView] = useInView<HTMLDivElement>();
  const n = Math.max(0, Math.min(DOT_CLOUD_CAP, Math.floor(total ?? 0)));
  if (n === 0) return null;
  const known = lit != null && Number.isFinite(lit);
  const on = known ? Math.max(0, Math.min(n, Math.floor(lit))) : 0;
  const notes = [(total ?? 0) > DOT_CLOUD_CAP ? `first ${DOT_CLOUD_CAP} shown` : '', known ? '' : 'lit: no data'].filter(Boolean);
  const text = notes.length ? `${label} (${notes.join('; ')})` : label;
  return (
    <div
      ref={ref}
      data-slot="dot-cloud"
      data-lit={known ? undefined : 'unknown'}
      role="img"
      aria-label={text}
      title={text}
      className={cn('grid min-w-24 flex-1 content-start justify-start gap-[3px]', className)}
      style={{ gridTemplateColumns: `repeat(auto-fill, ${dot}px)` }}
    >
      {Array.from({ length: n }, (_, i) => (
        <span
          key={i}
          data-on={i < on || undefined}
          className={cn(
            'block rounded-full',
            // not known: hollow, like an absent value elsewhere, so it never reads as "none lit"
            !known ? 'shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--g-ink)_40%,transparent)]' : i < on ? 'bg-g-ink' : 'bg-[color-mix(in_srgb,var(--g-ink)_18%,transparent)]',
            i < on && (inView ? '[animation:gl-fade_var(--dur-overlay)_var(--ease-enter)_backwards]' : 'opacity-0'),
          )}
          style={{ width: dot, height: dot, animationDelay: i < on ? `${Math.min(i * 12, 720)}ms` : undefined }}
        />
      ))}
    </div>
  );
}
