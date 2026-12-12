'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import { Collapsible as BaseCollapsible } from '@base-ui/react/collapsible';
import { AlertCircle, ChevronDown, Clock, Wrench } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Spinner } from '@/components/ui/spinner';

export type ToolStatus = 'queued' | 'running' | 'done' | 'error';
const LABEL: Record<ToolStatus, string> = { queued: 'Queued', running: 'Running', done: 'Done', error: 'Failed' };

export type ToolProps = Omit<React.ComponentProps<'div'>, 'children'> & {
  name: string;
  status: ToolStatus;
  /** "2.4 s" */
  duration?: string;
  /** A one-line summary under the name. */
  summary?: React.ReactNode;
  input?: React.ReactNode;
  output?: React.ReactNode;
  defaultOpen?: boolean;
  statusLabels?: Partial<Record<ToolStatus, string>>;
};

function StatusIcon({ status }: { status: ToolStatus }) {
  if (status === 'running') return <Spinner size="xs" label="Running" />;
  if (status === 'error') return <AlertCircle aria-hidden className="size-3.5 text-g-err" />;
  if (status === 'queued') return <Clock aria-hidden className="size-3.5 text-g-muted" />;
  return (
    <svg viewBox="0 0 16 16" aria-hidden className="size-3.5 text-g-ok">
      <path d="M3.5 8.5 6.5 11.5 12.5 4.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" pathLength={1} className="glass-draw [--dur-draw:320ms]" />
    </svg>
  );
}

/**
 * Tool call (SPEC §14.4): running = warn rim and glow with a looping sweep;
 * done = the check draws in; error = err rim, no motion. Details collapse.
 */
function Tool({ name, status, duration, summary, input, output, defaultOpen, statusLabels, className, ...props }: ToolProps) {
  const label = statusLabels?.[status] ?? LABEL[status];
  const hasDetails = input != null || output != null;
  return (
    <div
      data-slot="tool"
      data-status={status}
      data-glass="page"
      className={cn(
        'glass-face glass-raised w-full rounded-nested text-[13px]',
        status === 'running' && 'glass-sweep [--gl-tint:var(--g-warn)] [--gl-rim-a:30%] [--gl-face-extra:0_0_18px_-8px_color-mix(in_srgb,var(--g-warn)_60%,transparent)]',
        status === 'error' && '[--gl-tint:var(--g-err)] [--gl-rim-a:30%]',
        className,
      )}
      {...props}
    >
      <BaseCollapsible.Root defaultOpen={defaultOpen} disabled={!hasDetails}>
        <BaseCollapsible.Trigger
          className={cn('flex w-full items-center gap-2.5 rounded-nested px-3.5 py-2.5 text-start outline-none focus-visible:glass-focus', hasDetails && 'cursor-pointer')}
        >
          <span className="glass-well flex size-7 flex-none items-center justify-center rounded-[9px] text-g-muted">
            <Wrench className="size-3.5" />
          </span>
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="truncate font-mono text-[12.5px] text-g-ink">{name}</span>
            {summary ? <span className="truncate text-faint text-g-muted">{summary}</span> : null}
          </span>
          <span className="flex flex-none items-center gap-1.5 text-faint text-g-muted">
            <StatusIcon status={status} />
            <span>{label}</span>
            {duration ? <span className="tabular-nums">· {duration}</span> : null}
          </span>
          {hasDetails ? <ChevronDown aria-hidden className="size-3.5 flex-none text-g-muted transition-[rotate] duration-[var(--dur-overlay)] [[data-panel-open]>&]:rotate-180" /> : null}
        </BaseCollapsible.Trigger>
        {hasDetails ? (
          <BaseCollapsible.Panel className="glass-collapse">
            <div className="flex flex-col gap-2 px-3.5 pb-3.5">
              {input != null ? (
                <div>
                  <p className="m-0 mb-1 text-faint uppercase tracking-wider text-g-muted">Input</p>
                  {input}
                </div>
              ) : null}
              {output != null ? (
                <div>
                  <p className="m-0 mb-1 text-faint uppercase tracking-wider text-g-muted">Output</p>
                  {output}
                </div>
              ) : null}
            </div>
          </BaseCollapsible.Panel>
        ) : null}
      </BaseCollapsible.Root>
    </div>
  );
}

export { Tool };
