'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import { Collapsible as BaseCollapsible } from '@base-ui/react/collapsible';
import { ChevronDown } from 'lucide-react';
import { cn } from '@/lib/utils';
import { TaskIcon, type TaskStatus } from '@/components/ui/task';

export type ThoughtStep = { id: string; label: React.ReactNode; status: TaskStatus; detail?: React.ReactNode; duration?: string };

export type ChainOfThoughtProps = Omit<React.ComponentProps<'div'>, 'title'> & {
  steps: readonly ThoughtStep[];
  /** Header when nothing is running, e.g. "Searched the brain". */
  title?: React.ReactNode;
  defaultOpen?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
};

/**
 * Chain of Thought (SPEC §14.5): steps as they arrive (retrieval trace,
 * agent loop). The header names the running step and sweeps; done steps draw
 * their check; the list collapses.
 */
function ChainOfThought({ steps, title = 'Steps', defaultOpen = false, open, onOpenChange, className, ...props }: ChainOfThoughtProps) {
  const running = steps.find((s) => s.status === 'running');
  const done = steps.filter((s) => s.status === 'done').length;
  return (
    <div data-slot="chain-of-thought" data-running={running ? '' : undefined} className={cn('w-full text-[13px]', className)} {...props}>
      <BaseCollapsible.Root defaultOpen={defaultOpen} open={open} onOpenChange={onOpenChange}>
        <BaseCollapsible.Trigger className="group/cot flex w-full items-center gap-2 rounded-input py-1 text-start text-g-muted outline-none glass-transition hover:text-g-ink focus-visible:glass-focus">
          <span className={cn('min-w-0 truncate', running && 'glass-sweep-text')}>{running ? running.label : title}</span>
          <span className="flex-none text-faint tabular-nums">
            {done} of {steps.length}
          </span>
          <ChevronDown aria-hidden className="size-3.5 flex-none transition-[rotate] duration-[var(--dur-overlay)] group-data-[panel-open]/cot:rotate-180" />
        </BaseCollapsible.Trigger>
        <BaseCollapsible.Panel className="glass-collapse">
          <ol className="m-0 mt-1 flex list-none flex-col p-0" aria-live="polite">
            {steps.map((s, i) => (
              <li key={s.id} data-status={s.status} className="relative flex gap-2.5 pb-2.5 last:pb-0">
                {i < steps.length - 1 ? <span aria-hidden className="absolute start-[7.5px] top-5 bottom-0 w-px bg-g-line" /> : null}
                <span className={cn('relative mt-0.5 flex size-4 flex-none items-center justify-center', s.status === 'running' && 'rounded-full shadow-[0_0_10px_color-mix(in_srgb,var(--g-warn)_55%,transparent)]')}>
                  <TaskIcon status={s.status} />
                </span>
                <span className="flex min-w-0 flex-1 flex-col gap-1">
                  <span className={cn('flex items-baseline gap-2', s.status === 'skipped' || s.status === 'pending' ? 'text-g-muted' : 'text-g-ink')}>
                    <span className="min-w-0">{s.label}</span>
                    {s.duration ? <span className="ms-auto flex-none text-faint tabular-nums text-g-muted">{s.duration}</span> : null}
                  </span>
                  {s.detail ? <span className="text-faint text-g-muted">{s.detail}</span> : null}
                </span>
              </li>
            ))}
          </ol>
        </BaseCollapsible.Panel>
      </BaseCollapsible.Root>
    </div>
  );
}

export { ChainOfThought };
