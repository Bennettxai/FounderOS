'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import { ListChecks } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { TaskIcon, type TaskStatus } from '@/components/ui/task';

export type PlanStep = { id: string; title: React.ReactNode; detail?: React.ReactNode; status?: TaskStatus };

export type PlanProps = Omit<React.ComponentProps<'div'>, 'title'> & {
  title: React.ReactNode;
  description?: React.ReactNode;
  steps: readonly PlanStep[];
  /** draft = waiting for the reader (shows the actions); running and done show progress. */
  state?: 'draft' | 'running' | 'done';
  onApprove?: () => void | Promise<void>;
  onRevise?: () => void;
  approveLabel?: string;
  reviseLabel?: string;
};

/**
 * Plan (SPEC §14.5): what the agent intends to do, as numbered steps. A draft
 * waits for Approve or Revise; once running, each step shows its status.
 */
function Plan({ title, description, steps, state = 'draft', onApprove, onRevise, approveLabel = 'Approve plan', reviseLabel = 'Revise', className, ...props }: PlanProps) {
  const [busy, setBusy] = React.useState(false);
  const done = steps.filter((s) => s.status === 'done').length;
  return (
    <div data-slot="plan" data-state={state} data-glass="page" className={cn('glass-face glass-raised flex w-full flex-col gap-3 rounded-nested p-4 text-[13px]', className)} {...props}>
      <div className="flex items-start gap-2.5">
        <span className="glass-well flex size-7 flex-none items-center justify-center rounded-[9px] text-g-muted">
          <ListChecks className="size-3.5" />
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <p className="m-0 text-body text-g-ink">{title}</p>
          {description ? <p className="m-0 text-faint text-g-muted">{description}</p> : null}
        </div>
        {state !== 'draft' ? (
          <span className="flex-none text-faint tabular-nums text-g-muted">
            {done} of {steps.length}
          </span>
        ) : null}
      </div>
      <ol className="m-0 flex list-none flex-col gap-1 p-0">
        {steps.map((s, i) => (
          <li key={s.id} className="flex items-start gap-2.5 rounded-input px-1 py-1">
            {state === 'draft' || !s.status ? (
              <span aria-hidden className="mt-px flex size-4 flex-none items-center justify-center text-faint tabular-nums text-g-muted">
                {i + 1}
              </span>
            ) : (
              <span className="mt-px flex size-4 flex-none items-center justify-center">
                <TaskIcon status={s.status} />
              </span>
            )}
            <span className="flex min-w-0 flex-col">
              <span className={cn(s.status === 'skipped' ? 'text-g-muted line-through' : 'text-g-ink')}>{s.title}</span>
              {s.detail ? <span className="text-faint text-g-muted">{s.detail}</span> : null}
            </span>
          </li>
        ))}
      </ol>
      {state === 'draft' && (onApprove || onRevise) ? (
        <div className="flex justify-end gap-2">
          {onRevise ? (
            <Button size="sm" variant="ghost" onClick={onRevise}>
              {reviseLabel}
            </Button>
          ) : null}
          {onApprove ? (
            <Button
              size="sm"
              variant="primary"
              busy={busy}
              onClick={async () => {
                setBusy(true);
                try {
                  await onApprove();
                } finally {
                  setBusy(false);
                }
              }}
            >
              {approveLabel}
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export { Plan };
