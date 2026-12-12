import * as React from 'react';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.
import { AlertCircle } from 'lucide-react';
import { cn } from '@/lib/utils';
import { BigNumber } from '@/components/ui/big-number';
import { Skeleton } from '@/components/ui/skeleton';

export type StatState = 'ready' | 'loading' | 'error' | 'unconfigured';

export type StatProps = Omit<React.ComponentProps<'div'>, 'children'> & {
  label: React.ReactNode;
  /** null renders absent, never 0 (R11). */
  value: string | number | null;
  unit?: React.ReactNode;
  /** Where the number comes from ("from Stripe"). Required: every number has a source. */
  source: string;
  delta?: React.ReactNode;
  state?: StatState;
  /** What's missing when unconfigured, shown in the title. */
  missing?: string;
  setupHref?: string;
  href?: string;
  variant?: 'plain' | 'card';
};

/** A labelled figure with its source and an optional delta (SPEC §14.1.6). */
function Stat({ label, value, unit, source, delta, state = 'ready', missing, setupHref, href, variant = 'plain', className, ...props }: StatProps) {
  const title = state === 'unconfigured' ? `${source} · not configured${missing ? `: ${missing}` : ''}` : state === 'error' ? `${source} · could not load` : source;
  const Tag = (href ? 'a' : 'div') as React.ElementType;
  return (
    <Tag
      data-slot="stat"
      data-state={state}
      data-glass={variant === 'card' ? 'page' : undefined}
      href={href}
      title={title}
      className={cn(
        'flex min-w-0 flex-col gap-2 text-start no-underline',
        variant === 'card' && 'glass-face rounded-nested p-5',
        href && 'glass-interactive outline-none focus-visible:glass-focus',
        className,
      )}
      {...props}
    >
      <span className="text-cap text-g-muted">{label}</span>
      {state === 'loading' ? (
        <Skeleton shape="input" height={28} width="60%" />
      ) : (
        <span className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
          <BigNumber size="title" value={state === 'unconfigured' || state === 'error' ? null : value} unit={unit} />
          {state === 'ready' ? delta : null}
        </span>
      )}
      <span className="flex items-center gap-1.5 text-faint text-g-muted">
        {state === 'error' ? <AlertCircle aria-hidden className="size-3 text-g-err" /> : null}
        {state === 'unconfigured' ? (
          setupHref ? (
            <a href={setupHref} className="rounded-[4px] text-g-accent-ink underline-offset-2 outline-none hover:underline focus-visible:glass-focus">
              Not configured · Set up
            </a>
          ) : (
            'Not configured'
          )
        ) : state === 'error' ? (
          'Could not load'
        ) : (
          source
        )}
      </span>
    </Tag>
  );
}

export { Stat };
