import * as React from 'react';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.
import { AlertCircle, Circle, MinusCircle } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Spinner } from '@/components/ui/spinner';

export type TaskStatus = 'pending' | 'running' | 'done' | 'error' | 'skipped';
const WORD: Record<TaskStatus, string> = { pending: 'Not started', running: 'In progress', done: 'Done', error: 'Failed', skipped: 'Skipped' };

/** A list of steps with a count (SPEC §14.4). */
function TaskList({ title, done, total, className, children, ...props }: Omit<React.ComponentProps<'div'>, 'title'> & { title?: React.ReactNode; done?: number; total?: number }) {
  return (
    <div data-slot="task-list" className={cn('flex w-full flex-col gap-1', className)} {...props}>
      {title || total != null ? (
        <div className="flex items-center justify-between px-1 pb-1 text-cap">
          <span className="text-g-ink">{title}</span>
          {/* a missing count is absent, never "0 of n" (R11) */}
          {total != null && done != null ? <span className="tabular-nums text-g-muted">{done} of {total}</span> : null}
        </div>
      ) : null}
      <ol className="m-0 flex list-none flex-col gap-0.5 p-0">{children}</ol>
    </div>
  );
}

function TaskIcon({ status }: { status: TaskStatus }) {
  if (status === 'running') return <Spinner size="xs" label="In progress" />;
  if (status === 'error') return <AlertCircle aria-hidden className="size-4 text-g-err" />;
  if (status === 'skipped') return <MinusCircle aria-hidden className="size-4 text-g-muted" />;
  if (status === 'pending') return <Circle aria-hidden className="size-4 text-g-dim" />;
  return (
    <svg viewBox="0 0 16 16" aria-hidden className="size-4 text-g-ok">
      <circle cx="8" cy="8" r="7" fill="none" stroke="currentColor" strokeOpacity=".35" strokeWidth="1.5" />
      <path d="M4.8 8.3 7 10.5 11.2 5.8" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" pathLength={1} className="glass-draw [--dur-draw:300ms]" />
    </svg>
  );
}

/** One step: running spins, done draws its check, skipped is muted. */
function Task({ status, title, detail, className, ...props }: Omit<React.ComponentProps<'li'>, 'title'> & { status: TaskStatus; title: React.ReactNode; detail?: React.ReactNode }) {
  return (
    <li data-slot="task" data-status={status} className={cn('flex items-start gap-2.5 rounded-input px-1 py-1.5', className)} {...props}>
      <span className="mt-0.5 flex size-4 flex-none items-center justify-center">
        <TaskIcon status={status} />
      </span>
      <span className="flex min-w-0 flex-col">
        <span className={cn('text-[13px]', status === 'skipped' || status === 'pending' ? 'text-g-muted' : 'text-g-ink', status === 'skipped' && 'line-through')}>
          {title}
          <span className="sr-only"> ({WORD[status]})</span>
        </span>
        {detail ? <span className={cn('text-faint', status === 'error' ? 'text-g-err' : 'text-g-muted')}>{detail}</span> : null}
      </span>
    </li>
  );
}

export { TaskList, Task, TaskIcon };
