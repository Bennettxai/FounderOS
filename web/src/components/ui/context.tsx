'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import { cn } from '@/lib/utils';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { SERIES } from '@/components/ui/chart';

export type ContextPart = { label: string; tokens: number };

export type ContextProps = {
  /** Tokens in the next request; null when the model doesn't report it. */
  used: number | null;
  /** The model's context window in tokens. */
  window: number;
  parts?: readonly ContextPart[];
  /** Cost of the conversation so far, or null when unpriced. */
  cost?: string | null;
  model?: string;
  className?: string;
};

const fmt = (n: number) => new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 }).format(n);

/**
 * Context (SPEC §14.5): a small ring of how full the context window is (warn
 * past 80 %, err past 95 %), opening to the breakdown by part.
 */
function Context({ used, window: max, parts = [], cost, model, className }: ContextProps) {
  const pct = used == null ? null : Math.min(100, (used / max) * 100);
  const tone = pct == null ? 'stroke-g-muted' : pct >= 95 ? 'stroke-g-err' : pct >= 80 ? 'stroke-g-warn' : 'stroke-g-accent';
  const r = 7;
  const c = 2 * Math.PI * r;
  const name = pct == null ? 'Context: not reported' : `Context: ${Math.round(pct)} % of ${fmt(max)} tokens`;
  const total = parts.reduce((a, p) => a + p.tokens, 0);
  return (
    <Popover>
      <PopoverTrigger
        data-slot="context"
        aria-label={name}
        className={cn('inline-flex h-7 items-center gap-1.5 rounded-pill px-2 text-faint tabular-nums text-g-muted outline-none glass-transition hover:text-g-ink focus-visible:glass-focus', className)}
      >
        <svg viewBox="0 0 18 18" aria-hidden className="size-4 -rotate-90">
          <circle cx="9" cy="9" r={r} fill="none" stroke="var(--g-well)" strokeWidth="2.5" />
          {pct != null ? <circle cx="9" cy="9" r={r} fill="none" strokeWidth="2.5" strokeLinecap="round" strokeDasharray={`${(pct / 100) * c} ${c}`} className={cn(tone, 'transition-[stroke-dasharray] duration-[var(--dur-overlay)]')} /> : null}
        </svg>
        {pct == null ? '—' : `${Math.round(pct)} %`}
      </PopoverTrigger>
      <PopoverContent className="w-72 p-3.5" side="top">
        <div className="flex items-baseline justify-between">
          <span className="text-[13px] text-g-ink">Context window</span>
          <span className="text-faint tabular-nums text-g-muted">{used == null ? 'Not reported' : `${fmt(used)} / ${fmt(max)}`}</span>
        </div>
        {model ? <p className="m-0 mt-0.5 text-faint text-g-muted">{model}</p> : null}
        {parts.length && total ? (
          <>
            <div role="img" aria-label={parts.map((p) => `${p.label} ${fmt(p.tokens)}`).join(', ')} className="glass-track mt-3 flex h-2 w-full gap-[2px] overflow-hidden rounded-pill">
              {parts.map((p, i) => (
                <span key={p.label} className="h-full" style={{ width: `${(p.tokens / max) * 100}%`, background: SERIES[i % SERIES.length] }} />
              ))}
            </div>
            <ul className="m-0 mt-2.5 flex list-none flex-col gap-1 p-0 text-faint">
              {parts.map((p, i) => (
                <li key={p.label} className="flex items-center gap-2 text-g-muted">
                  <span aria-hidden className="size-2 rounded-full" style={{ background: SERIES[i % SERIES.length] }} />
                  {p.label}
                  <span className="ms-auto tabular-nums text-g-ink">{fmt(p.tokens)}</span>
                </li>
              ))}
            </ul>
          </>
        ) : null}
        {cost !== undefined ? (
          <div className="mt-3 flex justify-between border-t border-g-line pt-2.5 text-faint">
            <span className="text-g-muted">This conversation</span>
            <span className="tabular-nums text-g-ink">{cost ?? 'Not priced yet'}</span>
          </div>
        ) : null}
      </PopoverContent>
    </Popover>
  );
}

export { Context };
