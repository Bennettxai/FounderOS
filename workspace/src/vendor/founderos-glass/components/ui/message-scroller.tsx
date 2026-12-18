'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import { ArrowDown } from 'lucide-react';
import { cn } from '@/lib/utils';
import { isReducedMotion } from '@/hooks/use-reduced-motion';

const reducedMotion = isReducedMotion;

export type MessageScrollerProps = React.ComponentProps<'div'> & {
  /** Keep the latest message in view unless the reader scrolled up. */
  stickToBottom?: boolean;
  /** Called when the reader reaches the top (load older messages). */
  onReachTop?: () => void;
  jumpLabel?: string;
  label?: string;
};

/**
 * Message Scroller (SPEC §14.4): follows the conversation; if the reader
 * scrolls up, a "Jump to latest" chip appears. Edge cues, never a mask.
 */
function MessageScroller({ stickToBottom = true, onReachTop, jumpLabel = 'Jump to latest', label = 'Conversation', className, children, ...props }: MessageScrollerProps) {
  const ref = React.useRef<HTMLDivElement | null>(null);
  const [atBottom, setAtBottom] = React.useState(true);
  const [atTop, setAtTop] = React.useState(true);
  const pinned = React.useRef(true);

  const toBottom = React.useCallback((smooth = false) => {
    const el = ref.current;
    // an explicit 'smooth' ignores the CSS reduced-motion override, so check it here (R15)
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: smooth && !reducedMotion() ? 'smooth' : 'auto' });
  }, []);

  React.useLayoutEffect(() => {
    if (stickToBottom && pinned.current) toBottom();
  });

  React.useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      if (stickToBottom && pinned.current) toBottom();
    });
    ro.observe(el.firstElementChild ?? el);
    return () => ro.disconnect();
  }, [stickToBottom, toBottom]);

  return (
    <div data-slot="message-scroller" className={cn('relative flex min-h-0 flex-1 flex-col', className)} {...props}>
      <div
        ref={ref}
        role="log"
        aria-label={label}
        aria-live="polite"
        tabIndex={0}
        onScroll={(e) => {
          const el = e.currentTarget;
          const bottom = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
          pinned.current = bottom;
          setAtBottom(bottom);
          const top = el.scrollTop < 8;
          if (top && !atTop) onReachTop?.();
          setAtTop(top);
        }}
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain rounded-[inherit] outline-none focus-visible:glass-focus"
      >
        <div className="flex flex-col gap-4 p-4">{children}</div>
      </div>
      <span aria-hidden className={cn('pointer-events-none absolute inset-x-0 top-0 h-px bg-g-line shadow-[0_6px_10px_var(--gl-shade)] transition-opacity', atTop ? 'opacity-0' : 'opacity-100')} />
      <span aria-hidden className={cn('pointer-events-none absolute inset-x-0 bottom-0 h-px bg-g-line shadow-[0_-6px_10px_var(--gl-shade)] transition-opacity', atBottom ? 'opacity-0' : 'opacity-100')} />
      {!atBottom ? (
        <button
          type="button"
          onClick={() => {
            pinned.current = true;
            toBottom(true);
            // this chip goes away at the bottom: hand focus to the conversation instead of the page
            ref.current?.focus({ preventScroll: true });
          }}
          className="glass-convex glass-pop absolute bottom-3 left-1/2 inline-flex -translate-x-1/2 items-center gap-1.5 rounded-pill bg-g-card-2 px-3 py-1.5 text-cap text-g-ink outline-none hover:glass-hl focus-visible:glass-focus"
        >
          <ArrowDown className="size-3.5" /> {jumpLabel}
        </button>
      ) : null}
    </div>
  );
}

export { MessageScroller };
