'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import { Collapsible as BaseCollapsible } from '@base-ui/react/collapsible';
import { ArrowUpRight, ChevronDown, CornerDownRight } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { TaskIcon } from '@/components/ui/task';

export type SubagentStatus = 'queued' | 'running' | 'awaiting' | 'done' | 'error';
const LABEL: Record<SubagentStatus, string> = { queued: 'Queued', running: 'Working', awaiting: 'Needs approval', done: 'Done', error: 'Failed' };
const ICON = { queued: 'pending', running: 'running', awaiting: 'pending', done: 'done', error: 'error' } as const;

export type SubagentProps = Omit<React.ComponentProps<'div'>, 'children'> & {
  /** `avatar`: an image URL, or any node (an animated face) drawn inside the kit's avatar frame, at its size and ring. */
  agent: { name: string; role?: string; avatar?: string | React.ReactNode | null };
  /** What was asked of it. */
  request: React.ReactNode;
  status: SubagentStatus;
  /** The reply that came back (collapsible). */
  result?: React.ReactNode;
  duration?: string;
  onOpen?: () => void;
  openLabel?: string;
  statusLabels?: Partial<Record<SubagentStatus, string>>;
};

/**
 * Subagent (SPEC §14.5): a delegated run. A raised face that names the agent
 * and the request; working sweeps like a tool; the reply folds out.
 */
function Subagent({ agent, request, status, result, duration, onOpen, openLabel = 'Open run', statusLabels, className, ...props }: SubagentProps) {
  const initials = agent.name.split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase();
  return (
    <div
      data-slot="subagent"
      data-status={status}
      data-glass="page"
      className={cn(
        'glass-face glass-raised w-full rounded-nested text-[13px]',
        status === 'running' && 'glass-sweep [--gl-tint:var(--g-warn)] [--gl-rim-a:30%]',
        status === 'awaiting' && '[--gl-tint:var(--g-accent)] [--gl-rim-a:34%]',
        status === 'error' && '[--gl-tint:var(--g-err)] [--gl-rim-a:30%]',
        className,
      )}
      {...props}
    >
      <BaseCollapsible.Root disabled={result == null}>
        <div className="flex items-center gap-2.5 px-3.5 pt-3">
          <Avatar size="sm">
            {typeof agent.avatar === 'string' ? <AvatarImage src={agent.avatar} alt="" /> : null}
            {agent.avatar && typeof agent.avatar !== 'string' ? (
              <span data-slot="avatar-node" className="flex size-full items-center justify-center overflow-hidden rounded-[inherit]">
                {agent.avatar}
              </span>
            ) : (
              <AvatarFallback>{initials}</AvatarFallback>
            )}
          </Avatar>
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="truncate text-g-ink">Delegated to {agent.name}</span>
            {agent.role ? <span className="truncate text-faint text-g-muted">{agent.role}</span> : null}
          </span>
          <span className="flex flex-none items-center gap-1.5 text-faint text-g-muted">
            <TaskIcon status={ICON[status]} />
            {statusLabels?.[status] ?? LABEL[status]}
            {duration ? <span className="tabular-nums">· {duration}</span> : null}
          </span>
        </div>
        <p className="m-0 flex gap-1.5 px-3.5 pt-2 text-g-muted">
          <CornerDownRight aria-hidden className="mt-0.5 size-3.5 flex-none" />
          <span className="line-clamp-2">{request}</span>
        </p>
        <div className="flex items-center gap-2 px-2 pt-1 pb-2">
          {result != null ? (
            <BaseCollapsible.Trigger className="group/sa inline-flex items-center gap-1 rounded-pill px-2 py-1 text-faint text-g-muted outline-none glass-transition hover:text-g-ink focus-visible:glass-focus">
              Reply
              <ChevronDown aria-hidden className="size-3 transition-[rotate] duration-[var(--dur-overlay)] group-data-[panel-open]/sa:rotate-180" />
            </BaseCollapsible.Trigger>
          ) : null}
          {onOpen ? (
            <button type="button" onClick={onOpen} className="ms-auto inline-flex items-center gap-1 rounded-pill px-2 py-1 text-faint text-g-muted outline-none glass-transition hover:text-g-ink focus-visible:glass-focus">
              {openLabel}
              <ArrowUpRight aria-hidden className="size-3" />
            </button>
          ) : null}
        </div>
        {result != null ? (
          <BaseCollapsible.Panel className="glass-collapse">
            <div className="mx-3.5 mb-3.5 rounded-input glass-well p-3 text-g-ink">{result}</div>
          </BaseCollapsible.Panel>
        ) : null}
      </BaseCollapsible.Root>
    </div>
  );
}

export { Subagent };
