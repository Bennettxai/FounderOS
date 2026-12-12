'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import { CheckCircle2, Clock, ShieldQuestion, XCircle } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { ErrorLine } from '@/components/ui/error-line';

export type ConfirmationStatus = 'pending' | 'approved' | 'denied' | 'expired';

export type ConfirmationProps = Omit<React.ComponentProps<'div'>, 'title'> & {
  title: React.ReactNode;
  description?: React.ReactNode;
  /** "$1.20" or "40 credits"; null renders nothing (never a made-up cost). */
  cost?: React.ReactNode | null;
  status: ConfirmationStatus;
  onApprove?: () => void | Promise<unknown>;
  onDeny?: () => void | Promise<unknown>;
  approveLabel?: string;
  denyLabel?: string;
  /** The outcome line for each decided status. */
  outcome?: Partial<Record<Exclude<ConfirmationStatus, 'pending'>, React.ReactNode>>;
};

const OUTCOME = { approved: 'Approved', denied: 'Denied', expired: 'Expired: nothing was done' } as const;

/**
 * An approval inline in the chat (SPEC §14.4). Pending: an accent rim and two
 * buttons. Decided: the buttons go and the outcome shows as a toned line.
 */
function Confirmation({ title, description, cost, status, onApprove, onDeny, approveLabel = 'Approve', denyLabel = 'Deny', outcome, className, ...props }: ConfirmationProps) {
  const [busy, setBusy] = React.useState<'approve' | 'deny' | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const run = async (which: 'approve' | 'deny', fn?: () => void | Promise<unknown>) => {
    setError(null);
    try {
      const r = fn?.();
      if (r && typeof (r as Promise<unknown>).then === 'function') {
        setBusy(which);
        await r;
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };
  const decided = status !== 'pending';
  const Icon = status === 'approved' ? CheckCircle2 : status === 'denied' ? XCircle : status === 'expired' ? Clock : ShieldQuestion;
  return (
    <div
      data-slot="confirmation"
      data-status={status}
      data-glass="page"
      role="group"
      aria-label={typeof title === 'string' ? title : 'Approval'}
      className={cn(
        'glass-face glass-raised flex w-full flex-col gap-3 rounded-nested p-4',
        status === 'pending' && '[--gl-tint:var(--g-accent)] [--gl-rim-a:32%] [--gl-low-a:44%] [--gl-face-extra:0_0_18px_-8px_var(--gl-glow)]',
        className,
      )}
      {...props}
    >
      <div className="flex items-start gap-3">
        <Icon aria-hidden className={cn('mt-0.5 size-4 flex-none', status === 'approved' ? 'text-g-ok' : status === 'denied' ? 'text-g-err' : status === 'expired' ? 'text-g-muted' : 'text-g-accent')} />
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <span className="text-[13.5px] font-medium text-g-ink">{title}</span>
            {cost != null ? <span className="text-cap tabular-nums text-g-muted">{cost}</span> : null}
          </div>
          {description ? <p className="m-0 text-cap text-g-muted">{description}</p> : null}
        </div>
      </div>
      {decided ? (
        <p role="status" className={cn('m-0 ps-7 text-cap', status === 'approved' ? 'text-g-ok' : status === 'denied' ? 'text-g-err' : 'text-g-muted')}>
          {outcome?.[status] ?? OUTCOME[status]}
        </p>
      ) : (
        <div className="flex gap-2 ps-7">
          <Button size="sm" variant="primary" busy={busy === 'approve'} disabled={busy === 'deny'} onClick={() => run('approve', onApprove)}>
            {approveLabel}
          </Button>
          <Button size="sm" variant="ghost" busy={busy === 'deny'} disabled={busy === 'approve'} onClick={() => run('deny', onDeny)}>
            {denyLabel}
          </Button>
        </div>
      )}
      {error ? <ErrorLine live className="ps-7">{error}</ErrorLine> : null}
    </div>
  );
}

export { Confirmation };
