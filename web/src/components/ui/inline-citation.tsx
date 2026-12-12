'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import { cn } from '@/lib/utils';
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/ui/hover-card';
import { sourceLabel, type Source } from '@/components/ui/sources';

export type InlineCitationProps = { n: number; source?: Source; onOpen?: (s: Source | { n: number }) => void; className?: string };

/**
 * Inline Citation (SPEC §14.5): a small convex chip in running text. With a
 * source, hovering previews it; clicking opens it.
 */
function InlineCitation({ n, source, onOpen, className }: InlineCitationProps) {
  const chip = (
    <button
      type="button"
      data-slot="inline-citation"
      onClick={() => onOpen?.(source ?? { n })}
      aria-label={source ? `Source ${n}: ${source.title}` : `Source ${n}`}
      className={cn(
        'glass-convex mx-0.5 inline-flex h-[17px] min-w-[17px] translate-y-[-1px] items-center justify-center rounded-full bg-g-card-2 px-1 align-middle text-[10px] tabular-nums text-g-ink outline-none glass-transition hover:glass-hl focus-visible:glass-focus',
        className,
      )}
    >
      {n}
    </button>
  );
  if (!source) return chip;
  return (
    <HoverCard>
      <HoverCardTrigger delay={300} render={chip} />
      <HoverCardContent className="w-72 p-3">
        <p className="m-0 text-[13px] text-g-ink">{source.title}</p>
        <p className="m-0 mt-0.5 text-faint text-g-muted">{sourceLabel(source.uri)}</p>
        {source.abstract ? <p className="m-0 mt-2 line-clamp-4 text-faint text-g-muted">{source.abstract}</p> : null}
      </HoverCardContent>
    </HoverCard>
  );
}

/**
 * Turn "[1]" markers in streamed text into citation chips. Markers with no
 * matching source stay plain text (never a dead chip).
 */
function CitedText({ text, sources, onOpen }: { text: string; sources: readonly Source[]; onOpen?: InlineCitationProps['onOpen'] }) {
  const parts = text.split(/(\[\d{1,2}\])/g);
  return (
    <>
      {parts.map((p, i) => {
        const m = /^\[(\d{1,2})\]$/.exec(p);
        const s = m ? sources.find((x) => x.n === Number(m[1])) : undefined;
        return s ? <InlineCitation key={i} n={s.n} source={s} onOpen={onOpen} /> : <React.Fragment key={i}>{p}</React.Fragment>;
      })}
    </>
  );
}

export { InlineCitation, CitedText };
