'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import { ScrollArea as BaseScrollArea } from '@base-ui/react/scroll-area';
import { cn } from '@/lib/utils';

const EDGE = 'pointer-events-none absolute bg-g-line opacity-0 transition-opacity duration-[var(--dur-colour)]';

/**
 * Scroll Area (SPEC §13.16): a thin convex thumb, a transparent track, and an
 * edge cue (a shade line, a leaf) where content continues. Never masks the
 * viewport: a mask on an ancestor of glass faces cuts their frost off (R4).
 */
function ScrollArea({ className, children, orientation = 'vertical', edges = true, ...props }: React.ComponentProps<typeof BaseScrollArea.Root> & { orientation?: 'vertical' | 'horizontal' | 'both'; edges?: boolean }) {
  return (
    <BaseScrollArea.Root data-slot="scroll-area" className={cn('group/sa relative min-h-0 overflow-hidden', className)} {...props}>
      <BaseScrollArea.Viewport data-slot="scroll-area-viewport" className="size-full overscroll-contain rounded-[inherit] outline-none focus-visible:glass-focus">
        <BaseScrollArea.Content>{children}</BaseScrollArea.Content>
      </BaseScrollArea.Viewport>
      {/* Edge cues key off the Root's overflow attributes: Base UI's overflow
          CSS variables live on the Viewport and don't inherit to siblings. */}
      {edges && orientation !== 'horizontal' ? (
        <>
          <span aria-hidden data-slot="scroll-area-edge" className={cn(EDGE, 'inset-x-0 top-0 h-px shadow-[0_6px_10px_var(--gl-shade)] group-data-[overflow-y-start]/sa:opacity-100')} />
          <span aria-hidden data-slot="scroll-area-edge" className={cn(EDGE, 'inset-x-0 bottom-0 h-px shadow-[0_-6px_10px_var(--gl-shade)] group-data-[overflow-y-end]/sa:opacity-100')} />
        </>
      ) : null}
      {edges && orientation !== 'vertical' ? (
        <>
          <span aria-hidden data-slot="scroll-area-edge" className={cn(EDGE, 'inset-y-0 start-0 w-px group-data-[overflow-x-start]/sa:opacity-100')} />
          <span aria-hidden data-slot="scroll-area-edge" className={cn(EDGE, 'inset-y-0 end-0 w-px group-data-[overflow-x-end]/sa:opacity-100')} />
        </>
      ) : null}
      {orientation !== 'horizontal' ? <ScrollBar orientation="vertical" /> : null}
      {orientation !== 'vertical' ? <ScrollBar orientation="horizontal" /> : null}
      <BaseScrollArea.Corner />
    </BaseScrollArea.Root>
  );
}

function ScrollBar({ className, orientation = 'vertical', ...props }: React.ComponentProps<typeof BaseScrollArea.Scrollbar>) {
  return (
    <BaseScrollArea.Scrollbar
      data-slot="scroll-area-scrollbar"
      orientation={orientation}
      className={cn(
        'group/sb flex touch-none select-none p-0.5 opacity-0 transition-opacity duration-[var(--dur-colour)] data-[hovering]:opacity-100 data-[scrolling]:opacity-100',
        orientation === 'vertical' ? 'h-full w-2.5 hover:w-3' : 'h-2.5 flex-col hover:h-3',
        className,
      )}
      {...props}
    >
      <BaseScrollArea.Thumb data-slot="scroll-area-thumb" className="relative flex-1 rounded-pill bg-[var(--g-track-soft)] shadow-[var(--g-shadow-sm)]" />
    </BaseScrollArea.Scrollbar>
  );
}

export { ScrollArea, ScrollBar };
