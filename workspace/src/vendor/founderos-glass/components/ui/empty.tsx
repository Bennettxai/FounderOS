import * as React from 'react';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.
import { cn } from '@/lib/utils';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';

/**
 * Empty (SPEC §12.23). Honest states are built in:
 * - `empty`: nothing yet, with an optional `action`
 * - `unconfigured`: with `setupHref`, a "Not configured" badge and a Set up link (never a fake "connected" state)
 * - `error`: with `onRetry`, a Retry button that shows busy while `retryBusy`
 * Without those props the parts compose freely (EmptyContent for your own controls).
 */
export type EmptyProps = React.ComponentProps<'div'> & {
  kind?: 'empty' | 'unconfigured' | 'error';
  inline?: boolean;
  /** Controls after the content (any kind). */
  action?: React.ReactNode;
  /** `unconfigured`: where to set it up. Adds the badge and the link. */
  setupHref?: string;
  /** `unconfigured`: one line on what setting up needs. */
  setupHint?: React.ReactNode;
  setupLabel?: string;
  notConfiguredLabel?: string;
  /** `error`: adds a Retry button. */
  onRetry?: () => void;
  retryBusy?: boolean;
  retryLabel?: string;
};

function Empty({
  className,
  kind = 'empty',
  inline,
  action,
  setupHref,
  setupHint,
  setupLabel = 'Set up',
  notConfiguredLabel = 'Not configured',
  onRetry,
  retryBusy,
  retryLabel = 'Retry',
  children,
  ...props
}: EmptyProps) {
  const setup = kind === 'unconfigured' && setupHref;
  const retry = kind === 'error' && onRetry;
  return (
    <div
      data-slot="empty"
      data-kind={kind}
      className={cn(
        'flex flex-col items-center justify-center gap-2 text-center',
        inline ? 'p-4' : 'min-h-[180px] px-4 py-6',
        className,
      )}
      {...props}
    >
      {children}
      {setup ? (
        <>
          <Badge variant="outline">{notConfiguredLabel}</Badge>
          {setupHint ? <EmptyDescription>{setupHint}</EmptyDescription> : null}
        </>
      ) : null}
      {setup || retry || action ? (
        <EmptyContent>
          {setup ? (
            <Button size="sm" render={<a href={setupHref} />}>
              {setupLabel}
            </Button>
          ) : null}
          {retry ? (
            <Button size="sm" busy={retryBusy} onClick={onRetry}>
              {retryLabel}
            </Button>
          ) : null}
          {action}
        </EmptyContent>
      ) : null}
    </div>
  );
}

function EmptyHeader({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="empty-header" className={cn('flex max-w-md flex-col items-center gap-2', className)} {...props} />;
}

function EmptyMedia({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="empty-media"
      aria-hidden
      className={cn('glass-well mb-1 flex size-11 items-center justify-center rounded-well text-g-muted [&_svg]:size-5', className)}
      {...props}
    />
  );
}

function EmptyTitle({ className, ...props }: React.ComponentProps<'p'>) {
  return <p data-slot="empty-title" className={cn('m-0 text-card-title font-light text-g-ink', className)} {...props} />;
}

function EmptyDescription({ className, ...props }: React.ComponentProps<'p'>) {
  return <p data-slot="empty-description" className={cn('m-0 max-w-[28rem] text-cap text-g-muted', className)} {...props} />;
}

function EmptyContent({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="empty-content" className={cn('mt-2 flex flex-wrap items-center justify-center gap-2', className)} {...props} />;
}

export { Empty, EmptyHeader, EmptyMedia, EmptyTitle, EmptyDescription, EmptyContent };
