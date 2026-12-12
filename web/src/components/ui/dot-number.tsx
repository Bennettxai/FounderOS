'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import { cn } from '@/lib/utils';
import { ABSENT, ABSENT_LABEL } from '@/lib/format';
import { DOT_GLYPHS, DOT_MAX, dotGap, dotHeight, dotText, dotWidth, fitDotSize } from '@/lib/dot-glyphs';
import { useCountUp } from '@/hooks/use-count-up';
import { useInView } from '@/hooks/use-in-view';

const TONE = { ink: 'fill-g-ink', accent: 'fill-g-accent', muted: 'fill-g-muted' } as const;

export type DotNumberProps = {
  /** null renders the absent mark (R11). Characters without a glyph fall back to text. */
  value: string | number | null;
  /** Dot size 3–7, or 'auto' to fit the container. */
  size?: number | 'auto';
  max?: number;
  tone?: keyof typeof TONE;
  label?: string;
  /** Roll the digits up on first view (default true). */
  count?: boolean;
  className?: string;
};

/**
 * Dot Number (SPEC §14.1.3): 5×7 dot-matrix numerals ported from GladOS. Dot
 * Digits: the count-up drives the digits and each changing dot crossfades
 * (dots are leaves).
 */
export function DotNumber({ value, size = 5, max = DOT_MAX, tone = 'ink', label, count = true, className }: DotNumberProps) {
  const final = value == null ? ABSENT : String(value);
  const [viewRef, inView] = useInView<HTMLSpanElement>();
  const counted = useCountUp(final, { start: count && inView });
  const shown = dotText(count ? counted : final);
  const [box, setBox] = React.useState<HTMLSpanElement | null>(null);
  const [fit, setFit] = React.useState<number | null>(null);
  const chars = dotText(final)?.length ?? 0;
  React.useEffect(() => {
    if (size !== 'auto' || !box) return;
    const ro = new ResizeObserver(() => setFit(fitDotSize(chars, box.clientWidth, max)));
    ro.observe(box);
    return () => ro.disconnect();
  }, [size, box, chars, max]);
  const s = size === 'auto' ? fit : size;
  const name = value == null ? `${label ? `${label}: ` : ''}${ABSENT_LABEL}` : `${label ? `${label}: ` : ''}${final}`;
  if (!dotText(final) || s == null || !shown) {
    return (
      <span ref={(el) => { viewRef(el); setBox(el); }} data-slot="dot-number" className={cn('inline-block text-display font-light tabular-nums text-g-ink', size === 'auto' && 'w-full', className)}>
        {/* a plain span can't carry aria-label: the visible text is hidden and the full name read instead */}
        <span aria-hidden>{final}</span>
        <span className="sr-only">{name}</span>
      </span>
    );
  }
  const g = dotGap(s);
  const step = s + g;
  const glyphW = 5 * s + 4 * g + 2 * g;
  const r = s / 2;
  return (
    <span ref={(el) => { viewRef(el); setBox(el); }} data-slot="dot-number" role="img" aria-label={name} className={cn('inline-flex', size === 'auto' && 'w-full', className)}>
      <svg width={dotWidth(shown.length, s)} height={dotHeight(s)} viewBox={`0 0 ${dotWidth(shown.length, s)} ${dotHeight(s)}`} className={cn('block overflow-visible', TONE[tone])} aria-hidden>
        {Array.from(shown).map((c, i) =>
          DOT_GLYPHS[c].flatMap((row, y) =>
            Array.from(row).map((bit, x) => (
              <circle
                key={`${i}-${y}-${x}`}
                cx={i * glyphW + x * step + r}
                cy={y * step + r}
                r={r}
                className="transition-[opacity] duration-[80ms]"
                opacity={bit === '1' ? 1 : 0}
              />
            )),
          ),
        )}
      </svg>
    </span>
  );
}
