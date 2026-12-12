'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import { ChevronDown, FileText, Globe } from 'lucide-react';
import { cn } from '@/lib/utils';

export type Source = { n: number; title: string; uri: string; abstract?: string | null; kind?: 'file' | 'web' };

/** Host for web links, last path segment for files: what a reader recognises. */
export function sourceLabel(uri: string): string {
  try {
    if (/^https?:/.test(uri)) return new URL(uri).host.replace(/^www\./, '');
  } catch {
    /* fall through */
  }
  return uri.split(/[\\/]/).filter(Boolean).pop() ?? uri;
}

export type SourcesProps = Omit<React.ComponentProps<'section'>, 'children'> & {
  sources: readonly Source[];
  onOpen?: (s: Source) => void;
  /** How many show before "Show n more" (default 3). */
  initial?: number;
  label?: string;
};

/**
 * Sources (SPEC §14.5): the numbered list under an answer. Each source is a
 * raised card; clicking opens it (the caller shows a preview sheet).
 */
function Sources({ sources, onOpen, initial = 3, label = 'Sources', className, ...props }: SourcesProps) {
  const [all, setAll] = React.useState(false);
  const listId = React.useId();
  if (!sources.length) return null;
  const shown = all ? sources : sources.slice(0, initial);
  return (
    <section data-slot="sources" aria-label={label} className={cn('flex flex-col gap-2', className)} {...props}>
      <p className="m-0 text-faint uppercase tracking-wider text-g-muted">
        {label} · {sources.length}
      </p>
      <ol id={listId} className="m-0 grid list-none gap-2 p-0 sm:grid-cols-2">
        {shown.map((s, i) => {
          const web = (s.kind ?? (/^https?:/.test(s.uri) ? 'web' : 'file')) === 'web';
          const Icon = web ? Globe : FileText;
          return (
            <li key={s.n} className="glass-arrive" style={{ ['--i' as string]: i }}>
              <button
                type="button"
                onClick={() => onOpen?.(s)}
                disabled={!onOpen}
                className="glass-face glass-raised glass-interactive flex w-full items-start gap-2.5 rounded-input p-3 text-start outline-none focus-visible:glass-focus disabled:cursor-default"
              >
                <span className="glass-convex flex size-5 flex-none items-center justify-center rounded-full bg-g-card-2 text-[10.5px] tabular-nums text-g-ink">{s.n}</span>
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="truncate text-[13px] text-g-ink">{s.title}</span>
                  <span className="flex items-center gap-1 truncate text-faint text-g-muted">
                    <Icon aria-hidden className="size-3 flex-none" />
                    {sourceLabel(s.uri)}
                  </span>
                  {s.abstract ? <span className="line-clamp-2 text-faint text-g-muted">{s.abstract}</span> : null}
                </span>
              </button>
            </li>
          );
        })}
      </ol>
      {sources.length > initial ? (
        <button
          type="button"
          aria-expanded={all}
          aria-controls={listId}
          onClick={() => setAll((a) => !a)}
          className="inline-flex w-fit items-center gap-1 rounded-pill px-2 py-1 text-faint text-g-muted outline-none glass-transition hover:text-g-ink focus-visible:glass-focus"
        >
          {all ? 'Show fewer' : `Show ${sources.length - initial} more`}
          <ChevronDown aria-hidden className={cn('size-3 transition-[rotate] duration-[var(--dur-overlay)]', all && 'rotate-180')} />
        </button>
      ) : null}
    </section>
  );
}

export { Sources };
