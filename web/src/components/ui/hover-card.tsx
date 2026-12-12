'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import { PreviewCard as BasePreviewCard } from '@base-ui/react/preview-card';
import { cn } from '@/lib/utils';

function HoverCard(props: React.ComponentProps<typeof BasePreviewCard.Root>) {
  return <BasePreviewCard.Root data-slot="hover-card" {...props} />;
}

function HoverCardTrigger({ delay = 600, closeDelay = 300, ...props }: React.ComponentProps<typeof BasePreviewCard.Trigger>) {
  return <BasePreviewCard.Trigger data-slot="hover-card-trigger" delay={delay} closeDelay={closeDelay} {...props} />;
}

/** A float-frosted preview that rises toward its trigger (SPEC §13.21). Supplementary content only. */
function HoverCardContent({ className, side = 'bottom', align = 'center', sideOffset = 8, ...props }: React.ComponentProps<typeof BasePreviewCard.Popup> & { side?: 'top' | 'bottom' | 'left' | 'right'; align?: 'start' | 'center' | 'end'; sideOffset?: number }) {
  return (
    <BasePreviewCard.Portal>
      <BasePreviewCard.Positioner side={side} align={align} sideOffset={sideOffset} className="z-[60]">
        <BasePreviewCard.Popup data-slot="hover-card-content" data-glass="float" className={cn('glass-float glass-enter w-72 rounded-nested p-4 text-body text-g-ink outline-none', className)} {...props} />
      </BasePreviewCard.Positioner>
    </BasePreviewCard.Portal>
  );
}

export { HoverCard, HoverCardTrigger, HoverCardContent };
