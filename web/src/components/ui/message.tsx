'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import { cn } from '@/lib/utils';

type From = 'user' | 'assistant' | 'agent' | 'system';
const Ctx = React.createContext<From>('assistant');

export type MessageProps = React.ComponentProps<'div'> & {
  from: From;
  /** Shown above the content for agents and assistants. */
  name?: React.ReactNode;
  avatar?: React.ReactNode;
  time?: string;
};

/**
 * Message (SPEC §14.4): user messages are convex faces; assistant and agent
 * messages sit clear on the ground; system lines are centred and muted. New
 * messages rise 4px.
 */
function Message({ from, name, avatar, time, className, children, ...props }: MessageProps) {
  if (from === 'system') {
    return (
      <div data-slot="message" data-from="system" role="note" className={cn('my-1 flex justify-center text-faint text-g-muted [animation:gl-rise-sm_var(--dur-overlay)_var(--ease-enter)]', className)} {...props}>
        {children}
      </div>
    );
  }
  const mine = from === 'user';
  return (
    <Ctx.Provider value={from}>
      <div
        data-slot="message"
        data-from={from}
        className={cn('group/message flex w-full gap-2.5 [animation:gl-rise-sm_var(--dur-overlay)_var(--ease-enter)]', mine ? 'justify-end' : 'justify-start', className)}
        {...props}
      >
        {!mine && avatar ? <div className="mt-0.5 flex-none">{avatar}</div> : null}
        <div className={cn('flex min-w-0 max-w-[min(640px,85%)] flex-col gap-1', mine && 'items-end')}>
          {!mine && (name || time) ? (
            <div className="flex items-baseline gap-2 px-0.5 text-faint text-g-muted">
              {name ? <span className="font-medium text-g-ink">{name}</span> : null}
              {time ? <time>{time}</time> : null}
            </div>
          ) : null}
          {children}
          {mine && time ? <time className="px-1 text-faint text-g-muted">{time}</time> : null}
        </div>
      </div>
    </Ctx.Provider>
  );
}

function MessageContent({ className, streaming, children, ...props }: React.ComponentProps<'div'> & { streaming?: boolean }) {
  const from = React.useContext(Ctx);
  const mine = from === 'user';
  return (
    <div
      data-slot="message-content"
      aria-busy={streaming || undefined}
      className={cn(
        'whitespace-pre-wrap break-words text-[14px] leading-relaxed text-g-ink [&_a]:text-g-accent-ink [&_a]:underline [&_code]:rounded-[5px] [&_code]:bg-g-well [&_code]:px-1 [&_code]:font-mono [&_code]:text-[12.5px]',
        mine ? 'glass-convex rounded-[20px] rounded-ee-[8px] bg-g-card-2 px-3.5 py-2' : 'px-0.5',
        className,
      )}
      {...props}
    >
      {children}
      {streaming ? <span aria-hidden className="glass-caret ms-0.5 inline-block h-[1.1em] w-[2px] translate-y-[3px] bg-g-accent shadow-[0_0_6px_var(--gl-glow)]" /> : null}
    </div>
  );
}

function MessageMeta({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="message-meta" className={cn('flex items-center gap-2 px-0.5 text-faint text-g-muted', className)} {...props} />;
}

function MessageActions({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="message-actions" className={cn('flex items-center gap-0.5 opacity-0 transition-opacity duration-[var(--dur-colour)] group-hover/message:opacity-100 focus-within:opacity-100', className)} {...props} />;
}

export { Message, MessageContent, MessageMeta, MessageActions };
